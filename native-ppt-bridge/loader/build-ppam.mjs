import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import CFB from 'cfb';
import JSZip from 'jszip';

const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');

const PACKAGE_TYPES = '[Content_Types].xml';
const PACKAGE_RELS = '_rels/.rels';
const PRESENTATION = 'ppt/presentation.xml';
const PRESENTATION_RELS = 'ppt/_rels/presentation.xml.rels';
const PROJECT_PART = 'ppt/vbaProject.bin';
const RIBBON_PART = 'customUI/customUI.xml';
const TYPES_NS = 'http://schemas.openxmlformats.org/package/2006/content-types';
const RELS_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const PRESENTATION_NS = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const RIBBON_NS = 'http://schemas.microsoft.com/office/2009/07/customui';
const RIBBON_REL_TYPE = 'http://schemas.microsoft.com/office/2007/relationships/ui/extensibility';
const RIBBON_REL_ID = 'rIdEquationLabPptRibbon';
const ADDIN_CONTENT_TYPE = 'application/vnd.ms-powerpoint.addin.macroEnabled.main+xml';
const ALLOWED_INPUT_TYPES = new Set([
  'application/vnd.ms-powerpoint.presentation.macroEnabled.main+xml',
  ADDIN_CONTENT_TYPE,
]);

function requireValid(value, message) {
  if (!value) throw new Error(message);
}

function parseXml(xml, namespace, root, label) {
  const doc = new DOMParser({
    onError: (level, msg) => {
      throw new Error(`${label}: ${level}: ${msg}`);
    },
  }).parseFromString(xml, 'application/xml');
  const el = doc.documentElement;
  requireValid(el?.namespaceURI === namespace && el.localName === root, `Unexpected XML root in ${label}`);
  return doc;
}

const elements = (doc, namespace, name) => Array.from(doc.getElementsByTagNameNS(namespace, name));
const one = (rows, predicate, label) => {
  const matches = rows.filter(predicate);
  requireValid(matches.length === 1, `Expected one ${label}`);
  return matches[0];
};

async function readPart(zip, partPath, type = 'string') {
  const entry = zip.file(partPath);
  requireValid(entry, `Missing package part ${partPath}`);
  return entry.async(type);
}

function decompressVba(input) {
  requireValid(input[0] === 1, 'Missing VBA compressed container signature');
  const chunks = [];
  for (let offset = 1; offset < input.length;) {
    requireValid(offset + 2 <= input.length, 'Truncated VBA chunk header');
    const header = input.readUInt16LE(offset);
    const end = offset + (header & 0x0fff) + 3;
    offset += 2;
    requireValid((header & 0x7000) === 0x3000 && end <= input.length, 'Invalid VBA chunk');
    if ((header & 0x8000) === 0) {
      requireValid(end - offset === 4096, 'Incorrect raw VBA chunk size');
      chunks.push(input.subarray(offset, end));
      offset = end;
      continue;
    }
    const output = [];
    while (offset < end) {
      const flags = input[offset++];
      for (let bit = 0; bit < 8 && offset < end; bit++) {
        if (!(flags & (1 << bit))) {
          output.push(input[offset++]);
          continue;
        }
        requireValid(offset + 2 <= end, 'Truncated VBA copy token');
        const token = input.readUInt16LE(offset);
        offset += 2;
        const offsetBits = Math.max(4, Math.ceil(Math.log2(output.length)));
        const lengthBits = 16 - offsetBits;
        const distance = (token >> lengthBits) + 1;
        const length = (token & ((1 << lengthBits) - 1)) + 3;
        requireValid(distance <= output.length && output.length + length <= 4096, 'Invalid VBA copy token');
        for (let n = 0; n < length; n++) output.push(output[output.length - distance]);
      }
    }
    requireValid(output.length <= 4096, 'Invalid VBA chunk output size');
    chunks.push(Buffer.from(output));
  }
  return Buffer.concat(chunks);
}

export function inspectPptVbaProject(bytes, ribbonDoc) {
  requireValid(bytes.subarray(0, 8).toString('hex') === 'd0cf11e0a1b11ae1', 'Unexpected VBA project magic');
  const cfb = CFB.read(bytes, { type: 'buffer' });
  const stream = (suffix) => {
    const idx = cfb.FullPaths.findIndex((name) => name.endsWith('/' + suffix));
    const content = cfb.FileIndex[idx]?.content;
    requireValid(content?.length, `Missing VBA stream ${suffix}`);
    return Buffer.from(content);
  };
  stream('PROJECT');
  const cache = stream('VBA/_VBA_PROJECT');
  const dir = decompressVba(stream('VBA/dir'));
  const modulesHeader = Buffer.from([0x0f, 0, 2, 0, 0, 0]);
  const codePageHeader = Buffer.from([0x03, 0, 2, 0, 0, 0]);
  const modulesStart = dir.indexOf(modulesHeader);
  const codePageStart = dir.indexOf(codePageHeader);
  requireValid(modulesStart >= 0 && codePageStart >= 0, 'Missing VBA project directory metadata');
  const codePage = dir.readUInt16LE(codePageStart + codePageHeader.length);
  const count = dir.readUInt16LE(modulesStart + modulesHeader.length);
  requireValid(count >= 2 && count <= 16, 'Unexpected PowerPoint VBA module count');

  let cursor = modulesStart + 8;
  function record() {
    requireValid(cursor + 6 <= dir.length, 'Truncated VBA directory record');
    const id = dir.readUInt16LE(cursor);
    const length = dir.readUInt32LE(cursor + 2);
    const start = cursor + 6;
    cursor = start + length;
    requireValid(cursor <= dir.length, 'Invalid VBA directory record length');
    return { id, data: dir.subarray(start, cursor) };
  }
  requireValid(record().id === 0x13, 'Unexpected PROJECTMODULES cookie');
  const sources = new Map();
  for (let i = 0; i < count; i++) {
    let name;
    let streamName;
    let start;
    let field = record();
    requireValid(field.id === 0x19, 'Missing VBA module name');
    while (field.id !== 0x2b) {
      if (field.id === 0x19) name = field.data.toString('latin1');
      if (field.id === 0x47) name = field.data.toString('utf16le');
      if (field.id === 0x1a) streamName = field.data.toString('latin1');
      if (field.id === 0x32) streamName = field.data.toString('utf16le');
      if (field.id === 0x31) start = field.data.readUInt32LE(0);
      field = record();
    }
    requireValid(name && streamName && start !== undefined && !sources.has(name), 'Incomplete VBA module record');
    const raw = stream(`VBA/${streamName}`);
    requireValid(start < raw.length, `Invalid compressed source offset for ${name}`);
    sources.set(name, decompressVba(raw.subarray(start)));
  }

  const loaderCode = sources.get('EquationLabPptLoader')?.toString('latin1') ?? '';
  const ribbonCode = sources.get('EquationLabPptRibbon')?.toString('latin1') ?? '';
  requireValid(loaderCode.length > 0, 'Missing VBA module EquationLabPptLoader');
  requireValid(ribbonCode.length > 0, 'Missing VBA module EquationLabPptRibbon');
  requireValid(/^Public Sub ELPptConnectAtStartup\(\)/im.test(loaderCode), 'Missing ELPptConnectAtStartup in loader');
  requireValid(/^Public Sub Auto_Open\(\)/im.test(ribbonCode), 'Missing Auto_Open in ribbon module');
  requireValid(/^Public Sub ELPptCompletePendingInsert\(\)/im.test(ribbonCode), 'Missing ELPptCompletePendingInsert');
  requireValid(/^Public Sub ELPptPublishWorkspace\(\)/im.test(ribbonCode), 'Missing ELPptPublishWorkspace');
  requireValid(/^Public Sub ELPptRunWorkspaceCommand\(\)/im.test(ribbonCode), 'Missing ELPptRunWorkspaceCommand');
  requireValid(/Shapes\.AddOLEObject\(/i.test(ribbonCode) && /OLEFormat\.Activate\b/i.test(ribbonCode),
    'Missing AddOLEObject or OLEFormat.Activate in ribbon module');

  const callbacks = elements(ribbonDoc, RIBBON_NS, 'button').map((node) => node.getAttribute('onAction'));
  requireValid(callbacks.length === 3 && new Set(callbacks).size === 3, 'Expected three unique Ribbon callbacks');
  for (const name of callbacks) {
    requireValid(/^[a-zA-Z0-9_]+$/.test(name) && new RegExp(`^Public Sub ${name}\\(`, 'im').test(ribbonCode),
      `Missing Ribbon callback ${name}`);
  }

  return {
    codePage,
    performanceCacheBytes: cache.length,
    callbacks,
    modules: [...sources].map(([name, code]) => ({
      name,
      sourceSha256: sha(code),
    })),
  };
}

export async function buildPpam({ inputPath, outputPath, ribbonPath }) {
  const source = await readFile(inputPath);
  const zip = await JSZip.loadAsync(source, { checkCRC32: true });
  requireValid(!Object.keys(zip.files).some((p) => /(?:vbaProjectSignature|_xmlsignatures|^customUI\/)/i.test(p)),
    'Expected an unsigned authored PPTM/PPAM without an existing customUI.');

  const inputFiles = await Promise.all(
    Object.values(zip.files)
      .filter((entry) => !entry.dir)
      .map(async (entry) => [entry.name, sha(await entry.async('nodebuffer'))])
  );
  const originalVba = await readPart(zip, PROJECT_PART, 'nodebuffer');
  const ribbonBytes = await readFile(ribbonPath);
  const ribbonDoc = parseXml(ribbonBytes.toString('utf8'), RIBBON_NS, 'customUI', 'Ribbon');
  const vbaEvidence = inspectPptVbaProject(originalVba, ribbonDoc);

  const ct = parseXml(await readPart(zip, PACKAGE_TYPES), TYPES_NS, 'Types', PACKAGE_TYPES);
  const mainOverride = one(
    elements(ct, TYPES_NS, 'Override'),
    (node) => node.getAttribute('PartName') === '/' + PRESENTATION,
    'main-part content type'
  );
  requireValid(ALLOWED_INPUT_TYPES.has(mainOverride.getAttribute('ContentType')), 'Unsupported input PowerPoint content type');
  const vbaType = elements(ct, TYPES_NS, 'Override').find((n) => n.getAttribute('PartName') === '/' + PROJECT_PART)
    ?? elements(ct, TYPES_NS, 'Default').find((n) => n.getAttribute('Extension') === 'bin');
  requireValid(vbaType?.getAttribute('ContentType') === 'application/vnd.ms-office.vbaProject', 'Unexpected VBA content type');
  requireValid(
    elements(ct, TYPES_NS, 'Default').some((n) => n.getAttribute('Extension') === 'xml' && n.getAttribute('ContentType') === 'application/xml'),
    'Missing generic XML content type'
  );

  parseXml(await readPart(zip, PRESENTATION), PRESENTATION_NS, 'presentation', PRESENTATION);
  const prels = parseXml(await readPart(zip, PRESENTATION_RELS), RELS_NS, 'Relationships', PRESENTATION_RELS);
  one(
    elements(prels, RELS_NS, 'Relationship'),
    (n) => n.getAttribute('Type') === 'http://schemas.microsoft.com/office/2006/relationships/vbaProject'
      && n.getAttribute('Target') === 'vbaProject.bin' && !n.getAttribute('TargetMode'),
    'internal VBA relationship'
  );

  const rootRels = parseXml(await readPart(zip, PACKAGE_RELS), RELS_NS, 'Relationships', PACKAGE_RELS);
  const previousRels = elements(rootRels, RELS_NS, 'Relationship');
  one(
    previousRels,
    (n) => n.getAttribute('Type') === 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument'
      && n.getAttribute('Target') === PRESENTATION && !n.getAttribute('TargetMode'),
    'internal presentation relationship'
  );
  requireValid(!previousRels.some((n) => n.getAttribute('Type').endsWith('/ui/extensibility') || n.getAttribute('Id') === RIBBON_REL_ID),
    'Conflicting Ribbon relationship already present');

  const rel = rootRels.createElementNS(RELS_NS, 'Relationship');
  rel.setAttribute('Id', RIBBON_REL_ID);
  rel.setAttribute('Type', RIBBON_REL_TYPE);
  rel.setAttribute('Target', RIBBON_PART);
  rootRels.documentElement.appendChild(rel);
  mainOverride.setAttribute('ContentType', ADDIN_CONTENT_TYPE);

  const serializer = new XMLSerializer();
  zip.file(PACKAGE_TYPES, serializer.serializeToString(ct));
  zip.file(PACKAGE_RELS, serializer.serializeToString(rootRels));
  zip.file(RIBBON_PART, ribbonBytes);

  const output = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  const verification = await JSZip.loadAsync(output, { checkCRC32: true });
  const packedVba = await readPart(verification, PROJECT_PART, 'nodebuffer');
  requireValid(packedVba.equals(originalVba), 'VBA project bytes changed during packaging');
  requireValid((await readPart(verification, RIBBON_PART, 'nodebuffer')).equals(ribbonBytes), 'Ribbon XML bytes changed');
  for (const [partPath, digest] of inputFiles) {
    if (partPath === PACKAGE_TYPES || partPath === PACKAGE_RELS) continue;
    requireValid(sha(await readPart(verification, partPath, 'nodebuffer')) === digest, `Unexpected changed part ${partPath}`);
  }
  await writeFile(outputPath, output);
  return {
    source: { file: path.basename(inputPath), bytes: source.length, sha256: sha(source) },
    output: { file: path.basename(outputPath), bytes: output.length, sha256: sha(output), mainContentType: ADDIN_CONTENT_TYPE },
    vbaProject: { bytes: packedVba.length, sha256: sha(packedVba), byteIdentical: true, ...vbaEvidence },
    ribbon: { part: RIBBON_PART, sha256: sha(ribbonBytes) },
  };
}

function isMainModule(metaUrl, script = process.argv[1]) {
  try { return !!script && realpathSync(script) === fileURLToPath(metaUrl); }
  catch { return false; }
}

if (isMainModule(import.meta.url)) {
  const args = process.argv.slice(2);
  const getArg = (flag) => {
    const idx = args.indexOf(flag);
    return idx >= 0 ? args[idx + 1] : null;
  };
  const inputPath = getArg('--input');
  const outputPath = getArg('--output');
  const ribbonPath = getArg('--ribbon') ?? fileURLToPath(new URL('./customUI.xml', import.meta.url));
  if (!inputPath || !outputPath) {
    console.error('Usage: node build-ppam.mjs --input <authored.pptm|.ppam> --output <EquationLabPowerPoint.ppam> [--ribbon <customUI.xml>]');
    process.exit(2);
  }
  const summary = await buildPpam({ inputPath, outputPath, ribbonPath });
  console.log(JSON.stringify(summary, null, 2));
}

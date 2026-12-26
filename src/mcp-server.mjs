import { once } from 'node:events';
import { JSON_BYTES } from './bounded-input.mjs';
import { isMainModule } from './cli-entry.mjs';
import { execute, version } from './headless-cli.mjs';

const protocols = ['2024-11-05', '2025-03-26', '2025-06-18'];
const latest = protocols.at(-1);
const object = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const string = (description, pattern = '\\S') => ({ type: 'string', description, pattern });
const flag = description => ({ type: 'boolean', description });
const hash = description => string(description, '^[0-9a-f]{64}$');
const latex = string('LaTeX expression without math delimiters.');
const mode = { type: 'string', enum: ['inline', 'display', 'numbered-right', 'numbered-left'] };
const preset = string('Built-in gb-thesis, cjk-5, ieee, ppt or a saved custom style name.');
const font = string('Font family on this Mac or a supported portable family.');
const style = object({ font, style: { type: 'integer', minimum: 0, maximum: 3 } });
const slots = (count, schema, start = 0) => object(Object.fromEntries(
  Array.from({ length: count }, (_, i) => [i + start, schema])));
const dimension = units => object({
  unit: { type: 'string', enum: units },
  value: { oneOf: [{ type: 'number' }, string('A decimal value.', '^-?(?:[0-9]+(?:\\.[0-9]*)?|\\.[0-9]+)$')] },
}, ['unit', 'value']);
const extended = dimension(['pt', '%', 'in', 'cm', 'pc']);
const typography = {
  ...object({
    styles: slots(12, { ...style, minProperties: 1 }, 1),
    sizes: slots(5, dimension(['pt', '%'])),
    spaces: slots(30, extended),
    extraSizes: slots(3, extended),
    fullSize: { type: 'number', minimum: 2, maximum: 127 },
  }),
  minProperties: 1,
};
const replacements = {
  ...object({}), minProperties: 1, description: 'Map character codeOffset from inspect to one replacement character.',
  patternProperties: { '^(0|[1-9][0-9]*)$': string('A single BMP character.', '^[^\\uD800-\\uDFFF]$') },
};
const ruler = { type: 'array', minItems: 0, maxItems: 255, items: object({
  position: { type: 'integer', minimum: 0, maximum: 32767 },
  type: { type: 'integer', minimum: 0, maximum: 4 },
}, ['position', 'type']) };
const size = { type: 'number', minimum: 4, maximum: 96, description: 'Full font size in points.' };
const compactInline = flag('Use tighter padding for inline equations.');
const index = { type: 'integer', minimum: 0, description: 'Zero-based equation index from inspect.' };
const input = string('Path to a saved DOCX.', '\\.[dD][oO][cC][xX]$');
const out = string('Unused DOCX output path. Existing files are never replaced.', input.pattern);
const manuscript = '\\.([tT][eE][xX]|[mM][dD]|[mM][aA][rR][kK][dD][oO][wW][nN])$';
const sourceSha256 = hash('Exact sourceSha256 from equationlab_inspect_document.');
const transaction = {
  input, out, sourceSha256,
  dryRun: flag('Preflight only. Supply out unless dryRun is true.'),
  allowSkipped: flag('Allow writing ready targets even when some are skipped. Defaults to false.'),
};
const formula = object({ latex, mode, compactInline, typography }, ['latex']);
const edit = object({
  index, nativeSha256: hash('Native hash for this index from the same inspection.'), latex, compactInline, typography, replacements, ruler,
}, ['index', 'nativeSha256']);
const counter = { type: 'integer', minimum: 1, maximum: 32767 };

function tool(command, suffix, description, properties, required) {
  return { command, name: 'equationlab_' + suffix, description, inputSchema: object(properties, required) };
}

const tools = [
  tool('doctor', 'doctor', 'Check the local runtime, engine, Skill and Word connection.', {}),
  tool('validate', 'validate_formula', 'Check LaTeX round trip, native hash, geometry and warnings.', { latex }, ['latex']),
  tool('recognize', 'recognize_formula_image', 'Recognize a formula screenshot with a host-configured provider. Use remote services only with explicit user consent for this image.', {
    image: string('Base64 data URL of a PNG, JPEG or WebP crop.', '^data:image/(png|jpeg|webp);base64,'),
    provider: { type: 'string', enum: ['local-cli', 'openai-compatible'], description: 'Defaults to local-cli.' },
    nativePreview: flag('Include Equation Native bytes (base64) and SVG when validation succeeds.'),
    allowRemote: flag('Permit sending this image to the enabled remote vision endpoint. Default false.'),
  }, ['image']),
  tool('render', 'render_formula', 'Render a new PDF, SVG, EPS, PNG, TIFF or JPEG. Omit out for an in-memory response.', {
    latex, preset, size, compactInline,
    format: { type: 'string', enum: ['pdf', 'svg', 'eps', 'png', 'tiff', 'jpeg'], description: 'Defaults to the output extension, or SVG.' },
    out: string('Unused output path ending in .pdf, .svg, .eps, .png, .tiff, .tif, .jpeg or .jpg.', '\\.([pP][dD][fF]|[sS][vV][gG]|[eE][pP][sS]|[pP][nN][gG]|[tT][iI][fF][fF]?|[jJ][pP][eE]?[gG])$'),
    dpi: { type: 'integer', minimum: 1, maximum: 1200, description: 'Raster resolution in dots per inch (PNG/TIFF/JPEG).' },
    background: string('transparent, white or #RRGGBB. JPEG always uses an opaque background.', '^(transparent|white|#[0-9a-fA-F]{6})$'),
    quality: { type: 'number', minimum: 0.1, maximum: 1, description: 'JPEG compression quality between 0.1 and 1.0.' },
  }, ['latex']),
  tool('inspect', 'inspect_document', 'Inventory DOCX or read-only PPTX equations. Inspect before editing, then inspect the new copy.', {
    input: string('Path to a saved DOCX or PPTX.', '\\.([dD][oO][cC]|[pP][pP][tT])[xX]$'),
    summary: flag('Return counts without equation rows.'), index, query: string('Search in equation text.'),
    slide: { type: 'integer', minimum: 1, description: 'One-based slide number for PPTX.' },
    offset: { type: 'integer', minimum: 0 }, limit: { type: 'integer', minimum: 1 },
    errorsOnly: flag('List only equations with issues.'),
  }, ['input']),
  tool('create', 'create_docx', 'Create a new DOCX containing editable MathType equations in array order.', {
    out, mode, preset, size, compactInline, font,
    formulas: { type: 'array', minItems: 1, maxItems: 500, items: { oneOf: [latex, formula] } },
  }, ['out', 'formulas']),
  tool('edit', 'edit_docx', 'Change formulas, fonts or inline padding in a new DOCX. Bind the source and every edit to one inspection.', {
    input, out, sourceSha256, font, edits: { type: 'array', minItems: 1, items: edit },
  }, ['input', 'out', 'sourceSha256', 'edits']),
  tool('convert-omml', 'convert_omml', 'Convert Word OMML and embedded Equation.DSMT4 equations in a saved copy. Preflight first. Skipped formulas retain their original format.', {
    ...transaction, direction: { type: 'string', enum: ['omml-to-native', 'native-to-omml'] },
  }, ['input', 'direction', 'sourceSha256']),
  tool('format', 'format_docx', 'Preflight or write typography and inline padding changes. Choose at least one change.', {
    ...transaction, preset, size, compactInline, font, typography,
    indices: { type: 'array', minItems: 1, uniqueItems: true, items: index },
  }, ['input', 'sourceSha256']),
  tool('number', 'number_docx', 'Preflight or write a new DOCX numbering format. Update fields in Word to verify live numbering.', {
    ...transaction, format: string('Counter pattern with #E, e.g. (#C1.#E1).'), chapter: counter, section: counter,
  }, ['input', 'sourceSha256']),
  tool('audit', 'audit_docx', 'Audit a saved DOCX for bookmarks, cached field references and structural issues.', { input }, ['input']),
  tool('migrate-tex', 'migrate_tex', 'Import a UTF-8 TeX or Markdown manuscript with editable MathType equations, numbers and Word REF fields.', {
    input: string('Saved .tex, .md or .markdown file.', manuscript), out, dryRun: transaction.dryRun,
  }, ['input']),
  tool('export-tex', 'export_tex', 'Export DOCX body text and native equations with labels and references to TeX or Markdown.', {
    input, out: string('Unused .tex, .md or .markdown output path.', manuscript),
  }, ['input', 'out']),
];
const publicTools = tools.map(({ command, ...definition }) => definition);

// Validate the schema subset used above. Only objects with declared keys reach the engine.
function check(schema, value, path = 'arguments') {
  if (schema.oneOf) {
    // Alternatives have disjoint JSON types.
    const choice = schema.oneOf.find(option => typeof value === option.type);
    return choice ? check(choice, value, path) : path + ' has an invalid value type';
  }
  if (schema.type === 'object') {
    if (!isObject(value)) return path + ' must be an object';
    if (Object.keys(value).length < schema.minProperties) return path + ' must not be empty';
    for (const key of schema.required) {
      if (!Object.hasOwn(value, key)) return path + '.' + key + ' is required';
    }
    for (const [key, child] of Object.entries(value)) {
      const property = Object.hasOwn(schema.properties, key) ? schema.properties[key]
        : Object.entries(schema.patternProperties ?? {}).find(([pattern]) => new RegExp(pattern).test(key))?.[1];
      if (!property) return 'Remove unsupported field ' + path + '.' + key;
      const error = check(property, child, path + '.' + key);
      if (error) return error;
    }
  } else if (schema.type === 'array') {
    if (!Array.isArray(value) || value.length < schema.minItems) return path + ' must be a non-empty array';
    if (value.length > schema.maxItems) return path + ' exceeds ' + schema.maxItems + ' entries';
    if (schema.uniqueItems && new Set(value).size !== value.length) return path + ' must contain distinct indices';
    for (const [i, item] of value.entries()) {
      const error = check(schema.items, item, path + '[' + i + ']');
      if (error) return error;
    }
  } else if (schema.type === 'integer' || schema.type === 'number') {
    if (!(schema.type === 'integer' ? Number.isSafeInteger(value) : Number.isFinite(value))
      || value < schema.minimum || value > schema.maximum) {
      return path + ' requires ' + schema.type + ' >= ' + schema.minimum + (schema.maximum ? ' and <= ' + schema.maximum : '');
    }
  } else if (typeof value !== schema.type) return path + ' must be a ' + schema.type;
  else if (schema.pattern && !new RegExp(schema.pattern).test(value)) return 'Invalid ' + path + '. ' + schema.description;
  else if (schema.enum && !schema.enum.includes(value)) return path + ' must be one of ' + schema.enum.join(', ');
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function failure(id, code, message) {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

function toolResult(protocol, data) {
  return {
    content: [{ type: 'text', text: JSON.stringify(data) }],
    ...(protocol === latest && isObject(data) ? { structuredContent: data } : {}),
    isError: data.ok === false,
  };
}

// A single writer preserves publication order even with case or symlink
// aliases. File reads see preceding writes. Formula checks need no file fence.
function toolQueue() {
  let writing = Promise.resolve(), readers = 0, pending = 0;
  const waiting = [];
  async function read(task) {
    if (readers < 3) readers++;
    else await new Promise(resolve => waiting.push(resolve));
    try { return await task(); }
    finally {
      if (waiting.length) waiting.shift()();
      else readers--;
    }
  }
  return {
    get pending() { return pending; },
    run(command, args) {
      pending++;
      const task = () => execute(command, args);
      let work;
      if (command === 'validate' || command === 'doctor') work = task();
      else if (command === 'inspect' || command === 'audit' || command === 'recognize' || args.dryRun) {
        work = writing.then(() => read(task));
      } else {
        work = writing.then(task);
        writing = work.then(() => {}, () => {});
      }
      return work.finally(() => pending--);
    },
  };
}

function session(queue) {
  let protocol;
  async function request(message) {
    if (!isObject(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
      return failure(null, -32600, 'Invalid JSON-RPC request');
    }
    const { id, method, params = {} } = message;
    if (id === undefined) return; // Includes notifications/initialized. Never run tools as notifications.
    if (typeof id !== 'string' && !Number.isSafeInteger(id)) return failure(null, -32600, 'Use a string or integer request id');
    const result = value => ({ jsonrpc: '2.0', id, result: value });
    const invalid = reason => failure(id, -32602, reason);
    if (!isObject(params)) return invalid('params must be an object');
    if (method === 'ping') return result({});
    if (method === 'initialize') {
      if (protocol) return failure(id, -32600, 'Already initialized');
      const { protocolVersion, capabilities, clientInfo } = params;
      if (typeof protocolVersion !== 'string' || !protocolVersion.trim()) return invalid('Supply protocolVersion, e.g. ' + latest);
      if (!isObject(capabilities)) return invalid('capabilities must be an object');
      if (!isObject(clientInfo) || typeof clientInfo.name !== 'string' || !clientInfo.name.trim()) {
        return invalid('Supply a nonempty clientInfo.name');
      }
      if (clientInfo.version !== undefined && typeof clientInfo.version !== 'string') {
        return invalid('clientInfo.version must be a string');
      }
      protocol = protocols.includes(protocolVersion) ? protocolVersion : latest;
      return result({
        protocolVersion: protocol,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'equationlab', version },
      });
    }
    if (!protocol) return failure(id, -32002, 'Send initialize first');
    if (method === 'tools/list') return result({ tools: publicTools });
    if (method !== 'tools/call') return failure(id, -32601, 'Method not found');
    const selected = tools.find(entry => entry.name === params.name);
    if (!selected) return invalid('Unknown tool. Use tools/list to choose an Equation Lab tool.');
    const { arguments: args = {} } = params;
    const error = check(selected.inputSchema, args);
    if (error) return invalid(error);
    if (['format', 'number', 'migrate-tex', 'convert-omml'].includes(selected.command) && !args.dryRun && !args.out) {
      return invalid('Give an unused out path or set dryRun to true.');
    }
    if (selected.command === 'edit' && !args.font && args.edits.some(item =>
      item.latex === undefined && item.compactInline === undefined && item.typography === undefined &&
      item.replacements === undefined && item.ruler === undefined)) {
      return invalid('Each edit needs latex, replacements, ruler, font, typography or compactInline.');
    }
    try {
      return result(toolResult(protocol, await queue.run(selected.command, args)));
    } catch (cause) {
      const problem = { ok: false, error: cause.message, exitCode: cause.exitCode ?? 1 };
      if (cause.report) problem.report = cause.report;
      if (/Native hash|Source changed/i.test(cause.message)) {
        problem.hint = 'Run equationlab_inspect_document again and confirm each target before reusing the new hashes.';
      } else if (cause.code === 'ENOENT') {
        problem.hint = 'Use absolute paths and check that the source and output folder exist.';
      }
      return result(toolResult(protocol, problem));
    }
  }

  return async message => {
    if (!Array.isArray(message)) return request(message);
    if (protocol !== '2025-03-26' || !message.length) return failure(null, -32600, 'Send individual requests');
    if (message.length > 32) return failure(null, -32600, 'Batch exceeds 32 requests');
    const replies = [];
    let remaining = JSON_BYTES - 2;
    for (const item of message) {
      const reply = await request(item);
      if (!reply) continue;
      remaining -= Buffer.byteLength(JSON.stringify(reply)) + (replies.length > 0 ? 1 : 0);
      if (remaining < 0) {
        return failure(null, -32001, 'Batch response exceeds 16 MiB. Check completed writes before retrying.');
      }
      replies.push(reply);
    }
    return replies.length ? replies : undefined;
  };
}

// MCP stdio uses UTF-8 lines. For clients using headers, count bytes up to
// Content-Length before decoding. A single read can contain either or both.
async function* frames(input) {
  const maxBytes = JSON_BYTES;
  let parts = [], size = 0, headers = [], length = 0;
  for await (const data of input) {
    let chunk = Buffer.isBuffer(data) ? data : Buffer.from(data);
    while (chunk.length) {
      const newline = length ? -1 : chunk.indexOf(10);
      const count = length ? Math.min(length - size, chunk.length) : (newline < 0 ? chunk.length : newline);
      size += count;
      if (size > maxBytes) {
        yield { framed: !!length || !!headers.length, error: 'Message exceeds 16 MiB' };
        return;
      }
      parts.push(chunk.subarray(0, count));
      chunk = chunk.subarray(count + (newline >= 0 ? 1 : 0));
      if (length ? size < length : newline < 0) continue;
      const bytes = Buffer.concat(parts, size);
      parts = [];
      size = 0;
      if (length) {
        yield { bytes, framed: true };
        length = 0;
        continue;
      }
      const line = bytes.toString('utf8').trim();
      if (line && (headers.length || /^Content-(Length|Type)\s*:/i.test(line))) {
        headers.push(line);
        if (headers.length > 32 || line.length > 8192) {
          yield { framed: true, error: 'Frame headers too large' };
          return;
        }
      } else if (headers.length) {
        const fields = headers.filter(h => /^Content-Length\s*:/i.test(h));
        const match = fields.length === 1 && fields[0].match(/^Content-Length\s*:\s*(\d+)$/i);
        length = match ? Number(match[1]) : 0;
        headers = [];
        if (!length || length > maxBytes) {
          yield { framed: true, error: 'Content-Length must be between 1 byte and 16 MiB' };
          return;
        }
      } else if (line) yield { bytes, framed: false };
    }
  }
  if (length || headers.length) yield { framed: true, error: 'Incomplete Content-Length frame' };
  else if (size) yield { bytes: Buffer.concat(parts), framed: false };
}

export async function startMcpServer({ input = process.stdin, output = process.stdout } = {}) {
  const queue = toolQueue(), dispatch = session(queue);
  const decoder = new TextDecoder('utf-8', { fatal: true });
  // Keep normal tool replies in request order for line-oriented clients.
  // A ping or tools/list can bypass unfinished calls. Serialize whole frames
  // at the stream boundary, including Content-Length and drain handling.
  let outputTail = Promise.resolve(), ordered = Promise.resolve();
  const outstanding = new Set();
  function publish(reply, framed) {
    if (!reply) return;
    outputTail = outputTail.then(async () => {
      const body = JSON.stringify(reply);
      const line = framed ? 'Content-Length: ' + Buffer.byteLength(body) + '\r\n\r\n' + body : body + '\n';
      if (!output.write(line)) await once(output, 'drain');
    });
    return outputTail;
  }
  for await (const { bytes, framed, error } of frames(input)) {
    let message, reply;
    if (error) reply = failure(null, -32700, error);
    else {
      try {
        message = JSON.parse(decoder.decode(bytes));
      } catch {
        reply = failure(null, -32700, 'Parse error. Supply valid UTF-8 JSON.');
      }
    }
    const control = ['initialize', 'ping', 'tools/list'].includes(message?.method);
    // Bound queued frames and results without making a control request wait
    // behind a full set of ordinary calls.
    const interactive = message?.method === 'tools/call' &&
      ['equationlab_validate_formula', 'equationlab_doctor'].includes(message.params?.name);
    if (!control && outstanding.size >= (interactive ? 20 : 16)) {
      if (Array.isArray(message) || message?.id !== undefined) {
        await publish(failure(message?.id ?? null, -32000, 'Server busy. Retry later.'), framed);
      }
      continue;
    }
    const response = reply ?? dispatch(message);
    if (control || (!queue.pending && !outstanding.size)) {
      await publish(await response, framed);
      continue;
    }
    const bypass = interactive && outstanding.size >= 16;
    const sent = (bypass ? Promise.resolve() : ordered).then(() => response).then(value => publish(value, framed));
    if (!bypass) ordered = sent;
    outstanding.add(sent);
    sent.then(() => outstanding.delete(sent), () => outstanding.delete(sent));

  }
  await Promise.all(outstanding);
  await ordered;
  await outputTail;
}

if (await isMainModule(import.meta.url)) await startMcpServer();

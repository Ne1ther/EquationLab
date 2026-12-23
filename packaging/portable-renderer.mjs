import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {mathjax} from 'mathjax-full/js/mathjax.js';
import {TeX} from 'mathjax-full/js/input/tex.js';
import {SVG} from 'mathjax-full/js/output/svg.js';
import {liteAdaptor} from 'mathjax-full/js/adaptors/liteAdaptor.js';
import {RegisterHTMLHandler} from 'mathjax-full/js/handlers/html.js';
import {AllPackages} from 'mathjax-full/js/input/tex/AllPackages.js';
import {inspectOle, nativePreviewLatex} from '../src/native.mjs';
import {publicEquationLatex} from '../src/public-latex.mjs';
import {nativeDimension32} from '../src/native-dimensions.mjs';
import {readTypography} from '../src/typography-native.mjs';
import {parseVectorSvg, vectorInkBounds, vectorRequestForViewport} from '../src/vector-pdf.mjs';
import {renderVectorEps} from '../src/vector-eps.mjs';
import {normalizeGraphicFormat, normalizeGraphicBackground, applySvgBackground} from '../src/font-renderer.mjs';
export {alignWordPreviewBaseline, GRAPHIC_FORMATS, normalizeGraphicFormat, normalizeGraphicBackground, applySvgBackground} from '../src/font-renderer.mjs';

const adaptor = liteAdaptor();
RegisterHTMLHandler(adaptor);
const packages = AllPackages.filter(p => !['noerrors', 'noundefined', 'html', 'require', 'autoload'].includes(p));
const math = mathjax.document('', {InputJax: new TeX({packages}), OutputJax: new SVG({fontCache: 'none'})});
let wasm;
async function loadResvg() {
  const {initWasm, Resvg} = await import('@resvg/resvg-wasm');
  await initWasm(readFile(createRequire(import.meta.url).resolve('@resvg/resvg-wasm/index_bg.wasm')));
  return Resvg;
}

export function rasterDimensions(width, height, {scale = 8, maxWidth, maxHeight} = {}) {
  if (!(scale > 0 && scale <= 1200 / 72)) throw Error('Invalid raster scale');
  for (const bound of [maxWidth, maxHeight]) {
    if (bound !== undefined && !(Number.isFinite(bound) && bound >= 1 && bound <= 32000000)) throw Error('Invalid raster pixel bound');
  }
  if (![width, height].every(n => Number.isFinite(n) && n > 0 && n <= 10000)) throw Error('Invalid raster dimensions');
  scale = Math.min(scale, (maxWidth ?? Infinity) / width, (maxHeight ?? Infinity) / height);
  if (Math.ceil(width * scale) * Math.ceil(height * scale) > 32000000) scale = Math.min(scale, Math.sqrt(31000000 / (width * height)));
  const w = Math.ceil(width * scale), h = Math.ceil(height * scale);
  if (!(w > 0 && h > 0 && w * h <= 32000000)) throw Error('Invalid raster dimensions');
  return {pixelWidth:w, pixelHeight:h, scale};
}

export async function rasterizeNativeSvg(svg, width, height, options) {
  const dimensions = rasterDimensions(width, height, options);
  const {pixelWidth:w, pixelHeight:h} = dimensions;
  const Resvg = await (wasm ??= loadResvg().catch(error => { wasm = undefined; throw error; }));
  const source = svg.replace(/width="[^"]+"/, 'width="' + w + '"').replace(/height="[^"]+"/, 'height="' + h + '"');
  const renderer = new Resvg(source, {font: {loadSystemFonts: false}});
  let image;
  try {
    image = renderer.render();
    if (image.width !== w || image.height !== h) throw Error('Incorrect portable raster dimensions');
    return {png:Buffer.from(image.asPng()), ...dimensions};
  } finally {
    image?.free();
    renderer.free();
  }
}

// Use a bundled MathJax variant for known families. Never interpolate the
// user-supplied font name in TeX. A slot inherits its actual EQN_PREFS bits.
function styleResolver(styles) {
  return (name, args) => {
    const slot = Number(args[0]);
    const face = name === 'mtfont' ? {font:args[0], style:Number(args[1])}
      : styles[(slot === 10 || slot === 11 ? slot - 1 : slot) - 1];
    if (!face) return;
    const mono = /courier|consolas|menlo|monaco|mono/i.test(face.font);
    const sans = /arial|helvetica|calibri|aptos|segoe|verdana|tahoma|sans/i.test(face.font);
    // The bundled TeX font has no sans-serif bold italic outline. Preserve
    // both traits using its serif bold italic variant instead of emitting text.
    const variants = sans ? ['mathsf','mathbfsf','mathsfit','mathbfit'] : ['mathrm','mathbf','mathit','mathbfit'];
    const command = mono ? 'mathtt' : variants[face.style];
    if (!command) return;
    return '\\' + command + '{' + args.at(-1) + '}';
  };
}

function renderOutlines(ole, compactInline) {
  const record = inspectOle(ole);
  // MathJax hard-codes the face of \sin and \operatorname. Keep the operator
  // spacing but let its letters inherit the surrounding selected style.
  const raw = nativePreviewLatex(record.parsed, {
    styledFunction: name => '\\mathop{' + name.replaceAll(' ', '\\ ') + '}\\nolimits ',
  });
  if (raw.includes('\\mtmissing')) throw Error('Unmapped MathType glyph. Preserve the original file.');
  const {sizes, styles} = readTypography(ole, record);
  const latex = publicEquationLatex(raw, styleResolver(styles))
    .replace(/\\math(sf|tt)\{\\text\{((?:[^{}\\]|\\.)*)\}\}/g, '\\text$1{$2}');
  const fullSize = nativeDimension32(sizes[0]) / 32;
  if (fullSize < 2 || fullSize > 127 || latex.length > 20000) throw Error('Unsupported size or formula length');
  const wrapper = adaptor.outerHTML(math.convert(latex, {display: false}));
  if (/data-mjx-error|<text\b/.test(wrapper)) {
    throw Error('Missing portable MathJax outline or unsupported formula. Try the macOS renderer.');
  }
  let svg = wrapper.slice(wrapper.indexOf('<svg'), wrapper.indexOf('</svg>') + 6);
  const parsed = parseVectorSvg(svg);
  const [x, y, w, h] = parsed.viewBox;
  const [l, t, r, b] = vectorInkBounds(parsed) ?? [x, y, x + w, y + h];
  const unit = fullSize / 1000, padX = compactInline ? 1 : 2, padY = compactInline ? 0.5 : 2;
  const left = (compactInline ? l : Math.min(l, x)) * unit - padX;
  const right = (compactInline ? r : Math.max(r, x + w)) * unit + padX;
  const ascent = Math.max(0, -(compactInline ? t : Math.min(t, y)) * unit) + padY;
  const depth = Math.max(0, (compactInline ? b : Math.max(b, y + h)) * unit) + padY;
  const width = Math.max(2, right - left), height = Math.max(2, ascent + depth);
  if (!(width <= 10000 && height <= 10000 && width * height * 16 <= 32000000)) throw Error('Formula preview too large');
  const viewBox = [left, -ascent, width, height].map(n => n / unit);
  const box = viewBox.join(' ');
  svg = svg.replace(/viewBox="[^"]+"/, 'viewBox="' + box + '"')
    .replace(/width="[^"]+"/, 'width="' + width + 'pt"').replace(/height="[^"]+"/, 'height="' + height + 'pt"')
    .replace(/style="vertical-align:[^"]+"/, 'style="vertical-align: -' + depth + 'pt"');
  const preview = {svg, width, height, depth, fullSize, faces: [], sizeSource: 'native', warnings: [],
    previewNotice: 'Portable MathJax preview approximates native fonts, spacing and local formatting.'};
  return {preview, request:vectorRequestForViewport(parsed, width, height, {viewBox})};
}

export async function renderNative(ole, {raster = true, compactInline = false, ...options} = {}) {
  const {preview} = renderOutlines(ole, compactInline);
  if (!raster) return preview;
  const image = await rasterizeNativeSvg(preview.svg, preview.width, preview.height, options);
  return {...preview, ...image};
}

// Translate the exact outlines used for measuring the ink to a vector PDF.
export function renderVectorPdf({vector, viewBox:[x,y,w,h], width, height}, background = 'transparent') {
  const nums = values => values.map(n => n.toFixed(6)).join(' ');
  const rgb = color => {
    if (color === 'white') color = '#ffffff';
    if (!/^#[a-f\d]{6}$/i.test(color)) throw Error('Invalid PDF color');
    return nums([1,3,5].map(i => parseInt(color.slice(i,i+2),16)/255));
  };
  let stream = background === 'transparent' ? ''
    : rgb(background) + ' rg\n0 0 ' + nums([width,height]) + ' re f\n';
  stream += nums([width/w, 0, 0, -height/h, -x*width/w, height+y*height/h]) + ' cm\n';
  for (const {matrix, commands, fill, stroke, strokeWidth, clips, lineCap, lineJoin} of vector) {
    const doFill = fill !== 'none', doStroke = stroke !== 'none' && strokeWidth > 0;
    if (!doFill && !doStroke) continue;
    stream += 'q\n';
    // Clip matrices are in SVG coordinates, independent of the path's own
    // transform. Map all four corners before changing its graphics state.
    for (const {matrix:[a,b,c,d,e,f], rect:[l,t,cw,ch]} of clips) {
      const point = (u,v) => nums([a*u+c*v+e, b*u+d*v+f]);
      stream += point(l,t) + ' m\n' + point(l+cw,t) + ' l\n' + point(l+cw,t+ch) + ' l\n' + point(l,t+ch) + ' l\nh W n\n';
    }
    stream += nums(matrix) + ' cm\n';
    if (doFill) stream += rgb(fill) + ' rg\n';
    if (doStroke) {
      stream += rgb(stroke) + ' RG\n' + nums([strokeWidth]) + ' w\n';
      stream += (lineCap === 'round' ? 1 : lineCap === 'square' ? 2 : 0) + ' J\n';
      stream += (lineJoin === 'round' ? 1 : lineJoin === 'bevel' ? 2 : 0) + ' j\n4 M\n';
    }
    let px = 0, py = 0, sx = 0, sy = 0;
    for (const {op, values} of commands) {
      if (op === 'Z') { stream += 'h\n'; px = sx; py = sy; continue; }
      const [a, b, c, d] = values;
      if (op === 'M') { sx = a; sy = b; }
      if (op === 'Q') {
        stream += nums([(px+2*a)/3, (py+2*b)/3, (c+2*a)/3, (d+2*b)/3, c, d]) + ' c\n';
      } else stream += nums(values) + ' ' + op.toLowerCase() + '\n';
      [px, py] = values.slice(-2);
    }
    stream += (doStroke ? doFill ? 'B' : 'S' : 'f') + ' Q\n';
  }
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /Resources << >> /Contents 4 0 R /MediaBox [0 0 ' + nums([width, height]) + '] >>',
    '<< /Length ' + stream.length + ' >>\nstream\n' + stream + 'endstream'
  ];
  // All tokens are ASCII, so string lengths equal byte offsets.
  let file = '%PDF-1.4\n', index = 'xref\n0 5\n0000000000 65535 f \n';
  for (const [id, object] of objects.entries()) {
    index += String(file.length).padStart(10, '0') + ' 00000 n \n';
    file += (id + 1) + ' 0 obj\n' + object + '\nendobj\n';
  }
  file += index + 'trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n' + file.length + '\n%%EOF\n';
  return Buffer.from(file,'ascii');
}

export async function nativePdf(ole, {compactInline = false, background} = {}) {
  const {request} = renderOutlines(ole, compactInline);
  const pdf = renderVectorPdf(request, normalizeGraphicBackground(background, 'pdf'));
  return {pdf:pdf.toString('base64'), width:Math.round(request.width*2540/72), height:Math.round(request.height*2540/72)};
}

export async function exportNativeGraphic(ole, {format = 'svg', dpi = 300, background, quality = 0.95, compactInline = false} = {}) {
  const normalizedFormat = normalizeGraphicFormat(format);
  if (!normalizedFormat) throw Error('未知图像格式');
  const effectiveBackground = normalizeGraphicBackground(background, normalizedFormat);
  if (normalizedFormat === 'tiff' || normalizedFormat === 'jpeg') {
    throw Error(normalizedFormat.toUpperCase() + ' export requires the macOS EquationFontMetrics renderer. Use svg, eps, pdf or png in portable mode.');
  }
  const {preview:rendered, request} = renderOutlines(ole, compactInline);
  const {width, height, depth, warnings, previewNotice} = rendered;
  if (normalizedFormat === 'svg') {
    const svg = applySvgBackground(rendered.svg, effectiveBackground);
    return {format: 'svg', bytes: Buffer.from(svg, 'utf8'), svg, width, height, depth, warnings, previewNotice, background: effectiveBackground};
  }
  if (normalizedFormat === 'eps') {
    const eps = renderVectorEps(request, {background: effectiveBackground});
    return {format: 'eps', bytes: Buffer.from(eps, 'ascii'), eps, width, height, depth, warnings, previewNotice, background: effectiveBackground};
  }
  if (normalizedFormat === 'pdf') {
    const pdf = renderVectorPdf(request, effectiveBackground);
    return {format: 'pdf', bytes: pdf, width, height, depth, warnings, previewNotice, background: effectiveBackground};
  }
  if (!Number.isInteger(dpi) || dpi < 1 || dpi > 1200) throw Error('Use an integer DPI between 1 and 1200');
  const svg = applySvgBackground(rendered.svg, effectiveBackground);
  const {png, pixelWidth, pixelHeight, scale} = await rasterizeNativeSvg(svg, width, height, {scale:dpi/72});
  return {format: 'png', bytes: png, width, height, depth, warnings, previewNotice, pixelWidth, pixelHeight, scale, dpi:Math.round(scale*72), background: effectiveBackground};
}

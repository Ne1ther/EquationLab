// TrueType fixtures built from scratch. Each glyph is a rectangle, with
// optional [advance, left, bottom, right, top] metrics in 1000 units/em.
function words(...values) {
  const data = Buffer.alloc(values.length * 2);
  values.forEach((value, i) => data.writeUInt16BE(value & 0xffff, i * 2));
  return data;
}
const uint = value => words(value >>> 16, value);
function checksum(data) {
  let sum = 0;
  for (let i = 0; i < data.length; i += 4) sum = (sum + data.readUInt32BE(i)) >>> 0;
  return sum;
}
function names(family, style, ps) {
  const full = family + ' ' + style;
  const strings = [family, style, 'Fixture-' + ps, full, 'Version 1.00', ps]
    .map(s => Buffer.from(s, 'utf16le').swap16());
  let offset = 0;
  const records = strings.map((s, i) => {
    const record = words(3, 1, 0x409, i + 1, s.length, offset);
    offset += s.length;
    return record;
  });
  return Buffer.concat([words(0, strings.length, 6 + 12 * strings.length), ...records, ...strings]);
}
function cmap(codes) {
  const ends = [...codes, 0xffff], n = ends.length, power = Math.floor(Math.log2(n));
  return words(0, 1, 3, 1, 0, 12, // Microsoft Unicode BMP, format 4
    4, 16 + 8 * n, 0, 2 * n, 2 << power, power, 2 * n - (2 << power),
    ...ends, 0, ...ends, ...codes.map((c, i) => i + 1 - c), 1, ...ends.map(() => 0));
}
export function syntheticFont(family, ps, codes, style = 0) {
  const rectangles = codes instanceof Map ? codes : new Map(codes.map(c => [c, [500, 0, 0, 317, 600]]));
  codes = [...rectangles.keys()].sort((a, b) => a - b);
  const boxes = codes.map(c => rectangles.get(c));
  const count = boxes.length + 1;
  const left = Math.min(...boxes.map(b => b[1])), bottom = Math.min(...boxes.map(b => b[2]));
  const right = Math.max(...boxes.map(b => b[3])), top = Math.max(...boxes.map(b => b[4]));
  const bold = style & 1, italic = style & 2;
  const os2 = Buffer.alloc(78);
  words(0, 500, bold ? 700 : 400, 5).copy(os2);
  os2.write('TEST', 58);
  words((bold ? 32 : 0) | (italic ? 1 : 0) | (style ? 0 : 64),
    codes[0], codes.at(-1), 800, -200, 0, 800, 200).copy(os2, 62);
  const glyphs = boxes.map(([, l, b, r, t]) => Buffer.concat([words(1, l, b, r, t, 3, 0),
    Buffer.from([0x01, 0x11, 0x21, 0x11]), words(l, r - l, b, t - b, b - t)]));
  const glyf = Buffer.concat(glyphs);
  const tables = {
    'OS/2': os2, cmap: cmap(codes), glyf,
    head: words(1, 0, 1, 0, 0, 0, 0x5f0f, 0x3cf5, 3, 1000,
      0, 0, 0, 0, 0, 0, 0, 0, left, bottom, right, top, style, 8, 2, 0, 0),
    hhea: words(1, 0, 800, -200, 0, Math.max(...boxes.map(b => b[0])), left,
      Math.min(...boxes.map(b => b[0] - b[3])), right, 1, 0, 0, 0, 0, 0, 0, 0, count),
    hmtx: words(500, 0, ...boxes.flatMap(([advance, l]) => [advance, l])),
    loca: words(0, 0, ...glyphs.map((g, i) => (i + 1) * g.length / 2)),
    maxp: words(1, 0, count, 4, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0),
    name: names(family, ['Regular', 'Bold', 'Italic', 'Bold Italic'][style], ps),
    post: Buffer.concat([words(3, 0, italic ? -12 : 0, 0, -100, 50), Buffer.alloc(20)]),
  };
  const directory = [words(1, 0, 10, 128, 3, 32)], bodies = [];
  let offset = 12 + 16 * 10, head;
  for (const [tag, data] of Object.entries(tables)) {
    const padded = Buffer.concat([data, Buffer.alloc((-data.length) & 3)]);
    if (tag === 'head') head = offset;
    directory.push(Buffer.from(tag), uint(checksum(padded)), uint(offset), uint(data.length));
    bodies.push(padded);
    offset += padded.length;
  }
  const font = Buffer.concat([...directory, ...bodies]);
  font.writeUInt32BE((0xb1b0afba - checksum(font)) >>> 0, head + 8);
  return font;
}

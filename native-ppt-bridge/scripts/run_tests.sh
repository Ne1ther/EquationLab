#!/bin/zsh
set -euo pipefail
cd "${0:A:h}/.."

root="$PWD"
office="/Applications/Microsoft PowerPoint.app/Contents"
frameworks="$office/Frameworks"
word_include="$root/../native-word-probe/include"
ppt_include="$root/include"
build_dir="$root/build"
bundle="$build_dir/EquationLabPptBridge.bundle"
bundle_bin="$bundle/Contents/MacOS/EquationLabPptBridge"
test_bin="$build_dir/ppt_bridge_tests"

mkdir -p "$build_dir"
xcrun clang++ -arch arm64 -std=c++20 -ObjC++ -fobjc-arc -Wall -Wextra -Werror -O1 \
  -I "$word_include" -I "$ppt_include" \
  "$root/tests/ppt_bridge_tests.mm" \
  -framework Foundation -framework CoreFoundation -framework CoreGraphics \
  -F "$frameworks" -framework COMBase -framework OLE -framework WLMKernel -Wl,-rpath,"$frameworks" \
  -o "$test_bin"

tmp_dir="$(mktemp -d "${TMPDIR:-/tmp}/equationlab-ppt-test.XXXXXX")"
server_pid=""
cleanup() {
  if [[ -n "$server_pid" ]]; then
    kill "$server_pid" 2>/dev/null || true
    wait "$server_pid" 2>/dev/null || true
  fi
  rm -rf "$tmp_dir"
}
trap cleanup EXIT

isolated=(env -i PATH=/usr/bin:/bin)

if [[ "${1:-}" == "--build-registry" ]]; then
  out_reg="${2:?Provide output .reg path}"
  "${isolated[@]}" MS_GENERATE_REGISTRY_FILE="$tmp_dir/EquationLab.reg" \
    MS_USER_REGISTRY="$tmp_dir/user.reg" \
    "$test_bin" --build-registry "$bundle_bin"
  [[ "$(sqlite3 -readonly "$tmp_dir/EquationLab.reg" 'PRAGMA integrity_check')" == "ok" ]]
  [[ "$(sqlite3 -readonly "$tmp_dir/EquationLab.reg" 'SELECT count(*) FROM HKEY_LOCAL_MACHINE_values')" == "13" ]]
  [[ "$(sqlite3 -readonly "$tmp_dir/EquationLab.reg" 'SELECT length(cache_table)>0 FROM db_metadata')" == "1" ]]
  mv "$tmp_dir/EquationLab.reg" "$out_reg"
  exit 0
fi

codesign --verify --strict "$bundle"
reg_file="$build_dir/EquationLab.reg"
[[ -f "$reg_file" ]]

print "=== 1. Stock PowerPoint registry (edit-only state == 2) ==="
"${isolated[@]}" MS_APPLICATION_REGISTRY="$office/Resources/ApplicationDB.reg" \
  MS_USER_REGISTRY="$tmp_dir/stock-user.reg" \
  "$test_bin" --stock "$bundle_bin"

print "=== 2. Preloaded EquationLab.reg + live local Node server round-trip ==="
cat > "$tmp_dir/test-server.mjs" <<EOF
import http from 'node:http';
import { pathToFileURL } from 'node:url';
const repo = '${root:h}';
const { nativeSessionOperation } = await import(pathToFileURL(repo + '/src/word-native-session.mjs').href);
const { pptWorkspace } = await import(pathToFileURL(repo + '/src/ppt-workspace.mjs').href);
const { makeNewOle } = await import(pathToFileURL(repo + '/src/new-formula.mjs').href);
const { inspectOle } = await import(pathToFileURL(repo + '/src/native.mjs').href);
const { nativePdf } = await import(pathToFileURL(repo + '/src/font-renderer.mjs').href);
const JSZip = (await import(pathToFileURL(repo + '/node_modules/jszip/lib/index.js').href)).default;
EOF
cat >> "$tmp_dir/test-server.mjs" <<'EOF'

async function makeSamplePptx() {
  const ole = makeNewOle('a^{2}+b^{2}=c^{2}');
  const zip = new JSZip();
  zip.file('ppt/presentation.xml', '<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>');
  zip.file('ppt/_rels/presentation.xml.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>');
  zip.file('ppt/slides/slide1.xml', '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><p:cSld><p:spTree><p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="42" name="Equation 1"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><a:graphic><a:graphicData><mc:AlternateContent><mc:Choice><p:oleObj progId="Equation.DSMT4" r:id="rIdOle1"/></mc:Choice><mc:Fallback><p:pic/></mc:Fallback></mc:AlternateContent></a:graphicData></a:graphic></p:graphicFrame></p:spTree></p:cSld></p:sld>');
  zip.file('ppt/slides/_rels/slide1.xml.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdOle1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/oleObject" Target="../embeddings/oleObject1.bin"/></Relationships>');
  zip.file('ppt/embeddings/oleObject1.bin', ole);
  return zip.generateAsync({ type: 'nodebuffer' });
}

async function makePayload(latex) {
  const ole = makeNewOle(latex);
  const native = inspectOle(ole).native;
  const preview = await nativePdf(ole, { forWord: true });
  return {
    native: native.toString('base64'),
    ...preview,
  };
}

let legacyTicket, rejectedWait = false, legacyRetried = false, modernWait = false;
const server = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
  let result;
  let code = 200;
  try {
    if (req.url === '/api/native-insert-open') result = await nativeSessionOperation('native-insert-open', body);
    else if (req.url === '/api/native-open') {
      result = await nativeSessionOperation('native-open', body);
      legacyTicket ??= result.ticket;
    } else if (req.url === '/api/native-poll') {
      if (body.ticket === legacyTicket) {
        if (body.waitMs !== undefined) {
          rejectedWait = true;
          throw Error('Invalid native session request fields');
        }
        legacyRetried = rejectedWait;
      } else if (legacyTicket && body.waitMs > 0 && body.waitMs <= 5000) modernWait = true;
      result = await nativeSessionOperation('native-poll', body);
    } else if (req.url === '/test-poll') result = { legacyRetried, modernWait };
    else if (req.url === '/api/native-read') result = await nativeSessionOperation('native-read', body);
    else if (req.url === '/api/native-ack') result = await nativeSessionOperation('native-ack', body);
    else if (req.url === '/api/native-cancel') result = await nativeSessionOperation('native-cancel', body);
    else if (req.url.startsWith('/api/ppt-')) result = await pptWorkspace.handle(req.url.slice(5), body);
    else if (req.url === '/test-sample-pptx') {
      const buf = await makeSamplePptx();
      result = { pptxBase64: buf.toString('base64') };
    } else if (req.url === '/test-complete-insert') {
      const payload = await makePayload('E=mc^{2}');
      await nativeSessionOperation('native-complete', { ticket: body.ticket, ...payload });
      result = { ok: true };
    } else if (req.url === '/test-complete-edit') {
      const payload = await makePayload('\\frac{a+b}{c^{2}}+1');
      await nativeSessionOperation('native-complete', { ticket: body.ticket, ...payload });
      result = { ok: true };
    } else if (req.url === '/test-status') {
      result = await nativeSessionOperation('native-status', body);
    } else {
      code = 404;
      result = { error: 'Not found' };
    }
  } catch (err) {
    code = err.status || 400;
    result = { error: err.message };
  }
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(result));
});

server.listen(0, '127.0.0.1', () => {
  console.log(`READY http://127.0.0.1:${server.address().port}`);
});
EOF

(cd "$root/.." && node "$tmp_dir/test-server.mjs") > "$tmp_dir/server.log" 2>&1 &
server_pid=$!

base_url=""
for i in {1..50}; do
  if [[ -s "$tmp_dir/server.log" ]]; then
    line="$(head -n 1 "$tmp_dir/server.log")"
    if [[ "$line" == READY\ http://* ]]; then
      base_url="${line#READY }"
      break
    fi
  fi
  sleep 0.1
done
if [[ -z "$base_url" ]]; then
  cat "$tmp_dir/server.log" >&2
  exit 1
fi

mkdir -p "$tmp_dir/receipts"
"${isolated[@]}" MS_APPLICATION_REGISTRY="$office/Resources/ApplicationDB.reg" \
  MS_APPLICATION_REGISTRY2="$reg_file" \
  MS_USER_REGISTRY="$tmp_dir/full-user.reg" \
  "$test_bin" --full "$bundle_bin" "$base_url" "$tmp_dir/receipts"

print "=== 3. Verify freshly inserted OLE CFB matches canonical MathType storage ==="
(cd "$root/.." && node -e "
import('node:fs/promises').then(async fs => {
  const assert = (await import('node:assert/strict')).default;
  const CFB = (await import('cfb')).default;
  const { inspectOle, oleLatex, template } = await import('./src/native.mjs');
  const bytes = await fs.readFile(process.argv[1]);
  const cfb = CFB.read(bytes, { type: 'buffer' });
  assert.equal(cfb.FileIndex[0].clsid, '03ce020000000000c000000000000046', 'Root CLSID must be MathType Equation.DSMT4');
  const getStream = (name) => {
    const idx = cfb.FullPaths.indexOf('Root Entry/' + name);
    assert.ok(idx >= 0, 'Missing mandatory OLE stream: ' + JSON.stringify(name));
    return Buffer.from(cfb.FileIndex[idx].content);
  };
  for (const name of ['\x01CompObj', '\x01Ole', '\x03ObjInfo']) {
    assert.deepEqual(getStream(name), Buffer.from(template.streams[name], 'base64'), 'Stream mismatch: ' + JSON.stringify(name));
  }
  const inspected = inspectOle(bytes);
  assert.equal(oleLatex(bytes), 'E=mc^{2}', 'Equation Native must round-trip to exact LaTeX');
  assert.equal(inspected.native.readUInt16LE(0), 28);
  assert.equal(inspected.native.readUInt32LE(2), 0x20000);
  console.log('PASS inserted-ole.bin matches canonical MathType 6.0 / Equation.DSMT4 OLE 2.0 storage byte-for-byte');
});
" "$tmp_dir/receipts/inserted-ole.bin")

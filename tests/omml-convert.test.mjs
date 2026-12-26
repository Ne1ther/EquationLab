import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import vm from 'node:vm';
import JSZip from 'jszip';
import {createDocx,hash,inspectDocx,NS} from '../src/document.mjs';
import {parseDocxXml,resolveDocxPart} from '../src/document-audit.mjs';
import {convertOmml,latexToOmml,ommlToLatex} from '../src/omml-convert.mjs';
import {makeNewOle} from '../src/new-formula.mjs';
import {oleLatex} from '../src/native.mjs';
import {execute} from '../src/headless-cli.mjs';
import {desktopRequest} from '../src/desktop-rpc.mjs';

const M = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
const formula = s => `<m:oMath xmlns:m="${M}" xmlns:w="${NS.w}">${s}</m:oMath>`;
const run = (s,pr='') => `<m:r>${pr}<m:t>${s}</m:t></m:r>`;
const slot = (name,s) => `<m:${name}>${run(s)}</m:${name}>`;
const display = s => `<m:oMathPara xmlns:m="${M}">${s}</m:oMathPara>`;
const forward = (input,options) => convertOmml(input,{direction:'omml-to-native',...options});
const back = (input,options) => convertOmml(input,{direction:'native-to-omml',...options});
const nodes = (doc,name,ns=M) => Array.from(doc.getElementsByTagNameNS(ns,name));
const canonical = latex => oleLatex(makeNewOle(latex));
const example = new URL('../docs/examples/equation-lab-30-formulas.docx',import.meta.url);

async function fixture(body, change, existing = []) {
  const zip = await JSZip.loadAsync(await createDocx(existing,{fragment:true}));
  const file = 'word/document.xml', xml = await zip.file(file).async('string');
  zip.file(file,xml.replace('<w:body>',() => '<w:body>' + body));
  await change?.(zip);
  return zip.generateAsync({type:'nodebuffer'});
}

async function files(t) {
  const dir = await mkdtemp(join(tmpdir(),'omml-convert-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const input = join(dir,'input.docx'), out = join(dir,'output.docx');
  const bytes = await fixture(`<w:p>${formula(run('α+β'))}</w:p>`);
  await writeFile(input,bytes);
  return {dir,input,out,bytes};
}

const academic = [
  ['fraction, indexed and square roots',String.raw`\frac{a+b}{\sqrt[3]{c}}+\sqrt{y}`,['f','rad']],
  ['all four script forms',String.raw`x_i+y^2+a_j^n+\prescript{14}{6}{C}`,['sSub','sSup','sSubSup','sPre']],
  ['limits and grouped operands',String.raw`\sum_{i=1}^n{x_i+y_i}+\prod_{k=1}^m{k}`,['nary','sub','sup']],
  ['integrals',String.raw`\int_0^1{x^2\,\mathrm{d}x}+\iint_0^1{xy}`,['nary','sSup']],
  ['matrix and fences',String.raw`\left[\begin{matrix}a&b\\c&d\end{matrix}\right]`,['m','mr','d']],
  ['operators and limits',String.raw`\sin x+\cos^2 y+\lim_{x\to 0}x+\overset{a}{b}+\underset{k}{z}`,['limLow','limUpp','func']],
  ['accents and bars',String.raw`\hat{x}+\vec{y}+\ddot{z}+\widehat{AB}+\overline{ab}+\underline{n}`,['acc','bar']],
  ['alignment',String.raw`\begin{aligned}x&=1\\y&=2\end{aligned}`,['eqArr']],
  ['text, styles and alphabets',String.raw`\text{结果为 }\mathbf{x}\boldsymbol{α}\mathit{i}\mathrm{p}+\mathbb{R}+\mathcal{A}`,['rPr','sty','nor']],
  ['inequalities and primes',String.raw`f'(x)<f''(x)\leq \pi`,['sSup']],
];
for (const [name,latex,expected] of academic) {
  test(`Native → editable OMML → Native preserves ${name}`,async () => {
    const original = await createDocx([{latex}],{fragment:true});
    const word = await back(original);
    assert.equal(word.report.summary.converted,1,JSON.stringify(word.report.targets));
    const {doc,ommlCount,objects} = await inspectDocx(word.buffer);
    assert.equal(ommlCount,1);
    assert.equal(objects.length,0);
    for (const tag of expected) assert.ok(nodes(doc,tag).length,tag);
    const converted = await forward(word.buffer);
    assert.equal(converted.report.summary.converted,1,JSON.stringify(converted.report.targets));
    const copy = await inspectDocx(converted.buffer);
    assert.equal(copy.ommlCount,0);
    assert.equal(copy.objects[0].progId,'Equation.DSMT4');
    assert.equal(copy.objects[0].latex,canonical(latex));
    const png = await copy.zip.file(copy.objects[0].imagePath).async('nodebuffer');
    assert.equal(png.subarray(1,4).toString(),'PNG');
  });
}

test('hand-authored Word math with alternative namespace prefixes, styles, scripts and literal characters',async () => {
  const vars = ['p','b','i','bi'].map((style,i) => run('pqrv'[i],`<m:rPr><m:sty m:val="${style}"/></m:rPr>`)).join('');
  const f = `<m:f><m:num><m:rad><m:radPr><m:degHide m:val="1"/></m:radPr><m:deg/>${slot('e','x')}</m:rad></m:num>${slot('den','2')}</m:f>`;
  const styles = run('u','<w:rPr><w:b/><w:i/><w:color w:val="FF0000"/><w:sz w:val="21"/></w:rPr>');
  const input = await fixture(`<w:p>${formula(vars+run('=')+f+styles).replaceAll('m:','math:').replace('xmlns:m=', 'xmlns:math=')}</w:p>`);
  const {buffer,report} = await forward(input);
  assert.equal(report.summary.converted,1,JSON.stringify(report));
  const [o] = (await inspectDocx(buffer)).objects;
  assert.equal(o.latex,canonical(String.raw`\mathrm{p}\mathbf{q}\mathit{r}\boldsymbol{v}=\frac{\sqrt{x}}{2}\textcolor{#ff0000}{\boldsymbol{u}}`));
  assert.equal(o.typography.sizes[0].value,'10.5');
  const literal = ommlToLatex(formula(run(String.raw`\frac{1}{2}&amp;&lt;`)));
  assert.match(literal,/\\backslash /);
  assert.doesNotMatch(literal,/\\frac\{/);
  assert.throws(() => ommlToLatex('<!DOCTYPE x>'+formula(run('x'))),/declarations/);
});

test('standalone OMML and prose preserve field instructions, tabs, paragraph properties and bookmark ranges',async () => {
  const inline = formula(run('α+β')), block = display(
    '<m:oMathParaPr><m:jc m:val="right"/></m:oMathParaPr>' +
    formula(`<m:sSubSup>${slot('e','a')}${slot('sub','j')}${slot('sup','2')}</m:sSubSup>`));
  const text = '<w:p><w:r><w:t>若 x &lt; 2 则</w:t></w:r>'+inline+'<w:r><w:t> and more.</w:t></w:r></w:p>';
  const numbered = '<w:p><w:pPr><w:pStyle w:val="Eqn"/><w:jc w:val="right"/></w:pPr><w:bookmarkStart w:id="9" w:name="KeepMe"/>'+
    block+'<w:bookmarkEnd w:id="9"/><w:r><w:tab/></w:r><w:fldSimple w:instr="SEQ Equation"><w:r><w:t>(7)</w:t></w:r></w:fldSimple></w:p>';
  const bytes = await fixture(text+numbered);
  const a = await forward(bytes), b = await back(a.buffer);
  assert.deepEqual(a.report.targets.map(row => row.mode),['inline','display']);
  assert.deepEqual(b.report.targets.map(row => row.mode),['inline','display']);
  for (const copy of [a.buffer,b.buffer]) {
    const {doc} = await inspectDocx(copy);
    assert.deepEqual(nodes(doc,'t',NS.w).map(n => n.textContent),['若 x < 2 则',' and more.','(7)']);
    assert.equal(nodes(doc,'bookmarkStart',NS.w)[0].getAttributeNS(NS.w,'name'),'KeepMe');
    assert.equal(nodes(doc,'bookmarkEnd',NS.w)[0].getAttributeNS(NS.w,'id'),'9');
    assert.equal(nodes(doc,'pStyle',NS.w)[0].getAttributeNS(NS.w,'val'),'Eqn');
    assert.equal(nodes(doc,'fldSimple',NS.w)[0].getAttributeNS(NS.w,'instr'),'SEQ Equation');
    assert.equal(nodes(doc,'tab',NS.w).length,1);
  }
  const {doc} = await inspectDocx(b.buffer);
  assert.equal(nodes(doc,'oMathPara').length,1);
  assert.equal(nodes(doc,'jc')[0].getAttributeNS(M,'val'),'right');
  assert.equal(nodes(doc,'sSubSup').length,1);
});

test('display groups keep internal bookmarks and use a single paragraph, including body-level inputs',async () => {
  const group = display(formula(run('x'))+'<w:bookmarkStart w:id="1" w:name="eq"/>'+formula(run('y'))+'<w:bookmarkEnd w:id="1"/>');
  const result = await forward(await fixture(group));
  const {doc,objects} = await inspectDocx(result.buffer);
  assert.deepEqual(objects.map(o => o.latex),['x','y']);
  assert.equal(nodes(doc,'p',NS.w).length,1);
  assert.equal(nodes(doc,'bookmarkStart',NS.w)[0].nextSibling.localName,'r');
  assert.equal(nodes(doc,'jc',NS.w)[0].getAttributeNS(NS.w,'val'),'center');
});

test('a header without a rels file gets local links. Existing objects and part names never collide',async () => {
  const input = await fixture(`<w:p>${formula(run('a'))}</w:p>`, zip => {
    zip.file('word/header1.xml',`<w:hdr xmlns:w="${NS.w}"><w:p>${formula(run('b'))}</w:p></w:hdr>`);
    zip.file('word/embeddings/ommlEquation1.bin','unrelated');
  },[{latex:'c'}]);
  const before = await inspectDocx(input);
  const result = await forward(input);
  const after = await inspectDocx(result.buffer);
  assert.deepEqual(after.objects.map(o => o.latex),['a','c','b']);
  assert.equal(after.objects[1].nativeSha256,before.objects[0].nativeSha256);
  assert.equal(await after.zip.file('word/embeddings/ommlEquation1.bin').async('string'),'unrelated');
  assert.equal(new Set(after.objects.map(o => o.element.getAttribute('ShapeID'))).size,3);
  assert.ok(after.zip.file('word/_rels/header1.xml.rels'));
  const word = await back(result.buffer);
  assert.equal((await inspectDocx(word.buffer)).ommlCount,3);
});

test('missing arguments, empty groups, hidden data, revisions and unknown elements retain the entire formula',async () => {
  const bad = [
    formula(''), formula('<m:f>'+slot('num','3')+'</m:f>'),
    formula(`<m:nary><m:naryPr><m:subHide/></m:naryPr>${slot('sub','secret')}${slot('e','x')}</m:nary>`),
    '<w:del>'+formula(run('deleted'))+'</w:del>',
    display(formula(run('keep'))+formula('<m:phant>'+slot('e','hidden')+'</m:phant>')), display('')
  ];
  const bytes = await fixture('<w:p>'+bad.join('') + formula(run('x')) +'</w:p>');
  const dry = await forward(bytes,{dryRun:true});
  assert.equal(dry.buffer,undefined);
  assert.equal(dry.report.summary.converted,0);
  const {report,buffer} = await forward(bytes);
  assert.equal(report.planSha256,dry.report.planSha256);
  assert.equal(report.summary.converted,1);
  assert.equal(report.summary.skipped,7);
  assert.ok(report.unsupportedStructures.includes('m:phant'));
  assert.ok(report.unsupportedStructures.includes('m:den'));
  assert.ok(report.targets.filter(row => row.status === 'skipped').every(t => t.reason));
  const doc = await inspectDocx(buffer);
  assert.equal(doc.ommlCount,6);
  assert.equal(doc.objects[0].latex,'x');
  assert.equal(nodes(doc.doc,'phant')[0].textContent,'hidden');
  assert.deepEqual((await forward(buffer)).buffer,buffer);
});

test('signed, protected or malformed documents fail closed before publication',async () => {
  const body = `<w:p>${formula(run('x'))}</w:p>`;
  await assert.rejects(forward(await fixture(body,zip => zip.file('_xmlsignatures/sig1.xml','x'))),/Signed/);
  await assert.rejects(forward(await fixture(body,zip => zip.file('word/settings.xml',
    `<w:settings xmlns:w="${NS.w}"><w:documentProtection w:enforcement="1"/></w:settings>`))),/Protected/);
  await assert.rejects(forward(await fixture('<w:p><m:oMath>')));
  await assert.rejects(convertOmml(await fixture(body),{direction:'other'}),/direction/);
});

test('shared media, mixed runs and damaged native data survive partial conversions',async () => {
  const input = await fixture('',async zip => {
    const name = 'word/document.xml', text = await zip.file(name).async('string');
    zip.file(name,text.replace('rImg2','rImg1').replace(/(<o:OLEObject [^>]*r:id="rOle2"\/><\/w:object>)/,'$1<w:t>保留</w:t>'));
    zip.file('word/embeddings/oleObject3.bin','bad-data');
  },[{latex:'a'},{latex:'b'},{latex:'c'}]);
  const result = await back(input);
  assert.deepEqual(result.report.targets.map(t => t.status),['converted','skipped','skipped']);
  const zip = await JSZip.loadAsync(result.buffer);
  assert.ok(zip.file('word/media/image1.png'));
  assert.equal(zip.file('word/embeddings/oleObject1.bin'),null);
  assert.ok(zip.file('word/embeddings/oleObject2.bin'));
  assert.equal(await zip.file('word/embeddings/oleObject3.bin').async('string'),'bad-data');
  assert.match(await zip.file('word/document.xml').async('string'),/保留/);
});

test('CLI returns JSON, denies existing files, stale snapshots and unapproved skips',async t => {
  const {dir,input,out,bytes} = await files(t);
  const options = {direction:'omml-to-native',input,out};
  const cli = spawnSync(process.execPath,['bin/equationlab','convert-omml',input,'--direction',options.direction,'--dry-run','--json'],{encoding:'utf8'});
  assert.equal(cli.status,0,cli.stderr);
  assert.equal(JSON.parse(cli.stdout).summary.ready,1);
  assert.deepEqual(await readdir(dir),['input.docx']);
  await assert.rejects(execute('convert-omml',{...options,out:input}),/new copy/);
  await assert.rejects(execute('convert-omml',{...options,sourceSha256:'0'.repeat(64)}),/Source changed/);
  assert.equal(hash(await readFile(input)),hash(bytes));
  await writeFile(input,await fixture(`<w:p>${formula(run('x'))}${formula('<m:unsupported/>')}</w:p>`));
  await assert.rejects(execute('convert-omml',options),error => {
    assert.match(error.message,/Skipped 1/);
    assert.equal(error.report.summary.converted,0);
    assert.deepEqual(error.report.targets.map(t => t.status),['ready','skipped']);
    assert.deepEqual(error.report.unsupportedStructures,['m:unsupported']);
    return true;
  });
  assert.deepEqual(await readdir(dir),['input.docx']);
  const result = await execute('convert-omml',{...options,allowSkipped:true});
  assert.equal(result.summary.skipped,1);
  assert.equal(result.summary.converted,1);
  assert.equal((await inspectDocx(await readFile(out))).ommlCount,1);
  await assert.rejects(execute('convert-omml',{...options,allowSkipped:true}),/already exists/);
  assert.equal(hash(await readFile(out)),result.outputSha256);
  assert.deepEqual((await readdir(dir)).sort(),['input.docx','output.docx']);
});

test('MCP validates the direction and converts a snapshot to a new copy',async t => {
  const {input,out,bytes} = await files(t);
  const args = {input,sourceSha256:hash(bytes),direction:'omml-to-native'};
  const req = (id,method,params) => JSON.stringify({jsonrpc:'2.0',id,method,params});
  const call = (id,options) => req(id,'tools/call',{name:'equationlab_convert_omml',arguments:options});
  const lines = [
    req(0,'initialize',{protocolVersion:'2025-06-18',clientInfo:{name:'test',version:'1'},capabilities:{}}),
    req(undefined,'notifications/initialized'),call(1,{...args,dryRun:true,direction:'invalid'}),
    call(2,{...args,dryRun:true}),call(3,{...args,out})
  ];
  const child = spawnSync(process.execPath,['bin/equationlab','mcp'],{input:lines.join('\n')+'\n',encoding:'utf8'});
  assert.equal(child.status,0,child.stderr);
  const [,invalid,preview,apply] = child.stdout.trim().split('\n').map(s => JSON.parse(s));
  assert.equal(invalid.error.code,-32602);
  assert.equal(preview.result.structuredContent.summary.ready,1);
  assert.equal(apply.result.structuredContent.summary.converted,1);
  assert.equal(apply.result.structuredContent.outputSha256,hash(await readFile(out)));
});

test('desktop saved-file tool requires neither a Word ticket nor a selected OLE and rechecks the plan',async t => {
  const {input,out,bytes} = await files(t);
  const calls = [];
  const context = vm.createContext({window:{},source:null,wordTicket:null,perform:fn => fn(),
    native:async(action,payload) => {
      if (action === 'chooseDocumentToolSource') return {path:input,name:'input.docx'};
      if (action === 'documentToolsResult') return calls.push(payload);
      return desktopRequest({action,payload:{...payload,output:out}});
    }});
  vm.runInContext(await readFile(new URL('../desktop/document-tools.js',import.meta.url),'utf8'),context);
  await context.window.nativeDocumentOmmlPlan('omml-to-native');
  assert.equal(calls[0].kind,'omml');
  const {planSha256,sourceSha256} = calls[0].result;
  await assert.rejects(desktopRequest({action:'documentOmmlApply',payload:{input,output:out,sourceSha256,planSha256,direction:'native-to-omml'}}),/Conversion changed/);
  await writeFile(input,await fixture('<w:p/>'));
  await assert.rejects(context.window.nativeApplyDocumentTool(),/Source changed/);
  await writeFile(input,bytes);
  await context.window.nativeApplyDocumentTool();
  assert.equal(calls.at(-1).kind,'saved');
  assert.equal(calls.at(-1).result.ready,1);
  assert.equal((await inspectDocx(await readFile(out))).objects[0].latex,canonical('α+β'));
});

test('shipped numbered document retains fields, bookmarks and relationships across both conversions',async () => {
  const bytes = await readFile(example);
  const original = await inspectDocx(bytes);
  const first = await back(bytes), second = await forward(first.buffer), third = await back(second.buffer);
  const identity = doc => ['t','instrText','bookmarkStart','bookmarkEnd','fldSimple','fldChar','pStyle','tab'].map(
    name => nodes(doc,name,NS.w).map(n => [n.textContent,...Array.from(n.attributes).map(a => [a.name,a.value])]));
  for (const [result,count] of [[first,30],[second,0],[third,30]]) {
    assert.equal(result.report.summary.converted,30);
    assert.equal(result.report.summary.skipped,0);
    const {doc,objects,ommlCount} = await inspectDocx(result.buffer);
    assert.equal(objects.length,30-count);
    assert.equal(ommlCount,count);
    assert.deepEqual(identity(doc),identity(original.doc));
    const zip = await JSZip.loadAsync(result.buffer,{checkCRC32:true});
    assert.equal(Object.keys(zip.files).filter(s => s.endsWith('.bin')).length,30-count);
    for (const entry of Object.values(zip.files)) {
      if (!/\.(xml|rels)$/.test(entry.name)) continue;
      const xml = parseDocxXml(await entry.async('string'));
      if (!entry.name.endsWith('.rels')) continue;
      const owner = entry.name.replace(/_rels\/([^/]*)\.rels$/,'$1') || '_root.xml';
      for (const link of nodes(xml,'Relationship',NS.rels)) {
        if (link.getAttribute('TargetMode') === 'External') continue;
        const path = resolveDocxPart(link.getAttribute('Target'),owner);
        assert.ok(zip.file(path),path);
      }
    }
    for (const item of objects) {
      const before = original.objects[item.index];
      assert.equal(item.layout.numberText,before.layout.numberText);
      if (item.index === 20) {
        assert.match(first.report.targets[item.index].warnings.join(' '),/baseline/);
        assert.equal(item.latex,String.raw`A=\left(\begin{matrix}a&b\\c&d\end{matrix}\right)`);
      } else assert.equal(item.latex,before.latex);
    }
  }
  const math = async result => nodes((await inspectDocx(result.buffer)).doc,'oMath').map(n => ommlToLatex(n));
  assert.deepEqual(await math(first),await math(third));
});


test('native inline and display mode, non-default variable face and function arguments remain distinct',async () => {
  const input = await createDocx([
    {latex:'x',typography:{styles:{3:{style:0}}}},
    {latex:String.raw`\sin(x)+\operatorname{erf}(y)`,layout:{mode:'display'}},
    {latex:String.raw`\mtfont{Arial}{1}{A}`}
  ],{fragment:true});
  const word = await back(input);
  assert.deepEqual(word.report.targets.map(t => t.mode),['inline','display','inline']);
  const {doc} = await inspectDocx(word.buffer);
  assert.equal(nodes(doc,'func').length,2);
  assert.equal(nodes(doc,'sty')[0].getAttributeNS(M,'val'),'p');
  assert.equal(nodes(doc,'rFonts',NS.w)[0].getAttributeNS(NS.w,'ascii'),'Arial');
  const result = await forward(word.buffer);
  const {objects} = await inspectDocx(result.buffer);
  assert.deepEqual(objects.map(o => o.latex),[String.raw`\mathrm{x}`,canonical(String.raw`\sin(x)+\operatorname{erf}(y)`),String.raw`\mtfont{Arial}{1}{A}`]);
});

test('Word alignment marks, named functions and multiple matrix delimiters use native templates',async () => {
  const aligned = a => `<m:e>${run(a)}${run('=1','<m:rPr><m:aln/></m:rPr>')}</m:e>`;
  const array = formula(`<m:eqArr>${aligned('x')}${aligned('y')}</m:eqArr>`);
  const fn = formula(`<m:func>${slot('fName','sin')}${slot('e','x')}</m:func>`);
  const d = formula(`<m:d><m:dPr><m:begChr m:val="["/><m:sepChr m:val="|"/><m:endChr m:val="]"/></m:dPr>${slot('e','x')}${slot('e','y')}</m:d>`);
  const {report,buffer} = await forward(await fixture(`<w:p>${array}${fn}${d}</w:p>`));
  assert.equal(report.summary.converted,3,JSON.stringify(report));
  assert.match(report.targets[2].warnings[0],/separator/);
  const {objects} = await inspectDocx(buffer);
  assert.deepEqual(objects.map(o => o.latex),[String.raw`\begin{aligned}x&=1\\y&=1\end{aligned}`,canonical('\\sin x'),canonical('\\left[x|y\\right]')]);
});

test('unsupported native templates stay as original editable OLE and unrecognized members are inventoried',async () => {
  const input = await createDocx([{latex:'x'},{latex:String.raw`\begin{array}{c|c}a&b\\c&d\end{array}`}],{fragment:true});
  const before = await inspectDocx(input);
  const {buffer,report} = await back(input);
  assert.equal(report.summary.skipped,1);
  assert.ok(report.unsupportedStructures.includes('Matrix partition lines'));
  const after = await inspectDocx(buffer);
  assert.equal(after.ommlCount,1);
  assert.deepEqual(after.objects[0].ole,before.objects[1].ole);
});

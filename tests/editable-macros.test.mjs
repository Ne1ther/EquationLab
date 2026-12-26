import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import vm from 'node:vm';
import {makeOle,inspectOle,oleLatex,replaceOleLatex} from '../src/native.mjs';
import {renderNative} from '../src/font-renderer.mjs';
import {publicEquationLatex} from '../src/public-latex.mjs';
import {validateLatex} from 'mathlive/ssr';

const directory=await mkdtemp(join(tmpdir(),'equation-editable-macro-test-'));
let mathlive;
// The parser is bundled with custom-element class declarations. No element or
// DOM is instantiated; this inert base lets us exercise the actual parser/AST.
const previousHTMLElement=globalThis.HTMLElement;globalThis.HTMLElement=class {};
try {
 const source=await readFile(new URL('../node_modules/mathlive/mathlive.mjs',import.meta.url),'utf8');
 const expose=`\nexport function equationTestParse(text,definitions){const context={...getDefaultContext()};const macros=normalizeMacroDictionary(definitions);context.getMacro=token=>getMacroDefinition(token,macros);return new Atom({type:'root',mode:'math',body:parseLatex(text,{context,parseMode:'math',mathstyle:'displaystyle'})});}\n`;
 const file=join(directory,'mathlive-test.mjs');await writeFile(file,source+expose);mathlive=await import(pathToFileURL(file));
} catch(error) {await rm(directory,{recursive:true,force:true});throw Error(`MathLive parser fixture failed: ${error.message}`);}
test.after(async()=>{if(previousHTMLElement===undefined)delete globalThis.HTMLElement;else globalThis.HTMLElement=previousHTMLElement;await rm(directory,{recursive:true,force:true});});
const context=vm.createContext({window:{}});
vm.runInContext(await readFile(new URL('../desktop/catalog-macros.js',import.meta.url),'utf8'),context);
vm.runInContext(await readFile(new URL('../desktop/editable-macros.js',import.meta.url),'utf8'),context);
const sourceDefinitions={sfrac:{args:2,def:'{}^{#1}\\!/\\!{}_{#2}',expand:false},sout:{args:1,def:'\\enclose{horizontalstrike}{#1}',expand:false},overbracket:{args:1,def:'\\overbrace{#1}',expand:false},underbracket:{args:1,def:'\\underbrace{#1}',expand:false},eltab:{args:0,def:'\\hspace{1em}',expand:false},...context.window.equationCatalogMacros};
sourceDefinitions.mtpile={args:3,def:'#3',expand:false};sourceDefinitions.mtmissing={args:5,def:'\\square',expand:false};sourceDefinitions.mtstix={args:4,def:'#4',expand:false};
const definitions=context.window.prepareEquationMacros(sourceDefinitions);
function parse(text){const root=mathlive.equationTestParse(context.window.safeEquationMacroLatex(text),definitions);return {root,mf:{_mathfield:{model:{root}}},value:()=>root.bodyToLatex({expandMacro:false})};}
function direct(node){return [...Object.values(node._branches||{}).flat(),...(node._rows||[]).flat(2)].filter(Boolean);}
function all(root){const result=[];function walk(n){result.push(n);for(const c of direct(n))walk(c);}walk(root);return result;}
function editLiteral(root,from,to){const atom=all(root).find(n=>n.value===from&&n.type!=='first');assert.ok(atom,`literal ${from} exists`);atom.value=to;atom.command=to;atom.isDirty=true;return atom;}
const tex=String.raw;

test('A public copy of a native pile with a diagonal fraction pastes back as one editable fraction',()=>{
 const original=makeOle(tex`\left\{\mtpile{1}{1}{\begin{gathered}w_j=\mtfrac{6}{\left(N\times P(j)\right)^{-\beta}}{\max\nolimits_i w_i}\\w_i=\left(N\times P(i)\right)^{-\beta}\end{gathered}}\right.`);
 const copied=publicEquationLatex(oleLatex(original));
 assert.doesNotMatch(copied,/\\(?:mt[A-Za-z]+|!)/);
 assert.deepEqual(validateLatex(copied),[]);
 const pasted=parse(copied);context.window.syncEquationMacros(pasted.mf);
 const decoded=oleLatex(makeOle(pasted.value()));
 assert.match(decoded,/\\frac\{\\left\(N\\times /);
 assert.match(decoded,/\{\\max\\nolimits _\{i\}w_\{i\}\}/);
 assert.equal(decoded.split('\\frac').length,2);
});

test('Copied overbrackets and strikeouts retain their native meaning when pasted',()=>{
 const original=tex`\overbracket{AB}^{n}+\sout{xy}+\mtembO{z}`;
 const copied=publicEquationLatex(oleLatex(makeOle(original)));
 assert.equal(copied,tex`\overbracket{AB}^{n}+\sout{xy}+\sout{z}`);
 const pasted=parse(copied);context.window.syncEquationMacros(pasted.mf);
 const parsed=inspectOle(makeOle(pasted.value())).parsed.records;
 const templates=parsed.find(n=>n.type===1).children.filter(n=>n.type===3);
 assert.deepEqual(templates.map(n=>[n.selector,n.variation]),[[25,1],[36,1],[36,1]]);
});

test('A public copy of a native joint-status mark pastes back into the same template',()=>{
 const original=makeOle(tex`\mtjstat{AB}`);
 const copied=publicEquationLatex(oleLatex(original));
 assert.equal(copied,tex`\overgroup{AB}`);
 assert.deepEqual(validateLatex(copied),[]);
 const pasted=parse(copied);context.window.syncEquationMacros(pasted.mf);
 assert.deepEqual(makeOle(pasted.value()),original);
});

test('Every quick-access entry survives actual MathLive parsing and native preview',async()=>{
 const app=await readFile(new URL('../desktop/app.js',import.meta.url),'utf8');
 const literal=/const groups=(\{[\s\S]*?\n\});/.exec(app)?.[1];assert.ok(literal);
 const groups=vm.runInNewContext('('+literal+')');
 for(const [category,entries]of Object.entries(groups))for(const [label,latex]of entries){
  const state=parse(latex.replaceAll('#0','x').replaceAll('#?','n'));context.window.syncEquationMacros(state.mf);
  try{await renderNative(makeOle(state.value()),{raster:false});}catch(error){throw Error(`${category}/${label}: ${state.value()}: ${error.message}`);}
 }
});

test('Prepared macro bodies expose editable argument regions while zero-argument tabs remain atomic',()=>{
 assert.equal(definitions.mtmatrix.captureSelection,false);assert.equal(definitions.eltab.captureSelection,true);
 assert.match(definitions.mtmatrix.def,/equationlab-owner=mtmatrix,equationlab-arg=4/);
 assert.doesNotMatch(definitions.mtmatrix.def,/equationlab-arg=1/);
 const {root}=parse(tex`\mtmatrix{129}{129}{4}{\begin{matrix}a&b\\c&d\end{matrix}}`);
 const macro=all(root).find(n=>n.type==='macro'&&n.command==='\\mtmatrix');assert.equal(macro.captureSelection,false);
 const a=all(root).find(n=>n.value==='a');assert.equal(a.inCaptureSelection,false);
});

test('MathLive synchronization preserves the external STIX glyph metadata and keeps the visible argument editable',()=>{
 const latex=tex`x+\mtstix{b1}{0}{2113}{\ell }`,state=parse(latex);
 context.window.syncEquationMacros(state.mf);
 const updated=state.value();
 assert.match(updated,/\\mtstix\{b1\}\{0\}\{2113\}\{\\ell\s*\}/);
 assert.deepEqual(inspectOle(makeOle(updated)).native,inspectOle(makeOle(latex)).native);
 assert.match(definitions.mtstix.def,/equationlab-owner=mtstix,equationlab-arg=4/);
});

test('The Identity matrix keeps its native prime while 1 is edited to 10 in MathLive',()=>{
 const source=makeOle(tex`\begin{matrix}Identity=x&Identity'=1\end{matrix}`),
  latex=oleLatex(source),state=parse(latex);
 assert.match(latex,/Identit\\mtembD\{y\}=1/);
 context.window.syncEquationMacros(state.mf);
 assert.deepEqual(replaceOleLatex(source,state.value()),source);

 editLiteral(state.root,'1','10');
 context.window.syncEquationMacros(state.mf);
 const edited=replaceOleLatex(source,state.value()),line=inspectOle(edited).parsed.records.find(n=>n.type===1);
 const matrix=line.children.find(n=>n.type===5),[original,changed]=matrix.children.filter(n=>n.type===1);
 assert.equal(matrix.cols,2);
 assert.equal(original.children.filter(n=>n.type===2).map(n=>String.fromCharCode(n.code)).join(''),'Identity=x');
 const chars=changed.children.filter(n=>n.type===2);
 assert.equal(chars.map(n=>String.fromCharCode(n.code)).join(''),'Identity=10');
 assert.deepEqual(chars.find(n=>n.code===121).children.map(n=>n.embellishment),[5]);
 assert.ok(changed.children.every(n=>n.type!==3));
});

test('Editable native single, double and triple primes coexist with subscript, star and explicit prime superscripts',()=>{
 const source=makeOle(tex`x_i'+N'^{*}+y''+z'''+a^{\prime}+b^{\doubleprime}`),state=parse(oleLatex(source));
 editLiteral(state.root,'y','v');
 context.window.syncEquationMacros(state.mf);
 const edited=replaceOleLatex(source,state.value()),line=inspectOle(edited).parsed.records.find(n=>n.type===1);
 const chars=line.children.filter(n=>n.type===2&&n.children?.length);
 assert.deepEqual(chars.map(n=>[String.fromCharCode(n.code),n.children.map(e=>e.embellishment)]),[['x',[5]],['N',[5]],['v',[6]],['z',[18]]]);
 const scripts=line.children.filter(n=>n.type===3);
 assert.deepEqual(scripts.map(n=>n.selector),[27,28,28,28]);
 assert.deepEqual(scripts.map(n=>n.children.flatMap(n=>n.children??[]).filter(n=>n.type===2).map(n=>n.code)),[[0x69],[0x2217],[0x2032],[0x2032,0x2032]]);
});

test('Legacy piles and unmapped-character metadata survive actual MathLive serialization',async()=>{
 for(const latex of [String.raw`\mtpile{1}{1}{\begin{gathered}a=1\\b=2\end{gathered}}`,String.raw`x+\mtmissing{f700}{108}{Euclid Math One}{EuclidMath1}{0}+y`]){
  const state=parse(latex);context.window.syncEquationMacros(state.mf);const value=state.value(),ole=makeOle(value);assert.deepEqual(replaceOleLatex(ole,oleLatex(ole)),ole);assert.ok((await renderNative(ole,{raster:false})).svg.includes('<svg'));
 }
});
test('A real matrix-cell AST edit updates its saved macro argument and preserves all hidden native settings',async()=>{
 const state=parse(tex`\mtmatrix{129}{129}{4}{\begin{bmatrix}a&b\\c&d\end{bmatrix}}`),before=state.value();editLiteral(state.root,'a','z');
 assert.equal(state.value(),before,'MathLive itself demonstrably keeps stale macroArgs');
 const result=context.window.syncEquationMacros(state.mf);assert.ok(result.changed>0);
 const value=state.value();assert.match(value,/\\mtmatrix\{129\}\{129\}\{4\}/);assert.match(value,/z\s*&\s*b/);assert.doesNotMatch(value,/htmlData|equationlab-/);
 const ole=makeOle(value);await renderNative(ole,{raster:false});let matrix;function walk(ns){for(const n of ns){if(n.type===5)matrix=n;if(n.children)walk(n.children);}}walk(inspectOle(ole).parsed.records);assert.equal(matrix.hjust,129);assert.equal(matrix.vjust,129);assert.match(oleLatex(ole),/z&b/);
 assert.equal(context.window.syncEquationMacros(state.mf).changed,0,'a second synchronization is idempotent');
});

test('Actual MathLive integral glyph normalization preserves Native decorations while lower limits remain editable',()=>{
 for(const command of ['int','iint','iiint','oint','oiint','oiiint','varointclockwise','ointctrclockwise'])for(const placement of ['limits','nolimits']){
  const ole=makeOle('\\'+command+'\\'+placement+'_{a}^{b}x'),reopened=oleLatex(ole),state=parse(reopened);
  context.window.syncEquationMacros(state.mf);
  assert.deepEqual(makeOle(state.value()),ole,`${command}/${placement}: canonical glyph commands must not create nested integral templates`);
  const preserved=all(state.root).find(atom=>atom.type==='macro'&&atom.command==='\\mtbigop');
  if(preserved)assert.equal(direct(preserved).find(atom=>atom.command==='\\mathop').subsupPlacement,placement==='limits'?'over-under':'adjacent','the editor paints the original native placement');
  editLiteral(state.root,'a','q');context.window.syncEquationMacros(state.mf);
  assert.deepEqual(makeOle(state.value()),makeOle(reopened.replace('{a}','{q}')),`${command}/${placement}: editing a bound retains the original decoration and placement`);
 }
});
test('Public compound integrals paste through MathLive with their native limit placement',()=>{
 for(const command of ['iint','iiint','oint','oiint','oiiint','varointclockwise','ointctrclockwise']){
  for(const [placement,selector,variation] of [['nolimits',21,0x30],['limits',22,0x70]]){
   const source=makeOle('\\'+command+(placement==='limits'?'\\limits':'')+'_a^b x');
   const editor=parse(oleLatex(source));context.window.syncEquationMacros(editor.mf);
   const copied=publicEquationLatex(editor.value());
   assert.equal(copied,'\\'+command+'\\'+placement+'_{a}^{b}{x}');
   assert.deepEqual(validateLatex(copied),[]);
   const pasted=parse(copied);context.window.syncEquationMacros(pasted.mf);
   assert.equal(all(pasted.root).find(atom=>atom.command==='\\'+command)?.subsupPlacement,placement==='limits'?'over-under':'adjacent');
   const rebuilt=makeOle(pasted.value());
   const operator=inspectOle(rebuilt).parsed.records.find(n=>n.type===1).children.find(n=>n.type===3);
   assert.deepEqual([operator.selector,operator.variation],[selector,variation],copied);
   assert.deepEqual(rebuilt,source);
  }
 }
});
test('Public compound integrals with one bound paste through MathLive as T21',()=>{
 const forms=[['iint','∫∫'],['iiint','∫∫∫'],['oint','∮'],['oiint','∯'],['oiiint','∰'],['varointclockwise','∲'],['ointctrclockwise','∳']];
 for(const [command,glyph] of forms){
  for(const [variation,script,lower,upper] of [[0x10,'_{a}','a','{}'],[0x20,'^{b}','{}','b']]){
   const source=makeOle('\\mtbigop{21}{'+variation+'}{'+glyph+'}{x}{'+lower+'}{'+upper+'}');
   const editor=parse(oleLatex(source));context.window.syncEquationMacros(editor.mf);
   const copied=publicEquationLatex(editor.value());
   assert.equal(copied,'\\mathop{\\'+command+'}\\nolimits'+script+'{x}');
   assert.deepEqual(validateLatex(copied),[]);
   const pasted=parse(copied);context.window.syncEquationMacros(pasted.mf);
   assert.equal(all(pasted.root).find(atom=>atom.command==='\\mathop')?.subsupPlacement,'adjacent');
   const rebuilt=makeOle(pasted.value());
   const operator=inspectOle(rebuilt).parsed.records.find(n=>n.type===1).children.find(n=>n.type===3);
   assert.deepEqual([operator.selector,operator.variation],[21,variation],copied);
   assert.deepEqual(rebuilt,source);
  }
 }
});
test('MathLive serializes native large-operator boundaries and min/max placement during edits',()=>{
 const source=makeOle(tex`\sum_i^n{}z_1+\sum_k{x}b_2+\min\nolimits_j u+\max_t v+\min(x,y)`),state=parse(oleLatex(source));
 editLiteral(state.root,'z','w');
 context.window.syncEquationMacros(state.mf);
 const edited=replaceOleLatex(source,state.value()+'+q'),root=inspectOle(edited).parsed.records.find(n=>n.type===1);
 const visible=root.children.filter(n=>n.type===2||n.type===3);
 const [empty,following,script,,populated,external,externalScript]=visible;
 assert.deepEqual([empty.selector,following.code,script.selector],[16,119,27]);
 assert.equal(empty.children.find(n=>n.type===1).children.length,0);
 assert.deepEqual([populated.selector,external.code,externalScript.selector],[16,98,27]);
 assert.equal(populated.children.find(n=>n.type===1).children.find(n=>n.type===2).code,120);
 assert.deepEqual(visible.filter(n=>n.type===3).map(n=>n.selector),[16,27,16,27,27,23]);
});
test('MathLive edits outside unbounded large operators preserve their constructor variation',()=>{
 for(const [command,selector,variation] of [['sum',16,0x40],['prod',17,0],['coprod',18,0],['bigcup',19,0],['bigcap',20,0]]){
  const source=makeOle(`\\${command} x+z`),state=parse(oleLatex(source));
  editLiteral(state.root,'z','w');context.window.syncEquationMacros(state.mf);
  const ole=replaceOleLatex(source,state.value()+'+q');
  const operator=inspectOle(ole).parsed.records.find(n=>n.type===1).children.find(n=>n.type===3);
  assert.deepEqual([operator.selector,operator.variation],[selector,variation],state.value());
 }
});
test('Nested native large operators and named limits stay stacked in the real MathLive AST',async()=>{
 for(const command of ['sum','lim','sup','inf','min','max','limsup','liminf','operatorname*{argmax}']){
  const operator=command==='sum'?tex`\sum\limits_{i}^{n}{x}`:`\\${command}_{i}`;
  const source=makeOle(`a_{${operator}}+z`),state=parse(oleLatex(source));
  const limitAtom=root=>all(root).find(n=>n.subscript&&n.command!==''&&n.explicitSubsupPlacement);
  const atom=limitAtom(state.root);
  assert.equal(atom?.subsupPlacement,'over-under',state.value());
  editLiteral(state.root,'z','w');context.window.syncEquationMacros(state.mf);
  const ole=replaceOleLatex(source,state.value()+'+q');
  const preview=await renderNative(ole,{raster:false});
  assert.match(preview.svg,command==='sum'?/data-mml-node="munderover"/:/data-mml-node="munder"/);
  const rebuilt=parse(oleLatex(ole));
  assert.equal(limitAtom(rebuilt.root)?.subsupPlacement,'over-under');
 }
});
test('A matrix cell keeps native sum limits stacked in the MathLive editor',()=>{
 const source=makeOle(tex`\begin{matrix}\sum_i^n{x}&z\end{matrix}`);
 const state=parse(oleLatex(source)),operator=root=>all(root).find(n=>n.command==='\\sum');
 assert.equal(operator(state.root)?.subsupPlacement,'over-under',state.value());
 editLiteral(state.root,'z','w');context.window.syncEquationMacros(state.mf);
 const rebuilt=replaceOleLatex(source,state.value()+'+q');
 assert.equal(operator(parse(oleLatex(rebuilt)).root)?.subsupPlacement,'over-under');
 const matrix=inspectOle(rebuilt).parsed.records.find(n=>n.type===1).children.find(n=>n.type===5);
 assert.equal(matrix.children.find(n=>n.type===1).children.find(n=>n.type===3).variation,0x70);
});
test('Nested same-name macros and the editable sfrac helper commit inside-out without leaking markers',async()=>{
 const state=parse(tex`\mtfrac{3}{\mtfrac{6}{a}{b}}{c}`);editLiteral(state.root,'a','z');context.window.syncEquationMacros(state.mf);
 const value=state.value();assert.match(value,/\\mtfrac\{3\}\{\\mtfrac\{6\}\{z\}\{b\}\}\{c\}/);assert.doesNotMatch(value,/htmlData|equationlab-/);await renderNative(makeOle(value),{raster:false});
});
test('Actual MathLive array insertion commits the new column and retains matrix flags',async()=>{
 const state=parse(tex`\mtmatrix{129}{129}{4}{\begin{bmatrix}a&b\\c&d\end{bmatrix}}`),array=all(state.root).find(n=>n.type==='array');
 array.addColumnAfter(0);context.window.syncEquationMacros(state.mf);const value=state.value();assert.doesNotMatch(value,/htmlData|equationlab-/);
 const ole=makeOle(value);let matrix;function walk(ns){for(const n of ns){if(n.type===5)matrix=n;if(n.children)walk(n.children);}}walk(inspectOle(ole).parsed.records);assert.equal(matrix.cols,3);assert.equal(matrix.rows,2);assert.equal(matrix.hjust,129);assert.equal(matrix.vjust,129);await renderNative(ole,{raster:false});
});
test('Edits to EMB bodies, double-arrow annotations and custom operator bounds preserve native identity',async()=>{
 for(const [text,from,to,record]of [[tex`\mtembU{x}`,'x','y',{type:6,embellishment:22}],[tex`\mtdoublearrow{13}{a}{b}`,'b','q',{type:3,selector:14,variation:13}],[tex`\mtbigop{21}{48}{\oplus}{x}{a}{b}`,'b','q',{type:3,selector:21,variation:48}]]){
  const state=parse(text);editLiteral(state.root,from,to);context.window.syncEquationMacros(state.mf);const value=state.value();assert.match(value,new RegExp(to));assert.doesNotMatch(value,/htmlData|equationlab-/);const ole=makeOle(value),records=[];function walk(ns){for(const n of ns){records.push(n);if(n.children)walk(n.children);}}walk(inspectOle(ole).parsed.records);assert.ok(records.some(n=>Object.entries(record).every(([key,v])=>n[key]===v)));await renderNative(ole,{raster:false});
 }
});
test('All expanded integral bodies and visible limits remain editable without changing native options or variation',async()=>{
 const catalog=JSON.parse(await readFile(new URL('../src/template-catalog.json',import.meta.url),'utf8'));
 for(const item of catalog.items.filter(i=>i.nativeDefinition&&i.variation>=256)){
  const state=parse(item.sample);editLiteral(state.root,'x','z');if(item.variation&16)editLiteral(state.root,'a','q');if(item.variation&32)editLiteral(state.root,'b','r');
  context.window.syncEquationMacros(state.mf);const value=state.value();assert.match(value,/\{1\}\{z\}/);assert.doesNotMatch(value,/htmlData|equationlab-/);
  const ole=makeOle(value),record=inspectOle(ole).parsed.records.flatMap(n=>n.children??[]).find(n=>n.type===3&&n.selector===15);assert.equal(record.variation,item.variation);assert.equal(record.templateOptions,1);await renderNative(ole,{raster:false});
 }
});
test('Instance value/setValue/insert wrappers normalize legacy empty arguments before the real parser sees them',()=>{
 class Field {
  constructor(){this.setValue('');}
  get value(){return this._mathfield.model.root.bodyToLatex({expandMacro:false});}
  set value(text){this.setValue(text);}
  setValue(text,options){this.lastOptions=options;this._mathfield={model:{root:mathlive.equationTestParse(text,definitions)}};return 'set-result';}
  insert(text,options){this.lastInsertOptions=options;this.setValue(this.value+text);return 'insert-result';}
 }
 const field=new Field();context.window.installEquationMacroEditing(field);context.window.installEquationMacroEditing(field);
 field.value=tex`\mtdoublearrow{9}{}{b}`;context.window.syncEquationMacros(field);assert.match(field.value,/\\mtdoublearrow\{9\}\{\{\}\}\{b\}/);assert.doesNotThrow(()=>makeOle(field.value));
 assert.equal(field.setValue(tex`\mtbigop{21}{32}{\oplus}{x}{}{b}`,{silenceNotifications:true}),'set-result');context.window.syncEquationMacros(field);assert.doesNotThrow(()=>makeOle(field.value));
 assert.equal(field.insert(tex`+\mtdoublearrow{5}{a}{}`,{selectionMode:'after'}),'insert-result');context.window.syncEquationMacros(field);assert.doesNotThrow(()=>makeOle(field.value));
 assert.equal(context.window.safeEquationMacroLatex(tex`\unmanaged{}{}+\eltab`),tex`\unmanaged{}{}+\eltab`);
 assert.equal(context.window.safeEquationMacroLatex(tex`\text{\mtdoublearrow{9}{}{b}}+\textrm{\mtembA{}}`),tex`\text{\mtdoublearrow{9}{}{b}}+\textrm{\mtembA{}}`);
});
test('Escaped braces, empty arguments and internal marker promotion remain safe to serialize',async()=>{
 const state=parse(tex`\mtdoublearrow{13}{\text{\{a\}}}{}`);editLiteral(state.root,'a','z');context.window.syncEquationMacros(state.mf);
 const value=state.value();assert.match(value,/\\mtdoublearrow\{13\}/);assert.match(value,/\\\{z\\\}/);assert.doesNotMatch(value,/htmlData|equationlab-/);await renderNative(makeOle(value),{raster:false});
 const marked=all(state.root).find(n=>n.command==='\\htmlData');assert.ok(marked);assert.doesNotMatch(marked._serialize({}),/htmlData|equationlab-/,'a promoted marker serializes only content');
});
test('Every enabled catalogue sample retains native template or EMB identity after real MathLive synchronization',async()=>{
 const catalog=JSON.parse(await readFile(new URL('../src/template-catalog.json',import.meta.url),'utf8'));
 for(const item of catalog.items.filter(i=>i.sourceStatus==='verified-local'&&(i.nativeDefinition||i.embellishment))){const state=parse(item.sample);context.window.syncEquationMacros(state.mf);const value=state.value();assert.doesNotMatch(value,/htmlData|equationlab-/,item.id);let ole;try{ole=makeOle(value);}catch(error){throw Error(`${item.id} ${value}: ${error.message}`);}const native=[];function walk(ns){for(const n of ns){native.push(n);if(n.children)walk(n.children);}}walk(inspectOle(ole).parsed.records);if(item.nativeDefinition)assert.ok(native.some(n=>n.type===3&&n.selector===item.selector&&n.variation===item.variation),item.originalToken);if(item.embellishment)assert.ok(native.some(n=>n.type===6&&n.embellishment===item.embellishment),item.originalToken);await renderNative(ole,{raster:false});}
});

test('production math macros accept paper notation without error atoms or changed native slots',async()=>{
 const app=await readFile(new URL('../desktop/app.js',import.meta.url),'utf8');
 const macros=vm.runInNewContext(app.slice(app.indexOf('const editorMacros='),app.indexOf('mf.macros='))+'editorMacros');
 const production=context.window.prepareEquationMacros({...macros,...context.window.equationCatalogMacros});
 for(const text of [
  tex`\mathcal A=\{1,\allowbreak\dots,\allowbreak n\}\subset\mathbb R`,
  tex`x_{\rm avg,k}+\bigoplus_{i\in I}f(a,b)`,
  tex`\begin{aligned}&a=b\\&c=f\!\left(d\right)\end{aligned}`,
  tex`\setlength{\arraycolsep}{3pt}\begin{bmatrix}x&y\\[2pt]u&v\end{bmatrix}`
 ]){
  const source=makeOle(text);
  for(const input of [text,oleLatex(source)]){
   const root=mathlive.equationTestParse(context.window.safeEquationMacroLatex(input),production);
   assert.deepEqual(all(root).filter(n=>n.type==='error').map(n=>n.command),[],input);
   context.window.syncEquationMacros({_mathfield:{model:{root}}});
   const value=root.bodyToLatex({expandMacro:false});
   assert.deepEqual(replaceOleLatex(source,value),source,value);
  }
 }
});

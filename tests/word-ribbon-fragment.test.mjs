import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import {operation} from '../src/server.mjs';
import {inspectDocx} from '../src/document.mjs';
import {equationLayout} from '../src/layout.mjs';
import {scanWordNumberingPart,parseDocxXml} from '../src/document-audit.mjs';
test('native ribbon inserts a single editable equation fragment without prototype prose',async()=>{
 for(const mode of ['inline','display','numbered-right','numbered-left']){
  const result=await operation('ribbon-create',{layout:{mode}}),bytes=Buffer.from(result.docx,'base64'),zip=await JSZip.loadAsync(bytes);
  const xml=await zip.file('word/document.xml').async('string');assert.doesNotMatch(xml,/compatibility prototype|Formula 1/);
  const objects=(await inspectDocx(bytes)).objects;assert.equal(objects.length,1);assert.match(xml,/ProgID="Equation.DSMT4"/);
  if(mode.startsWith('numbered')){
   assert.equal(objects[0].layout.numberingFamily,'mathtype');assert.match(xml,/SEQ MTEqn/);
   assert.doesNotMatch(xml,/SEQ (?:EquationLab|ELChapter|ELSection)\b/);
  }
  assert.match(result.ooxml,/Equation.DSMT4/);
 }
});
test('native chapter and standalone-number fragments preserve both live counters and the chosen format',async()=>{
 const layout={mode:'inline',chapter:3,section:2,equation:2,numberFormat:'(#C1.#S1.#E1)'};
 const chapter=await operation('ribbon-chapter',{layout}),number=await operation('ribbon-number',{layout});
 const chapterZip=await JSZip.loadAsync(Buffer.from(chapter.docx,'base64')),numberZip=await JSZip.loadAsync(Buffer.from(number.docx,'base64'));
 const context=await chapterZip.file('word/document.xml').async('string'),xml=await numberZip.file('word/document.xml').async('string');
 assert.match(context,/SEQ MTChap \\r 3 \\h/);assert.match(context,/SEQ MTSec \\r 2 \\h/);assert.match(context,/SEQ MTEqn \\r 0 \\h/);
 assert.match(xml,/SEQ MTChap \\c/);assert.match(xml,/SEQ MTSec \\c/);assert.match(xml,/SEQ MTEqn \\n \\h/);assert.match(xml,/w:name="ZEqnNum\d{6}"/);
 const scan=scanWordNumberingPart(parseDocxXml(xml),'word/document.xml');
 assert.deepEqual(scan.structural,[]);assert.equal(scan.bookmarks[0].numberFormat,layout.numberFormat);assert.equal(scan.bookmarks[0].cachedText,'(3.2.2)');
 assert.equal(scan.fields.filter(f=>f.instruction.role==='equation'&&!f.instruction.repeat).length,1);
 assert.doesNotMatch(context+xml,/SEQ (?:EquationLab|ELChapter|ELSection)\b/);
});
test('ribbon-chapter resets MTEqn so chapter 2 starts at 2.1 after 1.1 and 1.2',async()=>{
 const extractParagraphs=async docxBase64=>{
  const zip=await JSZip.loadAsync(Buffer.from(docxBase64,'base64'));
  const xml=await zip.file('word/document.xml').async('string');
  return xml.match(/<w:p\b[\s\S]*?<\/w:p>/g)?.join('')??'';
 };
 const run='<w:r><w:object><o:OLEObject ProgID="Equation.DSMT4"/></w:object></w:r>';
 const ch1=await extractParagraphs((await operation('ribbon-chapter',{layout:{chapter:1,section:1}})).docx);
 const eq1=equationLayout(run,{numberingFamily:'mathtype',mode:'numbered-right',numberFormat:'(#C1.#E1)',chapter:1,section:1,equation:1,bookmarkName:'ZEqnNum100001',bookmarkId:1}).xml;
 const eq2=equationLayout(run,{numberingFamily:'mathtype',mode:'numbered-right',numberFormat:'(#C1.#E1)',chapter:1,section:1,equation:2,bookmarkName:'ZEqnNum100002',bookmarkId:2}).xml;
 const ch2=await extractParagraphs((await operation('ribbon-chapter',{layout:{chapter:2,section:1}})).docx);
 const eq3=equationLayout(run,{numberingFamily:'mathtype',mode:'numbered-right',numberFormat:'(#C1.#E1)',chapter:2,section:1,equation:1,bookmarkName:'ZEqnNum100003',bookmarkId:3}).xml;
 const docXml=`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:o="urn:schemas-microsoft-com:office:office"><w:body>${ch1}${eq1}${eq2}${ch2}${eq3}</w:body></w:document>`;
 const scan=scanWordNumberingPart(parseDocxXml(docXml),'word/document.xml');
 assert.deepEqual(scan.structural,[]);
 const counters={chapter:0,section:0,equation:0};
 const evaluated=[];
 for(const field of scan.fields){
  const {role,reset,repeat,hidden}=field.instruction;
  if(!role||repeat)continue;
  if(reset!==null)counters[role]=reset;
  else counters[role]+=1;
  if(role==='equation'&&hidden&&reset===null)evaluated.push(`${counters.chapter}.${counters.equation}`);
 }
 assert.deepEqual(evaluated,['1.1','1.2','2.1']);
});

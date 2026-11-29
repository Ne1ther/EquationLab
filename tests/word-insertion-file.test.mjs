import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

test('Word insertion reads an owned unique basename rather than a reused source document',async()=>{
 const source=await readFile(new URL('../native-word-probe/automatic-loader/EquationLabDocumentContext.bas',import.meta.url),'utf8');
 const start=source.indexOf('Private Function ELInsertionFileName()'),end=source.indexOf('End Function',start),name=source.slice(start,end);
 assert.match(name,/MathTypeBridgeInsertionFileNameNext/);
 assert.match(name,/unit < 0[\s\S]*?Len\(name\) >= 80/);
 assert.match(name,/Len\(prefix\) \+ 32 \+ 5/);
 assert.match(name,/"0123456789abcdef"/);
 const validationStart=source.indexOf('Private Function ELValidatedInsertionTarget(');
 const validation=source.slice(validationStart,source.indexOf('End Function',validationStart));
 assert.match(validation,/If token <> mInsertionToken Or mInsertionToken <= 0 Then Exit Function/);
 const applyStart=source.indexOf('Private Sub ApplyInsertion(');
 const apply=source.slice(applyStart,source.indexOf('End Sub',applyStart));
 assert.match(apply,/Set Doc = ELValidatedInsertionTarget\(token\)\s+If Doc Is Nothing Then GoTo Failed[\s\S]*?insertionFileName = ELInsertionFileName\(\)/);
 assert.match(apply,/target\.InsertFile FileName:=directory & "\/\.EquationLab\/" & insertionFileName/);
 assert.doesNotMatch(apply,/ribbon-complete-insert\.docx/);
 assert.match(source,/insertionToken = EquationLabNativeCommand\("MathTypeBridgeTakeInsertionV2"\)/);
});

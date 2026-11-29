import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const source=await readFile(new URL('../native-word-probe/automatic-loader/EquationLabDocumentContext.bas',import.meta.url),'utf8');
const procedure=(name,end='End Sub')=>{const start=source.indexOf(name);assert.ok(start>=0);return source.slice(start,source.indexOf(end,start));};

test('Progressive insertion opens before full serialization with an exact retained Range',()=>{
 const begin=procedure('Public Sub ELBeginEquationInsertion('),partial=begin.slice(begin.indexOf('If (mInsertionCount > 20'),begin.indexOf('xml = mInsertionDocument.Content.WordOpenXML'));
 assert.match(partial,/MathTypeBridgeInsertionProgressiveSupport/);assert.match(partial,/mInsertionRange\.WordOpenXML/);assert.match(partial,/mInsertionAfter\.WordOpenXML/);assert.match(partial,/ELINS1/);assert.match(partial,/GoTo InsertionPrepared/);
 assert.doesNotMatch(partial,/Content\.WordOpenXML|\.Save\b|InsertFile/);
 const apply=procedure('Private Sub ApplyInsertion('),validate=procedure('Private Function ELValidatedInsertionTarget(', 'End Function');
 assert.match(validate,/KnownDocumentIdentity\(Doc\) <> mInsertionIdentity/);
 assert.match(validate,/ResolveBoundEquation\(Doc, mInsertionAfter, mInsertionAfterIndex \+ 1\)/);
 assert.match(validate,/originalAfter\.Range\.WordOpenXML <> mInsertionAfterXml Then Exit Function/);
 assert.match(validate,/mInsertionRange\.Start <> mInsertionRange\.End/);
 assert.match(apply,/Set Doc = ELValidatedInsertionTarget\(token\)\s+If Doc Is Nothing Then GoTo Failed[\s\S]*?mutationAttempted = True/);
});

test('Insertion enrichment shares the bounded chunk reader without blocking completion or changing Selection',()=>{
 const begin=procedure('Private Sub ELBeginInsertionDocumentChunks('),chunk=procedure('Private Sub ELContinueDocumentChunks()'),poll=procedure('Public Sub ELPollNavigation()');
 assert.match(begin,/Saved <> mInsertionSaved Or mInsertionDocument\.FullName <> mInsertionFullName/);
 assert.match(begin,/Content\.Text <> mInsertionText/);assert.match(begin,/equations.Count <> mInsertionCount/);assert.match(begin,/KnownDocumentIdentity\(mInsertionDocument\) <> mInsertionIdentity/);
 assert.match(chunk,/ELDocumentChunkRequestToken\(\) <> token/);assert.match(chunk,/ELIPART1/);assert.match(chunk,/MathTypeBridgeQueueInsertionDocumentChunk/);assert.match(chunk,/MathTypeBridgeFailInsertionDocumentCapture/);
 assert.doesNotMatch(begin+chunk,/\.Select\b|\.Activate\b|\.Save\b|\.Content\.WordOpenXML/);
 assert.ok(poll.indexOf('ApplyInsertion insertionToken')<poll.indexOf('ELBeginInsertionDocumentChunks insertionDocumentToken'));
 assert.match(procedure('Private Sub ClearInsertion()'),/If mChunkInsertion Then ELClearDocumentChunks/);
});

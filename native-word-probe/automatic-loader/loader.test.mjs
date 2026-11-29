import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {prepareLoader,LIBRARY_CANDIDATES} from './prepare-loader.mjs';

test('Startup loader binds both calls to one fixed system path without user or app-location literals',async()=>{
 for(const variant of ['product','office']){
  const {source,contract}=await prepareLoader({variant});assert.equal(contract.declarations.length,2);
  assert.deepEqual(contract.declarations.map(d=>d.library),[LIBRARY_CANDIDATES[variant],LIBRARY_CANDIDATES[variant]]);
  assert.deepEqual(contract.declarations.map(d=>d.symbol),['MathTypeBridgeRegisterMathTypeClasses','MathTypeBridgeMathTypeRegistrationState']);
  assert.doesNotMatch(source,/\/Users\/|\/Applications\/|~\//);assert.equal(contract.compiledTemplateAvailable,false);assert.equal(contract.validatedInWord,false);assert.equal(contract.installed,false);
 }
});

test('Startup source uses AutoExec registration, no per-document mutation or VBA project self-editing',async()=>{
 const {source}=await prepareLoader();assert.match(source,/Public Sub AutoExec\(\)/);
 assert.match(source,/mNativeResult = ELRegisterClasses\(\)/);assert.match(source,/mConnected = \(ELRegistrationState\(\) = 1\)/);
 assert.doesNotMatch(source,/Public Sub AutoOpen|Public Sub AutoExit|VBProject|VBComponents|NormalTemplate|ActiveDocument|AppleScriptTask|MacScript|Shell\s*\(/i);
 assert.ok(source.indexOf('If ELRegistrationState() = 1 Then')<source.indexOf('mNativeResult = ELRegisterClasses()'));
 assert.match(source,/mBindingError = Err.Number/);assert.match(source,/EquationLabShowConnectionStatus/);
 await assert.rejects(prepareLoader({variant:'user-home'}),/Unknown fixed-path/);
});

test('Only exact selections reuse saved snapshots durably; ordinary fallback keeps the short window',async()=>{
 const source=await readFile(new URL('./EquationLabDocumentContext.bas',import.meta.url),'utf8');
 const reuse=source.slice(source.indexOf('If Not prepareActivation And Not forceSnapshot And mSnapshotReady'),source.indexOf('Set mEquations = New Collection'));
 assert.match(reuse,/mSnapshotIdentity/);assert.match(reuse,/mSnapshotGeneration/);assert.match(reuse,/mSnapshotEnd/);assert.match(reuse,/mSnapshotShapes/);
 assert.match(reuse,/isSaved = mSnapshotSaved/);assert.match(reuse,/\(\(selectionBound And isSaved\) Or elapsed < 0\.5\)/);
 assert.match(reuse,/If selectionBound Then\s+selectionText = "ELSEL4" & vbLf & CStr\(mSnapshotIdentity\) & vbLf & CStr\(mSnapshotToken\) & vbLf & CStr\(selected\)\s+Else\s+selectionText = CStr\(selected\)\s+End If/);
 assert.doesNotMatch(reuse,/CaptureTiming/);
 const full=source.slice(source.indexOf("ELCaptureTimingMarker \"MathTypeBridgeCaptureTimingStart\""),source.indexOf('If result = 0 Then RememberSnapshot'));
 assert.ok(full.indexOf('MathTypeBridgeCaptureTimingStart')<full.indexOf('mDocument.Content.WordOpenXML'));
 assert.ok(full.indexOf('MathTypeBridgeCaptureTimingXMLReady')<full.indexOf('ELSubmitDocumentCapture(contextHeader)'));
 assert.match(full,/MathTypeBridgeCaptureTimingXMLReady[\s\S]*?ELSubmitDocumentCapture\(contextHeader & xml\)/);
 assert.match(source,/If Not Doc\.Saved Then Exit Function/);
 assert.match(full,/SavedDocumentCaptureHeader[\s\S]*?ELSubmitDocumentCapture\(contextHeader\)[\s\S]*?If result = 0 Then[\s\S]*?GoTo SnapshotCaptured[\s\S]*?xml = mDocument\.Content\.WordOpenXML/,'saved-file capture falls back to live XML only when unavailable');
});

test('all modern VBA capture producers pass owned bytes synchronously and use no disk fallback',async()=>{
 const [context,ribbon,loader,native,cleanup]=await Promise.all(['./EquationLabDocumentContext.bas','./EquationLabRibbon.bas','./EquationLabDynamicStartupLoader.bas','../src/ribbon_commands.mm','../include/word_temporary_files.hpp'].map(name=>readFile(new URL(name,import.meta.url),'utf8')));
 assert.doesNotMatch(context,/document-context\.txt|ribbon-insertion-context\.txt|ELWriteDocumentCapture|"MathTypeBridgeCaptureDocument"/);
 assert.match(context,/ELSubmitDocumentCapture\(xml, kind\)/);
 assert.match(context,/ELSubmitDocumentCapture\("ELINS1"[\s\S]*?\bxml, kind\)/);
 assert.match(context,/ELSubmitDocumentCapture\("ELCTX2"[\s\S]*?\bxml, kind\)/);
 assert.match(context,/If mChunkInsertion Then header = "ELIPART1"[\s\S]*?ELSubmitDocumentCapture\(header & xml\)/);
 assert.match(ribbon,/Case "": action = 0[\s\S]*?Case "Inline": action = 1[\s\S]*?Case "Display": action = 2[\s\S]*?Case "Right": action = 3[\s\S]*?Case "Left": action = 4/);
 assert.match(ribbon,/EncodeTextUtf8 value, bytes\s+Else[\s\S]*?bytes = ChrW\$\(&HFEFF\) & value\s+End If\s+ELSubmitDocumentCapture = EquationLabSubmitWordCapture\(bytes, action\)/);
 assert.match(loader,/mSubmitCapture = FindSymbol\(mNativeHandle, "MathTypeBridgeSubmitWordCaptureV2"\)[\s\S]*?FindSymbol\(mFfiHandle, "ffi_type_pointer"\)[\s\S]*?Err\.Raise vbObjectError \+ 7364[\s\S]*?InvokeInt32\(mSubmitCapture, action, VarPtr\(bytes\(first\)\), UBound\(bytes\) - first \+ 1\)/);
 assert.match(loader,/argumentTypes\(0\) = mReturnType[\s\S]*?argumentTypes\(1\) = mPointerType: arguments\(1\) = VarPtr\(bytes\)[\s\S]*?argumentTypes\(2\) = mReturnType: arguments\(2\) = VarPtr\(byteCount\)/);
 assert.match(native,/MathTypeBridgeSubmitWordCaptureV2\(std::int32_t action,const void\* bytes,std::int32_t length\)[\s\S]*?if\(!payload\)return -2;[\s\S]*?case 0:return captureDocument\(payload,inputStarted\);[\s\S]*?case 4:return prepareInsertion\(@"numbered-left",payload\);/);
 const legacy=native.slice(native.indexOf('NSData* legacyCaptureFile'),native.indexOf('NSData* copyCapturePayload'));
 assert.match(legacy,/openat\(parent,name,O_RDONLY\|O_NOFOLLOW/);
 assert.doesNotMatch(legacy,/unlink|remove|rename|O_WRONLY|O_TRUNC/i);
 assert.doesNotMatch(cleanup,/document-context\.txt|ribbon-insertion-context\.txt/);
});

test('VBA verifies the retained live Word insertion target after reconciliation and before taking a fragment',async()=>{
 const context=await readFile(new URL('./EquationLabDocumentContext.bas',import.meta.url),'utf8');
 const procedure=(start,end)=>context.slice(context.indexOf(start),context.indexOf(end,context.indexOf(start)));
 const validate=procedure('Private Function ELValidatedInsertionTarget','End Function');
 assert.match(validate,/token <> mInsertionToken[\s\S]*?Set Doc = mInsertionDocument[\s\S]*?For Each candidate In Application\.Documents[\s\S]*?If candidate Is Doc Then isOpen = True/);
 assert.match(validate,/Not isOpen Or Doc\.ReadOnly Or Doc\.ProtectionType <> wdNoProtection[\s\S]*?KnownDocumentIdentity\(Doc\) <> mInsertionIdentity[\s\S]*?mInsertionRange\.Document Is Doc/);
 assert.match(validate,/mInsertionRange\.StoryType <> wdMainTextStory Or mInsertionRange\.Start <> mInsertionRange\.End Or mInsertionRange\.Text <> ""/);
 assert.match(validate,/ResolveBoundEquation\(Doc, mInsertionAfter, mInsertionAfterIndex \+ 1\)[\s\S]*?originalAfter\.Range\.WordOpenXML <> mInsertionAfterXml/);
 const verify=procedure('Private Sub ELVerifyPendingInsertionTarget','End Sub');
 assert.match(verify,/MathTypeBridgeTakeInsertionTargetCheck[\s\S]*?If claim <= 0 Then Exit Sub[\s\S]*?MathTypeBridgeInsertionTargetCheckToken[\s\S]*?ELValidatedInsertionTarget\(token\)[\s\S]*?If Doc Is Nothing Then claim = -claim[\s\S]*?MathTypeBridgeFinishInsertionTargetCheck", claim/);
 const poll=procedure('Public Sub ELPollNavigation','End Sub');
 assert.match(poll,/ELReconcileKnownDocuments[\s\S]*?ELVerifyPendingInsertionTarget[\s\S]*?MathTypeBridgeTakeInsertionV2/);
 const apply=procedure('Private Sub ApplyInsertion','End Sub');
 assert.match(apply,/ELValidatedInsertionTarget\(token\)[\s\S]*?If Doc Is Nothing Then GoTo Failed[\s\S]*?target\.InsertFile/);
});

test('Word VBA failure boundaries expose fixed stages and error numbers without host descriptions',async()=>{
 const names=['EquationLabDocumentContext.bas','EquationLabRibbon.bas','EquationLabDynamicStartupLoader.bas','EquationLabWordEvents.cls'];
 const [context,ribbon,loader,events]=await Promise.all(names.map(name=>readFile(new URL(name,import.meta.url),'utf8')));
 for(const source of [context,ribbon,loader,events])assert.doesNotMatch(source,/\bErr\s*\.\s*(Description|Source)\b/i);
 assert.match(context,/Debug\.Print "Equation Lab insertion failed at "; stage; ": "; failureNumber/);
 assert.match(context,/Debug\.Print "Equation Lab document request failed at "; stage; ": "; failureNumber/);
 assert.match(context,/Debug\.Print "Equation Lab background save unavailable at "; stage; ": "; failureNumber/);
 assert.match(context,/If insertionCall And failureNumber = EquationLabRibbon\.ELBookmarkConflictError Then\s+ELFinishWordDocumentRequest "MathTypeBridgeFinishWordDocumentRequestBookmarkConflict"/);
 assert.match(ribbon,/Public Const ELBookmarkConflictError As Long = vbObjectError \+ 7382/);
 assert.equal((ribbon.match(/Err\.Raise ELBookmarkConflictError/g)||[]).length,2);
 assert.match(ribbon,/MsgBox ELRibbonErrorMessage\(action, failureNumber\)/);
 assert.match(ribbon,/ELWriteUtf8 WorkDirectory\(\) & "numbering-context-error\.txt", phase & ":" & CStr\(failureNumber\)/);
 assert.match(loader,/Err\.Raise number, "Equation Lab", "Could not call the Word native component \(" & CStr\(number\)/);
 assert.match(events,/MsgBox EquationLabRibbon\.ELWordErrorMessage\( _\s+"Equation Lab could not open the selected equation\.", _/);
 const decode=units=>String.fromCharCode(...units.split(' ').map(unit=>Number.parseInt(unit,16)));
 for(const source of [context,ribbon,events]){
  const messages=[...source.matchAll(/ELWordErrorMessage\( _\s+"([^"]+)", _\s+"([0-9A-F ]+)", (?:failureNumber|number|Err\.Number)\)/g)];
  assert.ok(messages.length);
  for(const [,english,units] of messages){
   assert.match(english,/[A-Za-z]/);
   assert.match(units,/^[0-9A-F]{4}(?: [0-9A-F]{4})+$/);
   assert.match(decode(units),/\p{Script=Han}/u);
  }
 }
 assert.match(ribbon,/code = CStr\(number\)[\s\S]*?english & vbCrLf & "Error code " & code[\s\S]*?chinese & vbCrLf/);
});

test('Word insertion, existing number validation and undo recovery have distinct error messages',async()=>{
 const [context,ribbon]=await Promise.all(['EquationLabDocumentContext.bas','EquationLabRibbon.bas'].map(name=>readFile(new URL(name,import.meta.url),'utf8')));
 const popup=(code,message)=>assert.match(ribbon,new RegExp(`Case ${code}\\s+ELRibbonErrorMessage = ELWordErrorMessage\\( _\\s+"${message}`));
 popup('ELInsertionCaptureLimitError','This document exceeds the 128 MiB Word capture limit');
 popup('ELInsertionEditorError','Equation Lab could not open the insertion editor');
 popup('vbObjectError \\+ 7361','The equation number format is invalid');
 popup('vbObjectError \\+ 7362','Equation Lab could not read the format of the existing equation number');
 popup('ELNumberingRecoveryError','Check the document before saving');
 popup('ELUndoRecordBusyError','Finish the current Word edit');
 for(const [constant,number] of Object.entries({ELInsertionCaptureLimitError:7383,ELInsertionEditorError:7384,ELNumberingRecoveryError:7385,ELUndoRecordBusyError:7386})){
  assert.match(ribbon,new RegExp(`Const ${constant} As Long = vbObjectError \\+ ${number}`));
  assert.equal((`${ribbon}\n${context}`.match(new RegExp(`vbObjectError \\+ ${number}\\b`,'g'))||[]).length,1);
 }
 assert.equal((context.match(/Err\.Raise EquationLabRibbon\.ELInsertionCaptureLimitError/g)||[]).length,2);
 assert.equal((context.match(/Err\.Raise EquationLabRibbon\.ELInsertionEditorError/g)||[]).length,2);
 assert.doesNotMatch(context,/Err\.Raise vbObjectError \+ (7361|7362)\b/);
 assert.match(ribbon,/Err\.Raise vbObjectError \+ 7361, "Equation Lab", "Invalid number format/);
 assert.match(ribbon,/Err\.Raise vbObjectError \+ 7362, "Equation Lab", "The existing number contains an unsupported field/);
 assert.match(ribbon,/If record\.CustomRecordLevel <> 0 Then Err\.Raise ELUndoRecordBusyError/);
 assert.doesNotMatch(ribbon,/Case vbObjectError \+ (7380|7381)\b/);
});

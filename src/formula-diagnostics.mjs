const issueCodes=new Set(['native-parse','native-preview','native-unsupported','native-record','native-extension','native-layout','native-edit-check','native-typography','native-response-limit','document-typography-preflight','document-typography-apply','document-typography-preset','document-audit']);
const requestIssueCodes=new Map([
 ['validate','native-edit-check'],['editPreview','native-edit-check'],['preview','native-edit-check'],['exportGraphic','native-edit-check'],['exportGraphicPreview','native-edit-check'],
 ['documentTypographyPreflight','document-typography-preflight'],['documentTypographyApply','document-typography-apply'],['documentTypographyPreset','document-typography-preset'],
 ['documentAudit','document-audit'],['documentReferenceTargets','document-audit'],
]);

// RPC diagnostics carry only bounded record numbers, never the exception's text.
export function formulaIssue(error,fallbackCode){
 const code=issueCodes.has(error?.code)?error.code:fallbackCode;
 if(!issueCodes.has(code))return null;
 const issue={code};
 for(const [key,max] of [['recordType',255],['templateSelector',255],['templateVariation',32767]]){
  const value=error?.[key];
  if(Number.isInteger(value)&&value>=0&&value<=max)issue[key]=value;
 }
 return issue;
}

export function formulaMessages(issue,{readOnly=false,copyable=false}={}){
 const {code,recordType,templateSelector,templateVariation}=issue;
 let zh,en;
 if(code==='native-parse'){
  zh='无法读取这条公式的原生 MathType 数据。';en='The native MathType data for this equation could not be read.';
 }else if(code==='native-preview'){
  zh='无法生成公式预览。';en='The equation preview could not be generated.';
 }else if(code==='native-edit-check'){
  zh='无法按当前内容和设置处理公式。请检查公式或重新打开源文档。';en='The equation could not be processed with the current content and settings. Check the equation or reopen its document.';
 }else if(code==='native-typography'){
  zh='无法安全应用所选样式，已保留原始公式数据。';en='The selected typography could not be applied safely. The original equation data was preserved.';
 }else if(code==='native-response-limit'){
  zh='公式引擎返回的数据过大。';en='The equation engine response is too large.';
 }else if(code==='document-typography-preflight'){
  zh='无法完成样式预检。请检查文档与所选样式后重试。';en='Could not complete the typography check. Check the document and the selected typography, then try again.';
 }else if(code==='document-typography-apply'){
  zh='无法保存应用样式后的副本。请重新预检并选择可用的保存位置。';en='Could not save the styled copy. Run the check again and choose an available save location.';
 }else if(code==='document-typography-preset'){
  zh='无法读取文档样式预设。请检查文档后重试。';en='Could not read the document typography preset. Check the document and try again.';
 }else if(code==='document-audit'){
  zh='无法完成文档检查。请重新打开文档后重试。';en='Could not finish checking the document. Reopen it and try again.';
 }else if(code==='native-extension'&&recordType!==undefined){
  zh=`含有未知的 MathType 扩展记录（${recordType}）。`;en=`This equation contains an unknown MathType extension record (${recordType}).`;
 }else if(templateSelector!==undefined){
  const template=templateVariation===undefined?templateSelector:`${templateSelector}/${templateVariation}`;
  zh=`暂不支持 MathType 模板 ${template}。`;en=`MathType template ${template} is currently unsupported.`;
 }else if(code==='native-layout'){
  const zhRecord=recordType===undefined?'':`（记录 ${recordType}）`,enRecord=recordType===undefined?'':` (record ${recordType})`;
  zh=`这条公式含有暂不能完整保留的 MathType 排版设置${zhRecord}。`;
  en=`This equation contains MathType layout settings${enRecord} that cannot yet be preserved in an edit.`;
 }else if(recordType!==undefined){
  zh=`暂不支持此 MathType 记录的结构（${recordType}）。`;en=`This MathType record structure (${recordType}) is currently unsupported.`;
 }else{
  zh='这条公式含有暂不支持的 MathType 结构。';en='This equation contains a MathType structure that is currently unsupported.';
 }
 if(readOnly){
  zh+='已设为只读，保留原始公式数据。'+(copyable?'可复制已识别部分的 LaTeX。':'暂无可复制的 LaTeX。');
  en+=' Editing is disabled to preserve its original data.'+(copyable?' You can copy LaTeX for the recognized content.':' LaTeX is unavailable.');
 }
 return {zh,en};
}

export function assertEditableFormula(object){
 if(!object?.previewIssue&&!object?.parseError&&!object?.previewError)return;
 const issue=object.previewIssue??{code:object.parseError?'native-parse':'native-unsupported'};
 const state={readOnly:true,copyable:!!object.previewLatex};
 throw Object.assign(Error(formulaMessages(issue,state).zh),issue,state);
}

export function formulaRPCError(error,action){
 const issue=formulaIssue(error,requestIssueCodes.get(action));
 if(!issue)return {error:error.message};
 const messages=formulaMessages(issue,{readOnly:error.readOnly===true,copyable:error.copyable===true});
 return {error:messages.zh,formulaIssue:issue,formulaMessages:messages,...error.previewFailure===true?{previewFailure:true}:{}};
}

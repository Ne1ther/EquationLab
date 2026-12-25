// Partial editor fixtures use the same bridge and source synchronizer as
// the running editor.
export function editorDependencies(source){
 const section=(from,to)=>{
  const start=source.indexOf(from),end=source.indexOf(to,start);
  if(start<0||end<0)throw Error('Missing editor dependency '+from);
  return source.slice(start,end);
 };
 return [
  section('function rejectPendingNativeRequests(', 'function native(action,'),
  section('function syncLatexSource(', 'function changed('),
 ].join('\n');
}

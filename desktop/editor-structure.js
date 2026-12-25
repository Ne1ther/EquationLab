// The adapter reads the pinned MathLive 0.111.1 tree. Character styles live
// on the leaves, independent of the equation's Native font preferences.
(function (host) {
 'use strict';
 const operators = new Map([['\\sum',['求和','Sum']],['\\prod',['乘积','Product']],['\\coprod',['余积','Coproduct']],['\\bigcup',['大并集','Union']],['\\bigcap',['大交集','Intersection']],['\\int',['积分','Integral']],['\\iint',['二重积分','Double integral']],['\\iiint',['三重积分','Triple integral']],['\\oint',['围道积分','Contour integral']],['\\oiint',['曲面积分','Surface integral']],['\\oiiint',['体积分','Volume integral']],['\\varointclockwise',['顺时针围道积分','Clockwise contour integral']],['\\ointctrclockwise',['逆时针围道积分','Counterclockwise contour integral']]]);
 const composing = new WeakSet();
 const compositionVersions = new WeakMap();
 const isComposing = mathfield=>!!host.editorIsComposing?.()||composing.has(mathfield);
 const structures = {surd:['根号','Root'],genfrac:['分式','Fraction'],array:['矩阵','Matrix'],leftright:['括号','Fence']};
 const placements = {'above-below':'\\limits',adjacent:'\\nolimits'};
 const selectionStyles={
  mathrm:['正体','Regular'],mathbf:['粗体','Bold'],mathit:['斜体','Italic'],
  boldsymbol:['粗斜体','Bold italic'],default:['恢复','Reset']
 };
 const noSelection={hasSelection:false,canStyleFont:false,canStyleColor:false,canWrapSelection:false,
  selectionStyle:'default',selectionSlot:null,
  selectionFontFamily:null,selectionFontBits:null,selectionColor:null};
 const fontStyles=['mathrm','mathbf','mathit','boldsymbol'];
 const styleContainers=new Set(['genfrac','surd','subsup','leftright','accent','overline','underline','array','extensible-symbol','overunder','box','enclose']);
 const colorPattern=/^#[0-9a-f]{6}$/i;
 const characterTypes=new Set(['mord','mpunct','mbin','mrel','mopen','mclose','text']);
 function styleCharacter(atom){
  if(!characterTypes.has(atom.type)||!atom.value||atom.body)return false;
  // MathLive treats accents (including \vec) as one selectable item, but
  // the letters underneath still participate in formatting and bold repair.
  for(let p=atom;p;p=p.parent)if(p.captureSelection&&p.type!=='accent')return false;
  // Keep literal text spaces and escaped TeX syntax in text mode.
  return atom.mode==='math'||atom.mode==='text'&&/^[\p{L}\p{N},.:;!?+-]$/u.test(atom.value);
 }
 function characterStyle(atom){
  const {variant,variantStyle,fontSeries,fontShape}=atom.style;
  if(variant==='sans-serif')return 'mathsf';
  if(variant==='monospace')return 'mathtt';
  if(fontSeries==='b')return fontShape==='it'?'boldsymbol':'mathbf';
  if(variantStyle==='bolditalic')return 'boldsymbol';
  if(variantStyle==='bold')return variant==='normal'?'mathbf':'boldsymbol';
  if(variantStyle==='italic'||fontShape==='it')return 'mathit';
  if(variantStyle==='up'||atom.mode==='text')return 'mathrm';
  return 'default';
 }
 // MathLive invalidates the flattened atom array and advances the root's
 // changeCounter on edits, but neither changes when moving the caret.
 const summaries=new WeakMap(),selections=new WeakMap();
 let selectionRevision=0;
 function modelSummary(model){
  const atoms=model.atoms,previous=summaries.get(model);
  if(previous?.atoms===atoms&&previous.version===model.root?.changeCounter)return previous;
  const summary={atoms,version:model.root?.changeCounter,hasRoot:false,macros:false,bold:[],coloredSubsup:[]};
  for(const atom of atoms){
   if(atom.type==='surd')summary.hasRoot=true;
   if(atom.type==='macro'||atom.command==='\\htmlData')summary.macros=true;
   if(atom.type==='subsup'&&(atom.style.color||atom.style.verbatimColor))summary.coloredSubsup.push(atom);
   if(atom.mode==='math'){
    const {variantStyle,fontSeries}=atom.style;
    if(variantStyle==='bold'||variantStyle==='bolditalic'||fontSeries==='b')summary.bold.push(atom);
   }
  }
  summaries.set(model,summary);
  return summary;
 }
 // MathLive itself calls getAtoms() for drag painting and the keyboard
 // sink. Its 0.111.1 offsetOf is exactly atoms.indexOf(atom). Index only
 // large ranges on this editor instance, leaving other versions untouched.
 function indexLongSelections(model){
  if(host.MathfieldElement?.version!=='0.111.1'||typeof model?.offsetOf!=='function'||
     !Object.isExtensible(model)||Object.hasOwn(model,'offsetOf'))return;
  const original=model.offsetOf;
  model.offsetOf=function(atom){
   if(Math.abs(this.position-this.anchor)<128)return original.call(this,atom);
   const summary=modelSummary(this);
   if(!summary.offsets){
    const offsets=new Map();
    for(const [i,item] of summary.atoms.entries())if(!offsets.has(item))offsets.set(item,i);
    summary.offsets=offsets;
   }
   return summary.offsets.get(atom)??-1;
  };
 }
 host.resetEquationSelection=function(mathfield){
  selections.delete(mathfield);
  mathfield.selection=mathfield.lastOffset??0;
  mathfield._mathfield?.flushInlineShortcutBuffer?.();
  mathfield.resetUndo?.();
  mathfield._mathfield?.undoManager?.snapshot('set-value');
 };
 // Equivalent to getAtoms(includeChildren) without its per-atom indexOf.
 // Children precede their container contiguously. Include a container only
 // when all its non-sentinel children are also inside this range.
 function atomsInRanges(atoms,ranges){
  const result=[];
  for(const [anchor,focus] of ranges){
   const first=Math.min(anchor,focus)+1,last=Math.max(anchor,focus);
   let start=first;
   while(start>0&&atoms[start-1]?.type==='first')start--;
   for(let i=first;i<=last;i++){
    const atom=atoms[i];
    if(!atom||atom.type==='first'||atom.hasChildren&&i-atom.children.length<start)continue;
    result.push(atom);
   }
  }
  return result;
 }
 function contiguousGroup(atoms){
  const selected=new Set(atoms),group=atoms.filter(a=>!selected.has(a.parent));
  if(group.length===1&&group[0].type==='subsup'){
   const inner=atoms.filter(a=>a.parent===group[0]&&a.type!=='first');
   const branch=inner[0]?.parentBranch;
   if(inner.length&&branch&&inner.every(a=>a.parentBranch===branch)){
    const siblings=inner[0].siblings,start=siblings?.indexOf(inner[0])??-1;
    return start>=0&&inner.every((a,i)=>siblings[start+i]===a)?inner:[];
   }
   return [];
  }
  if(group[0]?.type==='subsup')return [];
  const siblings=group[0]?.siblings;
  if(!siblings)return [];
  const start=siblings.indexOf(group[0]);
  return start>=0&&group.every((a,i)=>siblings[start+i]===a)?group:[];
 }
 function selectionInfo(mathfield){
  const model=mathfield?._mathfield?.model;
  if(!model)return {atoms:[],chars:[],group:[],state:noSelection};
  const summary=modelSummary(model),active=mathfield.ownerDocument?.activeElement;
  const ignored=active!==mathfield&&!!active?.matches?.('textarea,input,[contenteditable="true"]');
  const {ranges,direction}=mathfield.selection;
  const previous=selections.get(mathfield),key=JSON.stringify([ranges,direction,ignored]);
  if(previous?.summary===summary&&previous.key===key)return previous;
  const atoms=ignored||model.selectionIsCollapsed||model.selectionIsPlaceholder?[]:atomsInRanges(summary.atoms,ranges);
  const chars=atoms.filter(styleCharacter),group=atoms.length&&ranges.length===1?contiguousGroup(atoms):[];
  // A color write dirties the tree while preserving the target leaves.
  // Let a pending second color survive the first write's bridge reply.
  const sameTarget=previous?.key===key&&previous.atoms.length===atoms.length&&atoms.every((atom,i)=>previous.atoms[i]===atom);
  const state={...selectionState(atoms,chars,group),selectionRevision:sameTarget?previous.state.selectionRevision:++selectionRevision};
  const info={summary,key,atoms,chars,group,state};
  selections.set(mathfield,info);
  return info;
 }
 function fontOf(atom){
  for(let p=atom.parent;p;p=p.parent){
   const binding=host.equationFontMacro?.(p);
   if(binding)return binding;
  }
  return null;
 }
 function commonFont(chars){
  const first=fontOf(chars[0]);
  for(const char of chars){
   const next=fontOf(char);
   if(first?.slot!==next?.slot||first?.family!==next?.family||first?.bits!==next?.bits)return 'mixed';
  }
  return first;
 }
 host.equationSelectionState=mathfield=>selectionInfo(mathfield).state;
 function selectionState(atoms,chars,group){
  if(!atoms.length)return noSelection;
  const binding=chars.length?commonFont(chars):null;
  const leaves=chars.length?chars:atoms.filter(a=>a.type!=='subsup');
  const color=leaves[0]?.style.color?.toLowerCase();
  const first=chars.length?characterStyle(chars[0]):'default';
  const mixed=binding==='mixed'||chars.some(a=>characterStyle(a)!==first);
  return {hasSelection:true,canStyleFont:chars.length>0,canStyleColor:leaves.length>0,canWrapSelection:group.length>0,
   selectionStyle:mixed?'mixed':fontStyles[binding?.bits]??first,
   selectionSlot:binding?.slot??null,selectionFontFamily:binding?.family??null,selectionFontBits:binding?.bits??null,
   selectionColor:colorPattern.test(color)&&leaves.length>0&&leaves.every(a=>a.style.color?.toLowerCase()===color)?color:null};
 }
 function clearCharacterStyle(atom){
  const next={...atom.style};
  for(const key of ['variant','variantStyle','fontFamily','fontSeries','fontShape'])delete next[key];
  atom.style=next;
 }
 // MathLive can serialize plain ASCII \mathbf runs directly. For bold
 // punctuation, Greek and bold italic it would emit \bm or drop italics.
 // Use MathLive's roman font metrics and a verbatim command on those leaves.
 function preserveBold(atom,style){
  Object.assign(atom.style,{fontFamily:'roman',fontSeries:'b',fontShape:style==='boldsymbol'?'it':'n'});
  atom.verbatimLatex='\\'+style+'{'+(atom.command||atom.value)+'}';
 }
 const simpleBold=atom=>/^[a-zA-Z0-9]$/.test(atom.value);
 function paintAtomColor(atom,value){
  atom.isDirty=true;
  const style={...atom.style};
  if(value)style.color=style.verbatimColor=value.toLowerCase();
  else{delete style.color;delete style.verbatimColor;}
  atom.style=style;
 }
 function stripSubsupColor(atom){
  const inherited=atom.style.verbatimColor||atom.style.color;
  if(!inherited)return;
  for(const child of atom.children){
   if(child.type==='first'||child.type==='subsup')continue;
   if(!child.style.color&&!child.style.verbatimColor)paintAtomColor(child,inherited);
  }
  paintAtomColor(atom,null);
 }
 host.syncEquationEditorModel=function(mathfield){
  const model=mathfield._mathfield?.model;
  if(!model)return;
  // MathLive caches the first input into an empty root verbatim, even
  // when applyStyle supplied a typing face. Serialize the styled atom.
  const only=model.root?.body?.length===2?model.root.body[1]:null;
  if(only?.style?.variantStyle&&model.root.verbatimLatex===only.value)model.root.isDirty=true;
  const summary=modelSummary(model);
  if(summary.bold.length||summary.coloredSubsup.length)host.syncEquationSelectionStyles(mathfield);
  if(summary.macros)host.syncEquationMacros(mathfield);
 };
 // Reapply the same encoding after parsing LaTeX, pasting, or undoing.
 host.syncEquationSelectionStyles=function(mathfield){
  const model=mathfield._mathfield?.model;
  if(!model)return;
  const summary=modelSummary(model);
  // A color on a detached subsup container serializes as e\textcolor{#...}{^{...}},
  // which separates the script from its base. Keep colors on the script children.
  for(const atom of summary.coloredSubsup)stripSubsupColor(atom);
  for(const atom of summary.bold){
   const {variantStyle,fontSeries}=atom.style;
   if(atom.mode!=='math'||(variantStyle!=='bold'&&variantStyle!=='bolditalic'&&fontSeries!=='b'))continue;
   // In 0.111.1 overline/underline may be plain atoms with only a command.
   if(styleContainers.has(atom.type)||atom.command==='\\overline'||atom.command==='\\underline'){
    // Its children already carry the style. Prevent the container from
    // adding an extra \bm wrapper when editing elsewhere in the formula.
    atom.isDirty=true;
    clearCharacterStyle(atom);
    continue;
   }
   if(!variantStyle&&atom.verbatimLatex)continue;
   if(!styleCharacter(atom))continue;
   const style=characterStyle(atom);
   if(style==='mathbf'&&simpleBold(atom)&&variantStyle==='bold')continue;
   clearCharacterStyle(atom);
   preserveBold(atom,style);
  }
 };
 host.equationSelectionLatex=function(mathfield){
  if(!selectionInfo(mathfield).state.hasSelection)return '';
  host.syncEquationEditorModel(mathfield);
  return mathfield.getValue(mathfield.selection,'latex');
 };
 // The vendor copy path uses latex-expanded, which ignores our verbatim
 // bold commands. Keep plain text and the LaTeX clipboard flavor in sync.
 host.copyEquationSelection=function(mathfield,event){
  if(!event.clipboardData||event.defaultPrevented||isComposing(mathfield))return false;
  const {chars}=selectionInfo(mathfield);
  if(!chars.some(atom=>['mathbf','boldsymbol'].includes(characterStyle(atom))))return false;
  const internal=host.equationSelectionLatex(mathfield);
  if(!internal)return false;
  const latex=host.publicEquationLatex?.(internal)??internal;
  // Preserve MathLive's structured clipboard data for a canvas-to-canvas
  // paste, including native-only macros that public LaTeX cannot express.
  mathfield._mathfield.onCopy?.(event);
  event.clipboardData.setData('application/x-latex',latex);
  event.clipboardData.setData('text/plain',latex);
  event.preventDefault();
  event.stopImmediatePropagation();
  return true;
 };
 // Split only the font macros containing selected characters. Keep the
 // original leaves (including their colors and script positions) and group
 // adjacent siblings back into runs in their own branch.
 function rebindCharacters(model,atoms,chars,binding){
  const selected=new Set(atoms),wrappers=new Set(),runs=new Map();
  for(const char of chars)for(let p=char.parent;p;p=p.parent){
   if(host.equationFontMacro?.(p))wrappers.add(p);
  }
  if(!wrappers.size&&!binding)return null;
  const targets=atoms.filter(a=>{
   if(wrappers.has(a)||wrappers.has(a.parent))return false;
   let parent=a.parent;
   while(wrappers.has(parent?.parent))parent=parent.parent.parent;
   return !selected.has(parent);
  });
  for(const wrapper of wrappers){
   for(const char of wrapper.children){
    if(!styleCharacter(char)||selected.has(char))continue;
    const previous=fontOf(char);
    if(previous===host.equationFontMacro(wrapper))runs.set(char,previous);
   }
  }
  for(const wrapper of wrappers){
   const parent=wrapper.parent;
   parent.addChildrenAfter(wrapper.body[1].removeBranch('body'),wrapper);
   parent.removeChild(wrapper);
  }
  if(binding)for(const char of chars)runs.set(char,binding);
  let first=targets[0]??chars[0],last=targets.at(-1)??chars.at(-1);
  for(const [char,font] of runs){
   if(runs.get(char.leftSibling)===font)continue;
   const group=[];
   for(let current=char;runs.get(current)===font;current=current.rightSibling)group.push(current);
   const wrapper=host.makeEquationFontMacro(model,font);
   wrapSiblings(group,wrapper,wrapper.body[1]);
   for(const item of group)runs.delete(item);
   if(group.includes(first))first=wrapper;
   if(group.includes(last))last=wrapper;
  }
  return [model.offsetOf(first.leftSibling),model.offsetOf(last)];
 }
 function setCharacterFont(mathfield,style,binding){
  if(mathfield.readOnly||isComposing(mathfield))return false;
  const {atoms,chars}=selectionInfo(mathfield);
  if(!chars.length)return false;
  const selection=mathfield.selection;
  if(fontStyles.includes(style)){
   const previous=commonFont(chars);
   if(previous?.family)binding={family:previous.family,bits:fontStyles.indexOf(style)};
   if(previous?.slot===10||previous?.slot===11){
    // The editor's slots 10 and 11 map to MTEF User 1 and 2 (9 and 10).
    const id=previous.slot-1;
    const family=host.desktopTypographySnapshot?.()?.styles?.[id]?.font??
     mathfield.ownerDocument?.querySelector('.preference-font[data-id="'+id+'"] input')?.value;
    if(!host.validEquationFontFamily(family))return false;
    binding={family:family.trim(),bits:fontStyles.indexOf(style)};
   }
  }
  const range=rebindCharacters(mathfield._mathfield.model,atoms,chars,binding);
  for(const atom of chars){
   // Styles parsed around an entire script or fraction are also on its
   // children. Let each child serialize its own style when splitting a run.
   for(let parent=atom.parent;parent;parent=parent.parent){
    if(parent.style.variantStyle)clearCharacterStyle(parent);
   }
   atom.isDirty=true;
   clearCharacterStyle(atom);
   if(atom.mode==='text'){
    atom.mode='math';
    atom.type=/^[,;]$/.test(atom.value)?'mpunct':'mord';
   }
   if(binding)continue;
   if(style==='mathsf'||style==='mathtt')Object.assign(atom.style,{variant:style==='mathsf'?'sans-serif':'monospace',variantStyle:'up'});
   if(style==='mathrm')Object.assign(atom.style,{variant:'normal',variantStyle:'up'});
   if(style==='mathit')Object.assign(atom.style,{variant:'main',variantStyle:'italic'});
   if(style==='mathbf'&&simpleBold(atom))Object.assign(atom.style,{variant:'normal',variantStyle:'bold'});
   else if(style==='mathbf'||style==='boldsymbol')preserveBold(atom,style);
  }
  // The offsets change only when inserting or removing a macro. Keep the
  // original direction so a second edit operates on the same content.
  mathfield.selection=range?{ranges:[range],direction:selection.direction}:selection;
  return true;
 }
 host.applyEquationSelectionStyle=function(mathfield,style){
  return typeof style==='string'&&(Object.hasOwn(selectionStyles,style)||style==='mathsf'||style==='mathtt')&&
   setCharacterFont(mathfield,style);
 };
 host.applyEquationSelectionSlot=function(mathfield,slot){
  if(slot===null)return setCharacterFont(mathfield,'default');
  return [1,2,3,7,10,11].includes(slot)&&setCharacterFont(mathfield,null,{slot});
 };
 host.applyEquationSelectionFont=function(mathfield,family,bits){
  return host.validEquationFontFamily(family)&&[0,1,2,3].includes(bits)&&setCharacterFont(mathfield,null,{family,bits});
 };
 host.applyEquationSelectionColor=function(mathfield,color){
  if(mathfield.readOnly||isComposing(mathfield)||color!==null&&(typeof color!=='string'||!colorPattern.test(color)))return false;
  const {atoms}=selectionInfo(mathfield);
  const paintable=atoms.filter(a=>a.type!=='subsup');
  if(!paintable.length)return false;
  const selection=mathfield.selection,selected=new Set(atoms);
  for(const atom of atoms){
   if(atom.type==='subsup'){
    // Never paint a subsup container directly; MathLive would wrap ^/_ inside
    // \textcolor{...}{^{...}} whenever its base has a different color.
    if(atom.style.color||atom.style.verbatimColor)paintAtomColor(atom,null);
    continue;
   }
   // A partial clear must also lift the inherited color off ancestors.
   // MathLive stores it on the untouched siblings as well.
   for(let p=atom.parent;p;p=p.parent){
    if((p.type==='subsup'||!selected.has(p))&&(p.style.color||p.style.verbatimColor))paintAtomColor(p,null);
   }
   if(atom.rightSibling?.type==='subsup'&&(atom.rightSibling.style.color||atom.rightSibling.style.verbatimColor)){
    stripSubsupColor(atom.rightSibling);
   }
   paintAtomColor(atom,color);
  }
  mathfield.selection=selection;
  return true;
 };
 // Move the live atoms, never an unstyled #0 placeholder. MathLive's normal
 // insert path would also delete a neighbouring placeholder in some ranges.
 function wrapSiblings(group,wrapper,argument){
  const first=group[0],parent=first.parent;
  parent.addChildBefore(wrapper,first);
  for(const atom of group)parent.removeChild(atom);
  argument.body=group;
 }
 const annotations={
  boxed:{type:'box',framecolor:{string:'black'}},
  cancel:{type:'enclose',notation:{updiagonalstrike:true},borderStyle:'1px solid currentColor',padding:'auto'},
  vec:{type:'accent',accentChar:0x20d7},
  overline:{},underline:{}
 };
 host.wrapEquationSelection=function(mathfield,command){
  if(typeof command!=='string'||!Object.hasOwn(annotations,command)||mathfield.readOnly||isComposing(mathfield))return false;
  const selection=mathfield.selection;
  const {group}=selectionInfo(mathfield);
  if(!group.length)return false;
  const model=mathfield._mathfield.model;
  const outer=group[0];
  if(group.length===1&&outer.command==='\\'+command&&outer.body){
   const parent=outer.parent,left=outer.leftSibling;
   const children=outer.removeBranch('body');
   parent.addChildrenAfter(children,outer);
   parent.removeChild(outer);
   mathfield.selection={ranges:[[model.offsetOf(left),model.offsetOf(children.at(-1)??left)]],direction:selection.direction};
   return true;
  }
  const wrapper=host.makeEquationWrapper(model,{...annotations[command],command:'\\'+command,body:[]});
  wrapSiblings(group,wrapper,wrapper);
  mathfield.selection={ranges:[atomRange(model,wrapper)],direction:selection.direction};
  return true;
 };
 function atomRange(model,atom) {
  const start=model.offsetOf(atom.leftSibling),end=model.offsetOf(atom);
  return start>=0&&end>start?[start,end]:null;
 }
 function branchLabel(parent,branch,english) {
  const text=(zh,en)=>english?en:zh;
  if(parent.type==='genfrac')return branch==='above'?text('分子','Numerator'):branch==='below'?text('分母','Denominator'):null;
  if(parent.type==='surd')return branch==='body'?text('根号内','Inside root'):branch==='above'?text('根指数','Root index'):null;
  if(branch==='subscript')return operators.has(parent.command)?text('下限','Lower limit'):text('下标','Subscript');
  if(branch==='superscript')return operators.has(parent.command)?text('上限','Upper limit'):text('上标','Superscript');
  if(parent.type==='array'&&Array.isArray(branch))return text(`单元格 ${branch[0]+1}, ${branch[1]+1}`,`Cell ${branch[0]+1}, ${branch[1]+1}`);
  if(parent.type==='leftright')return text('括号内','Inside fence');
  return null;
 }
 function matrixCell(atom) {
  for(let child=atom;child?.parent;child=child.parent){
   const matrix=child.parent,cell=child.parentBranch;
   if(matrix.type==='array'&&!matrix.isMultiline&&Array.isArray(cell))return {matrix,cell};
  }
  return null;
 }
 // The physical and virtual keyboards dispatch to MathfieldPrivate directly,
 // bypassing both the public element and the native editorCommand menu.
 const guardedEditors=new WeakSet();
 host.installEquationMatrixGuard=function(mathfield){
  const editor=mathfield._mathfield;
  if(!editor){
   mathfield.addEventListener('mount',()=>host.installEquationMatrixGuard(mathfield),{once:true});
   return;
  }
  if(guardedEditors.has(editor))return;
  guardedEditors.add(editor);
  function atLimit(axis){
   const env=editor.model.parentEnvironment;
   if(!env)return false;
   const count=axis==='Row'?(env.rowCount??env.rows.length):
    (env.colCount??env.rows.reduce((n,row)=>Math.max(n,row.length),0));
   if(count<31)return false;
   editor.model.announce?.('plonk');
   return true;
  }
  const execute=editor.executeCommand,insert=editor.insert;
  editor.executeCommand=function(command,...args){
   const selector=Array.isArray(command)?(command[0]==='performWithFeedback'?command[1]:command[0]):command;
   // parseCommand accepts both addRowAfter and add-row-after().
   const name=typeof selector==='string'?selector.trim().replace(/-\w/g,m=>m[1].toUpperCase()):'';
   const addition=/^(?:performWithFeedback\()?add(Row|Column)(?:After|Before)(?:[()]|$)/.exec(name);
   if(addition&&atLimit(addition[1]))return false;
   return execute.call(this,command,...args);
  };
  // MathLive.insert() also dispatches these two strings as array edits.
  editor.insert=function(value,...args){
   if(value==='\\\\'&&atLimit('Row')||value==='&'&&atLimit('Column'))return false;
   return insert.call(this,value,...args);
  };
 };
 function isLastCell(matrix,cell) {
  return cell[0]===matrix.rowCount-1&&cell[1]===matrix.colCount-1;
 }
 // MathLive returns the offset after a bare matrix when the click lands just
 // past its last glyph. Give that narrow area to the final cell, while leaving
 // clicks farther out, visible delimiters and keyboard navigation alone.
 host.equationMatrixPointerOffset=function(mathfield,offset,x,y) {
  if(offset<0||mathfield.readOnly||isComposing(mathfield))return offset;
  const model=mathfield._mathfield?.model,atom=model?.at(offset);
  const matrix=atom?.type==='array'?atom:matrixCell(atom)?.matrix;
  if(!matrix||matrix.isMultiline||(matrix.rightDelim&&matrix.rightDelim!=='.'))return offset;
  const last=matrix.branch([matrix.rowCount-1,matrix.colCount-1])?.at(-1);
  if(!last||last.type==='first'||last.type==='placeholder'||last.type==='prompt')return offset;
  const end=model.offsetOf(last),glyph=mathfield.getElementInfo(end)?.bounds;
  if(!glyph||glyph.width<=0||glyph.height<=0)return offset;
  const next=matrix.rightSibling,nextBounds=next&&mathfield.getElementInfo(model.offsetOf(next))?.bounds;
  let right=Math.min(glyph.right+7,nextBounds?nextBounds.left-1:Infinity);
  for(let parent=matrix.parent;parent;parent=parent.parent){
   if(parent.type!=='leftright'||!parent.rightDelim||parent.rightDelim==='.')continue;
   const fence=mathfield.shadowRoot?.querySelector(`.ML__close[data-atom-id="${parent.id}"]`);
   if(!fence)return offset;
   const bounds=fence.getBoundingClientRect();
   if(x>=bounds.left&&x<=bounds.right&&y>=bounds.top&&y<=bounds.bottom)return model.offsetOf(parent);
   right=Math.min(right,bounds.left-1);
  }
  return atom===matrix&&x>=glyph.right-1&&x<=right&&y>=glyph.top&&y<=glyph.bottom?end:offset;
 };
 function inspect(mathfield,english=false) {
  const model=mathfield?._mathfield?.model;
  if(!model||typeof model.at!=='function'||typeof model.offsetOf!=='function')return {context:{...noSelection,path:[],canExit:false,canSelect:false,operator:null},model:null};
  const selection=selectionInfo(mathfield);
  if(selection.inspected?.english===english)return selection.inspected;
  const atom=model.at(model.position);if(!atom)return {context:{...noSelection,path:[],canExit:false,canSelect:false,operator:null},model};
  const path=[],ancestors=[];let cursor=atom,region=null,operator=null,insideRoot=false;
  while(cursor?.parent){
   const parent=cursor.parent,label=branchLabel(parent,cursor.parentBranch,english);
   if(label)path.unshift(label);
   if(parent.type==='surd'&&cursor.parentBranch==='body')insideRoot=true;
   if(label&&!region&&parent.parent)region={atom:parent,branch:cursor.parentBranch,label};
   ancestors.push(cursor);cursor=parent;
  }
  for(const candidate of [...ancestors,atom.rightSibling])if(candidate&&operators.has(candidate.command)){operator=candidate;break;}
  const range=mathfield.selection?.ranges?.[0],collapsed=!range||range[0]===range[1];
  // An explicit whole-structure selection continues to act on that structure.
  const ownRange=atom.parent&&(structures[atom.type]||operators.has(atom.command))?atomRange(model,atom):null;
  const selectedStructure=!collapsed&&ownRange&&Math.min(...range)===ownRange[0]&&Math.max(...range)===ownRange[1];
  if(selectedStructure)region={atom,branch:null,label:(structures[atom.type]||operators.get(atom.command))[english?1:0]};
  const endCell=matrixCell(atom);
  const startCell=collapsed?endCell:matrixCell(model.at(model.anchor));
  const currentCell=endCell&&startCell?.matrix===endCell.matrix&&startCell.cell[0]===endCell.cell[0]&&startCell.cell[1]===endCell.cell[1]?endCell:null;
  const matrixScope=currentCell?(isLastCell(currentCell.matrix,currentCell.cell)&&region?.atom===currentCell.matrix?'last-cell':'cell'):
   collapsed&&atom.type==='array'&&!atom.isMultiline?'outside':null;
  const target=region?.atom,scope=target&&region.branch?target.branch(region.branch):null;
  const scopeRange=scope?.length?[model.offsetOf(scope[0]),model.offsetOf(scope[scope.length-1])]:null;
  const operatorRange=operator?atomRange(model,operator):null;
  // Native-preserving integral macros encode placement in hidden template
  // fields. Editing only their rendered operator would be lost on save.
  const preservedIntegral=ancestors.some(candidate=>candidate.type==='macro'&&/^\\mt(?:int[A-Z]|bigop)$/.test(candidate.command));
  const context={...selection.state,path:[english?'Equation':'整条公式',...path],rootScope:selection.summary.hasRoot?(insideRoot?'inside':'outside'):null,
   placeholder:!!model.selectionIsPlaceholder||atom.type==='placeholder',selectedStructure:!!selectedStructure,structureType:target?.type||null,structureLabel:target?(structures[target.type]||operators.get(target.command)||['上下标结构','Scripted expression'])[english?1:0]:null,
   canExit:!!target,canSelect:!!target&&!!atomRange(model,target),scopeRange,matrixScope,preservedIntegral,
   operator:operatorRange?{command:operator.command,label:operators.get(operator.command)[english?1:0],canSetPlacement:!preservedIntegral,placement:operator.explicitSubsupPlacement?(operator.subsupPlacement==='over-under'?'above-below':operator.subsupPlacement==='adjacent'?'adjacent':null):null}:null};
  return selection.inspected={context,model,region,operator,operatorRange,collapsed,english};
 }
 host.equationEditorContext=(mathfield,english=false)=>inspect(mathfield,english).context;
 host.setEquationOperatorLimits=function(mathfield,placement) {
  if(!Object.hasOwn(placements,placement))throw Error('Unknown operator limits placement');
  if(mathfield.readOnly||isComposing(mathfield))return false;
  const {operator,operatorRange,context}=inspect(mathfield);if(!operatorRange||!context.operator.canSetPlacement)return false;
  // Re-serialize the operator atom only. Its complete, potentially nested
  // limits and styles are retained; the summand and every other sum stay put.
  const latex=mathfield.getValue(operatorRange,'latex');
  const command=operator.command,at=latex.indexOf(command);
  if(at<0)return false;
  const after=at+command.length;
  const rest=latex.slice(after).replace(/^(?:\s*\\(?:limits|nolimits|displaylimits)(?![A-Za-z]))+\s*/, '');
  const updated=latex.slice(0,after)+placements[placement]+rest;
  const selection=mathfield.selection;
  mathfield.selection={ranges:[operatorRange]};
  try {mathfield.insert(updated,{format:'latex',selectionMode:'after'});}
  catch(error){mathfield.selection=selection;throw error;}
  // Placement changes do not change the atom count. Keep the caret/selection
  // in the same limit so repeated edits do not jump to a different sum.
  if(selection)mathfield.selection=selection;
  return true;
 };
 host.navigateEquationStructure=function(mathfield,action) {
  if(isComposing(mathfield))return false;
  const {model,region}=inspect(mathfield);if(!region)return false;
  if(action==='exit')mathfield.selection=model.offsetOf(region.atom);
  else if(action==='select'){const range=atomRange(model,region.atom);if(!range)return false;mathfield.selection={ranges:[range]};}
  else throw Error('Unknown equation structure action');
  mathfield.focus();return true;
 };
 host.installEquationStructureControls=function(mathfield,{onChange=()=>{},onSelection=()=>{},applySelectionStyle}={}) {
  const panel=document.getElementById('editor-structure');if(!panel)return null;
  indexLongSelections(mathfield._mathfield?.model);
  const path=panel.querySelector('.editor-structure-path'),hint=panel.querySelector('.editor-structure-hint'),exit=panel.querySelector('[data-structure="exit"]'),select=panel.querySelector('[data-structure="select"]'),picker=panel.querySelector('select'),label=panel.querySelector('.editor-structure-placement-label');
  const viewport=mathfield.closest('.math-viewport'),wrap=mathfield.closest('.math-wrap'),boundary=document.createElement('div');boundary.className='editor-structure-boundary';boundary.hidden=true;viewport?.append(boundary);
  const bar=document.createElement('div'),caption=document.createElement('span');
  bar.className='editor-selection-style';bar.hidden=true;bar.setAttribute('role','group');
  bar.append(caption);
  const styleButtons=Object.keys(selectionStyles).map(style=>{
   const button=document.createElement('button');
   button.type='button';button.dataset.selectionStyle=style;
   button.addEventListener('mousedown',event=>event.preventDefault());
   button.addEventListener('click',()=>{
    if(applySelectionStyle)applySelectionStyle(style);
    else if(host.applyEquationSelectionStyle(mathfield,style)){mathfield.focus();onChange();}
    refresh();onSelection();
   });
   bar.append(button);return button;
  });
  panel.prepend(bar);
  let frame=null,retries=0,content=null,lastControls,dragPointer=null,measureCtx=null;
  function atomBounds(atom,offset){
   const el=atom.id&&mathfield.shadowRoot?.querySelector(`[data-atom-id="${atom.id}"]`);
   if(el){
    const rect=el.getBoundingClientRect();
    if(rect.width>0&&rect.height>0)return rect;
   }
   return mathfield.getElementInfo(offset)?.bounds;
  }
  function leafInkBounds(atom,rect){
   if(atom.type==='placeholder'||!atom.id)return rect;
   let el=mathfield.shadowRoot?.querySelector(`[data-atom-id="${atom.id}"]`);
   while(el&&el.children.length===1)el=el.firstElementChild;
   if(!el||el.children.length||!el.textContent)return rect;
   if(!measureCtx)measureCtx=document.createElement('canvas').getContext('2d');
   if(!measureCtx)return rect;
   const cs=getComputedStyle(el);
   measureCtx.font=`${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
   const m=measureCtx.measureText(el.textContent);
   const fAsc=m.fontBoundingBoxAscent,fDesc=m.fontBoundingBoxDescent,asc=m.actualBoundingBoxAscent,desc=m.actualBoundingBoxDescent;
   if(!(fAsc>0&&fAsc+fDesc>0&&asc+desc>0))return rect;
   const baseline=rect.top+rect.height*(fAsc/(fAsc+fDesc));
   const top=Math.max(rect.top,baseline-asc),bottom=Math.min(rect.bottom,baseline+desc);
   return bottom>top?{left:rect.left,right:rect.right,top,bottom,width:rect.width,height:bottom-top}:rect;
  }
  // A new row at narrow widths would move the centered equation under the
  // pointer and extend a one-letter drag into a neighbouring script. Keep
  // the panel's layout stable until release. The bridge stays live.
  mathfield.addEventListener('pointerdown',event=>{
   if(event.isPrimary&&event.button===0)dragPointer=event.pointerId;
  },true);
  function finishDrag(event){
   if(dragPointer===null||event.pointerId!==undefined&&event.pointerId!==dragPointer)return;
   dragPointer=null;refresh();
  }
  for(const event of ['pointerup','pointercancel','lostpointercapture'])host.addEventListener(event,finishDrag,true);
  host.addEventListener('blur',finishDrag);
  function paint(){
   frame=null;const {context,model,region}=inspect(mathfield,!!host.workbenchEnglish);
   if(!viewport||!region||mathfield.readOnly){if(!boundary.hidden)boundary.hidden=true;return;}
   // Measure the rendered branch before changing the outline's display/style.
   const branch=region.branch?region.atom.branch(region.branch):[region.atom];
   let left=Infinity,top=Infinity,right=-Infinity,bottom=-Infinity;
   // Branch members occupy consecutive subtrees in the flattened model.
   // Walk once, skipping descendants, instead of offsetOf() for each glyph.
   let offset=context.scopeRange?.[0]??model.offsetOf(region.atom);
   const scriptBranch=region.branch==='superscript'||region.branch==='subscript';
   for(const [index,atom] of (branch||[]).entries()){
    if(index)offset+=atom.children.length+1;
    if(atom.type==='first')continue;
    let rect=atomBounds(atom,offset);
    if(!rect||rect.width<=0||rect.height<=0)continue;
    if(scriptBranch)rect=leafInkBounds(atom,rect);
    left=Math.min(left,rect.left);top=Math.min(top,rect.top);
    right=Math.max(right,rect.right);bottom=Math.max(bottom,rect.bottom);
   }
   if(left===Infinity){boundary.hidden=true;if(retries++<3)frame=setTimeout(paint,32);return;}retries=0;
   const outer=viewport.getBoundingClientRect(),clip=wrap?.getBoundingClientRect()??outer;
   left=Math.max(left-3,clip.left);top=Math.max(top-3,clip.top);
   right=Math.min(right+3,clip.right);bottom=Math.min(bottom+3,clip.bottom);
   if(right<=left||bottom<=top){boundary.hidden=true;return;}
   const x=left-outer.left-viewport.clientLeft,y=top-outer.top-viewport.clientTop;
   boundary.classList.toggle('editor-matrix-cell',region.atom.type==='array'&&Array.isArray(region.branch));
   Object.assign(boundary.style,{left:x+'px',top:y+'px',width:(right-left)+'px',height:(bottom-top)+'px'});boundary.hidden=false;
   boundary.setAttribute('aria-label',context.path.join(' › '));
  }
  function refresh(){
   if(dragPointer!==null)return;
   const nextContent=mathfield.shadowRoot?.querySelector('[part=content]');
   if(nextContent!==content){content?.removeEventListener('scroll',refresh);content=nextContent;content?.addEventListener('scroll',refresh,{passive:true});}
   const english=!!host.workbenchEnglish,text=(zh,en)=>english?en:zh,{context}=inspect(mathfield,english);
   // Geometry can change without the path, buttons or operator options changing.
   if(frame===null)frame=setTimeout(paint,32);
   const controls=[english,mathfield.readOnly,isComposing(mathfield),context.hasSelection,context.canStyleFont,context.selectionStyle,context.selectionSlot,context.placeholder,context.selectedStructure,
    context.structureType,context.structureLabel,context.matrixScope,context.rootScope,!!context.scopeRange,
    context.canExit,context.canSelect,context.preservedIntegral,context.operator?.label,
    context.operator?.canSetPlacement,context.operator?.placement,...context.path];
   if(lastControls?.length===controls.length&&controls.every((value,i)=>value===lastControls[i])&&
      picker.value===(context.operator?.placement||''))return context;
   lastControls=controls;
   const barChanged=bar.hidden!==!context.hasSelection;
   bar.hidden=!context.hasSelection;
   if(barChanged&&frame!==null){clearTimeout(frame);frame=setTimeout(paint,32);}
   if(context.hasSelection){
    bar.setAttribute('aria-label',text('选中字符样式','Selected Character Style'));
    caption.textContent=text('选中：','Selection');
    for(const button of styleButtons){
     const style=button.dataset.selectionStyle;
     button.textContent=selectionStyles[style][english?1:0];
     button.setAttribute('aria-pressed',String(!context.selectionSlot&&context.selectionStyle===style));
     button.disabled=!context.canStyleFont||mathfield.readOnly||isComposing(mathfield);
    }
   }
   path.textContent=context.path.join(' › ')||text('编辑范围','Editing scope');
   hint.textContent=context.placeholder?text('占位框是当前输入范围，输入会替换它。','Typing replaces the selected placeholder.'):
    context.selectedStructure?text('已选中'+context.structureLabel+'；输入会替换整个结构。',context.structureLabel+' selected. Typing replaces the whole structure.'):
    context.matrixScope==='last-cell'?text('当前在矩阵末格，可直接续写。用「移出矩阵」在矩阵外输入。','Typing continues in the last cell. Use Exit Matrix to type outside.'):
    context.matrixScope==='cell'?text('当前在矩阵单元格内，输入会留在该格。','Typing stays in this matrix cell.'):
    context.matrixScope==='outside'?text('当前在矩阵外。点击末格可在格内续写。','Typing is outside the matrix. Click the last cell to continue inside.'):
    context.rootScope==='inside'?(context.structureType==='surd'?text('当前在根号内；“移出根号”后继续输入根号外的内容。','Inside the root. Exit the root to type outside it.'):text('当前在根号内；先移出'+context.structureLabel+'，再移出根号。','Inside the root. Exit '+context.structureLabel+' first, then exit the root.')):
    context.rootScope==='outside'?text('当前在根号外，输入不会扩大根号范围。','Outside the root. Typing will not extend its contents.'):
    context.scopeRange?text('虚线标出当前输入范围。','The outline marks the current input scope.'):'';
   exit.textContent=context.structureLabel?text('移出'+context.structureLabel,'Exit '+context.structureLabel):text('移出结构','Exit structure');select.textContent=context.structureLabel?text('选中'+context.structureLabel,'Select '+context.structureLabel):text('选中结构','Select structure');
   exit.disabled=mathfield.readOnly||isComposing(mathfield)||!context.canExit;select.disabled=isComposing(mathfield)||!context.canSelect;
   label.textContent=text('上下限位置','Limits position');picker.setAttribute('aria-label',text('运算符上下限位置','Operator limits position'));
   for(const option of picker.options)option.textContent=({'':text('选择位置','Choose position'),'above-below':text('上下','Above / below'),adjacent:text('右侧','Right side')})[option.value];
   picker.value=context.operator?.placement||'';picker.disabled=mathfield.readOnly||isComposing(mathfield)||!context.operator?.canSetPlacement;picker.title=context.preservedIntegral?text('此原生保留结构的上下限可编辑，位置保持原样。','Edit this preserved native structure’s limits; its placement is retained.'):context.operator?(context.operator.placement?context.operator.label:text('选择后只修改当前运算符的上下限位置。','Choose a position to change this operator only.')):text('点击积分、求和等运算符或它的上下限后设置。','Click an integral, sum or one of its limits to set placement.');
   if(context.preservedIntegral)hint.textContent=picker.title;
   else if(context.operator)hint.textContent=text('当前运算符：'+context.operator.label+'；Tab 切换输入组，方向键移动，也可用“移出结构”。','Current operator: '+context.operator.label+'. Tab changes groups; arrow keys move. You can also use Exit structure.');
   hint.hidden=!hint.textContent;
   return context;
  }
  for(const button of [exit,select]){button.addEventListener('mousedown',event=>event.preventDefault());button.addEventListener('click',()=>{host.navigateEquationStructure(mathfield,button.dataset.structure);refresh();onSelection();});}
  picker.addEventListener('change',()=>{if(host.setEquationOperatorLimits(mathfield,picker.value)){mathfield.focus();onChange();}refresh();onSelection();});
  for(const event of ['input','selection-change','focus','blur'])mathfield.addEventListener(event,refresh);
  mathfield.addEventListener('compositionstart',()=>{compositionVersions.set(mathfield,(compositionVersions.get(mathfield)||0)+1);composing.add(mathfield);refresh();});
  mathfield.addEventListener('compositionend',()=>{const version=compositionVersions.get(mathfield);setTimeout(()=>{if(compositionVersions.get(mathfield)===version){composing.delete(mathfield);refresh();}},0);});
  wrap?.addEventListener('scroll',refresh,{passive:true});
  const observer=typeof ResizeObserver==='function'?new ResizeObserver(refresh):null;observer?.observe(mathfield);if(viewport)observer?.observe(viewport);
  if(mathfield.shadowRoot&&typeof MutationObserver==='function')new MutationObserver(refresh).observe(mathfield.shadowRoot,{childList:true,subtree:true});
  document.fonts?.ready.then(refresh);
  refresh();return {refresh,context:()=>inspect(mathfield,!!host.workbenchEnglish).context};
 };
})(window);

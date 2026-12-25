// AppKit handles menu equivalents. The same operations also run on key events
// delivered directly to the MathLive keyboard sink (including Control chords).
(function(host){
 'use strict';
 const greek={
  a:'alpha',b:'beta',g:'gamma',d:'delta',e:'varepsilon',z:'zeta',h:'eta',q:'theta',
  i:'iota',k:'kappa',l:'lambda',m:'mu',n:'nu',x:'xi',p:'pi',r:'rho',s:'sigma',
  t:'tau',u:'upsilon',f:'phi',j:'varphi',c:'chi',y:'psi',w:'omega',
  G:'Gamma',D:'Delta',Q:'Theta',L:'Lambda',X:'Xi',P:'Pi',S:'Sigma',
  U:'Upsilon',F:'Phi',Y:'Psi',W:'Omega'
 };
 const templates={
  fraction:'分式',slashFraction:'斜分式',sqrt:'根号',nthRoot:'n次根',subscript:'下标',
  superscript:'上标',scripts:'上下标',integral:'积分',parentheses:'圆括号',brackets:'方括号',braces:'花括号'
 };
 const styles={
  mathbf:{variant:'normal',variantStyle:'bold'},mathit:{variant:'main',variantStyle:'italic'},
  mathrm:{variant:'normal',variantStyle:'up'},boldsymbol:{variant:'normal',variantStyle:'bolditalic'}
 };
 const cmd={f:'fraction','/':'slashFraction',r:'sqrt',l:'subscript',e:'superscript',j:'scripts',
  b:'mathbf',i:'mathit','0':'zoomReset','-':'zoomOut','=':'zoomIn','[':'brackets'};
 const ctrl={f:'fraction',r:'sqrt',h:'superscript',i:'integral',g:'greek',b:'mathbf',l:'subscript',e:'superscript'};
 const shifted={i:'integral',m:'matrix',e:'text',b:'boldsymbol','9':'parentheses','[':'braces','=':'zoomIn'};
 function keyName(event){
  if(/^Key[A-Z]$/.test(event.code))return event.code.slice(3).toLowerCase();
  if(/^Digit[0-9]$/.test(event.code))return event.code.slice(5);
  return ({Slash:'/',Minus:'-',Equal:'=',BracketLeft:'[',NumpadAdd:'+',NumpadSubtract:'-'})[event.code]||event.key.toLowerCase();
 }
 function commandForKey(event){
  if(!!event.ctrlKey===!!event.metaKey)return;
  const key=keyName(event);
  if(event.altKey)return !event.shiftKey&&key==='r'?(event.ctrlKey?'nthRoot':'mathrm'):undefined;
  if(event.ctrlKey)return !event.shiftKey&&ctrl[key];
  if(event.key==='(')return 'parentheses';
  if(event.key==='{')return 'braces';
  if(event.key==='+'||key==='+')return 'zoomIn';
  return (event.shiftKey?shifted:cmd)[key];
 }
 function configureMathLive(field){
  // Leaving the unsupported abbreviations literal avoids unexportable macros.
  const shortcuts={...field.inlineShortcuts,':=':'\\coloneqq'};
  for(const [key,item] of Object.entries(shortcuts)){
   const latex=typeof item==='string'?item:item.value;
   if(/\\(?:differentialD|imaginary[IJ]|exponentialE|operatorname\*)/.test(latex))delete shortcuts[key];
  }
  field.inlineShortcuts=shortcuts;
  field.keybindings=field.keybindings.filter(binding=>!/^ctrl\+(?:[fbhle]|\[Key[FBHLE]\])$/i.test(binding.key));
 }
 host.installClassicShortcuts=function(field,{groups,canEdit,editSelection,applySelectionStyle,changed,refresh,zoom,openMatrix}){
  configureMathLive(field);
  const items=[...groups['常用结构'],...groups['积分与求和']];
  let prefix=null,typingStyle=null;
  // MathLive clears defaultStyle after some keyboard commands, including
  // typedText. Use its insertion hook to keep a face active until toggled.
  const insertStyle=field.onInsertStyle;
  field.onInsertStyle=(editor,offset,context)=>{
   if(typingStyle)return {...editor.defaultStyle,...styles[typingStyle]};
   return insertStyle?.(editor,offset,context)??{};
  };
  function resetTypingStyle(){
   if(!typingStyle)return;
   typingStyle=null;
   const editor=field._mathfield;
   if(editor){
    delete editor.defaultStyle.variant;delete editor.defaultStyle.variantStyle;
    editor.styleBias='none';
   }
  }
  host.resetEquationTypingStyle=resetTypingStyle;
  field.addEventListener('pointerdown',resetTypingStyle,true);
  function cancel(){
   if(prefix===null)return;
   clearTimeout(prefix);prefix=null;refresh();
  }
  function run(command){
   cancel();
   if(['zoomIn','zoomOut','zoomReset'].includes(command)){zoom(command);return true;}
   if(!canEdit()||field.readOnly||host.editorIsComposing?.())return false;
   field.focus();
   if(command==='greek'){
    prefix=setTimeout(cancel,3000);refresh();return true;
   }
   if(command==='matrix'){openMatrix();return true;}
   if(Object.hasOwn(styles,command)){
    const previous=typingStyle;
    resetTypingStyle();
    if(!field.selectionIsCollapsed)return applySelectionStyle(command);
    if(field.mode==='text')field.mode='math';
    if(previous!==command){typingStyle=command;field.applyStyle(styles[command]);}
    host.resetMathLiveHistory(field);return true;
   }
   resetTypingStyle();
   if(command==='text'){
    if(field.selectionIsCollapsed){
     field.mode=field.mode==='text'?'math':'text';
     host.resetMathLiveHistory(field);return true;
    }
    return editSelection(mf=>{
     // switchMode serializes via ASCII math, which spaces adjacent letters
     // as separate variables. Keep contiguous literal text contiguous.
     const text=mf.getValue(mf.selection,'latex-unstyled');
     if(/^[\p{L}\p{N} ,.:;!?+=()-]+$/u.test(text)){
      if(!mf.insert('\\text{'+text+'}',{mode:'math',format:'latex',selectionMode:'after'}))return false;
     }
     mf.mode='text';return true;
    });
   }
   const item=items.find(([, ,hint])=>hint===templates[command]);
   if(!item||!Object.hasOwn(templates,command))return false;
   const selected=host.equationSelectionLatex(field);
   // MathLive expands #0 with latex-unstyled. Supply the actual selected
   // leaves so wrapping a styled variable retains its formatting.
   const latex=selected?item[1].replace('#0',()=>selected):item[1];
   return editSelection(mf=>mf.insert(latex,{mode:'math',format:'latex',selectionMode:'placeholder',scrollIntoView:true})!==false);
  }
  function onKey(event){
   if(event.defaultPrevented||event.isComposing||host.editorIsComposing?.())return;
   if(prefix!==null){
    if(['Shift','Control','Alt','Meta','CapsLock'].includes(event.key))return;
    cancel();
    if(event.key==='Escape'){event.preventDefault();event.stopImmediatePropagation();return;}
    if(!event.metaKey&&!event.ctrlKey&&!event.altKey){
     const letter=event.shiftKey?keyName(event).toUpperCase():event.key||keyName(event);
     if(!Object.hasOwn(greek,letter)||!canEdit()||field.readOnly)return;
     event.preventDefault();event.stopImmediatePropagation();
     field.insert('\\'+greek[letter]+' ',{mode:'math',format:'latex',selectionMode:'after',scrollIntoView:true});
     changed();return;
    }
   }
   if(/^(Arrow|Home|End|Tab|Escape)/.test(event.key))resetTypingStyle();
   const command=commandForKey(event);
   if(command&&run(command)){event.preventDefault();event.stopImmediatePropagation();}
  }
  field.addEventListener('keydown',onKey,true);
  field.addEventListener('blur',cancel);
  host.addEventListener('blur',cancel);
  field.addEventListener('compositionstart',cancel);
  return {run,cancel,get status(){
   return prefix===null?'':host.workbenchEnglish?'Greek prefix (G): Waiting for a key…':'希腊字母前缀 (G)：等待按键…';
  }};
 };
})(window);

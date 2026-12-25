import {inspectOle,nativeLatex,nativePreservingLatex,characters,patchRuler} from './native.mjs';
import {makeNewOle,factoryTypography,MATHTYPE_FACTORY_SOURCE} from './new-formula.mjs';
import {editFormulaOle,readTypography,TYPOGRAPHY_SPACES,TYPOGRAPHY_EXTRA_SIZES} from './typography-native.mjs';

export {inspectOle,nativeLatex,nativePreservingLatex,characters,makeNewOle,factoryTypography,MATHTYPE_FACTORY_SOURCE,readTypography,TYPOGRAPHY_SPACES,TYPOGRAPHY_EXTRA_SIZES};
export function applyRuler(ole,payload){return payload.ruler===undefined?ole:patchRuler(ole,payload.ruler);}
export function editExistingFormula(ole,{mode,latex,replacements,typography}){
 if(mode==='characters'){
  if(replacements==null)throw Error('Invalid character replacement');
  return editFormulaOle(ole,{replacements,typography});
 }
 if(typeof latex!=='string')throw Error('Formula must be LaTeX text');
 return editFormulaOle(ole,{latex,typography});
}

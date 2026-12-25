import {AsyncLocalStorage} from 'node:async_hooks';

// Bind one command to one font set across all awaits, including preparation
// before the first render and file staging after the last rendered PNG.
const transaction=new AsyncLocalStorage();
export function withFontGeneration(sync,run){
 if(!sync||transaction.getStore())return run();
 return transaction.run({sync,generation:sync()},run);
}
export function checkFontGeneration(){
 const current=transaction.getStore();
 if(current&&current.sync()!==current.generation){
  throw Error('Fonts changed during rendering. Run preflight again. 字体已变更，请重新预检。');
 }
}

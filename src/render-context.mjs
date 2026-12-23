import {AsyncLocalStorage} from 'node:async_hooks';

// Carry only the lane, never the request or a document, across renderer awaits.
const lane=new AsyncLocalStorage();
export const inBatchRender=()=>lane.getStore()==='batch';
export const withBatchRender=run=>lane.run('batch',run);
export const withInteractiveRender=run=>lane.run('interactive',run);

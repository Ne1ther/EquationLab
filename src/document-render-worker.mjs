import {parentPort} from 'node:worker_threads';
import {nativeRendererStats,renderNative} from './font-renderer.mjs';

// Each slot owns one renderer and one CoreText pipe. Return only what the
// document writer needs. Compact-box detection also needs the SVG viewport.
parentPort.on('message',async({bytes,options})=>{
 const before=nativeRendererStats();
 let preview,error;
 try{
  const {png,width,height,depth,svg,warnings,previewNotice}=await renderNative(
   Buffer.from(bytes.buffer),{...options,cacheRaster:false});
  preview={png,width,height,depth,warnings,previewNotice,...!options.raster&&{svg}};
 }catch(e){
  const {name,message,code,structure,readOnly,recordType,templateSelector,templateVariation}=e;
  error={name,message,code,structure,readOnly,recordType,templateSelector,templateVariation};
 }
 const after=nativeRendererStats(),delta={};
 for(const key of ['helperStarts','helperRequests','packedRequests','renderHits','renderMisses','glyphHits','glyphMisses','mathJaxMs','helperMs'])
  delta[key]=after[key]-before[key];
 parentPort.postMessage({error,preview,delta},preview?.png?[preview.png.buffer]:[]);
});

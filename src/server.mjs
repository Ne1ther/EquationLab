import {createRequire} from 'node:module';
import {appendFile,mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {homedir} from 'node:os';
import {isMainModule} from './cli-entry.mjs';
import {APP_VERSION} from './version.mjs';
import {MAX_CATALOGUE_REQUEST_BYTES} from './word-catalogue-limits.mjs';
import {JSON_BYTES} from './bounded-input.mjs';

export async function operation(path,body,options) {
 if(path==='ocr/providers')return (await import('./formula-ocr.mjs')).ocrProviders();
 if(path==='ocr/recognize')return (await import('./formula-ocr.mjs')).recognizeFormulaImage(body,{signal:options?.signal});
 if(path==='reload-fonts'){
  if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).length)throw Error('Expected an empty JSON object');
  const [{reloadNativeFontRenderer},{pptWorkspace}]=await Promise.all([import('./font-renderer.mjs'),import('./ppt-workspace.mjs')]);
  pptWorkspace.clearThumbnails();
  const fontGeneration=await reloadNativeFontRenderer();
  return {ok:true,synced:true,fontGeneration};
 }
 if(path.startsWith('native-document-'))return (await import('./word-document-requests.mjs')).wordDocumentRequests.handle(path,body);
 if(path.startsWith('ppt-'))return (await import('./ppt-workspace.mjs')).pptWorkspace.handle(path,body);
 if(['ribbon-create','ribbon-number','ribbon-chapter'].includes(path)){
  const {createDocx,chapterDocx,numberDocx,flatOpc}=await import('./document.mjs');
  const {mode,...numberOptions}=body.layout??{};
  const docx=path==='ribbon-number'?await numberDocx({...numberOptions,numberingFamily:'mathtype'}):path==='ribbon-chapter'?await chapterDocx({chapter:numberOptions.chapter,section:numberOptions.section,resetEquation:true,numberingFamily:'mathtype'}):await createDocx([{latex:'x',layout:body.layout}],{fragment:true,initializeContext:false,numberingFamily:'mathtype'});
  return {docx:docx.toString('base64'),ooxml:await flatOpc(docx)};
 }
 if(path.startsWith('native-'))return (await import('./word-native-session.mjs')).nativeSessionOperation(path,body,options);
 throw Error('未知操作');
}

export function localServer({port=37952}={}) {
 let server;
 const trace=event=>{
  if(process.env.EQUATIONLAB_HOST_TRACE!=='1')return;
  const logs=join(process.env.EQUATIONLAB_DATA_DIR||join(homedir(),'Library/Application Support/Equation Lab'),'logs');
  mkdir(logs,{recursive:true,mode:0o700}).then(()=>appendFile(join(logs,'word-host-network.ndjson'),JSON.stringify({time:new Date().toISOString(),...event})+'\n',{mode:0o600})).catch(()=>{});
 };
 const handler=async(req,res)=>{
  try {
   const currentPort=server.address()?.port??port,origin=`http://localhost:${currentPort}`;
   if(![`localhost:${currentPort}`,`127.0.0.1:${currentPort}`].includes(req.headers.host)){res.writeHead(403);return res.end();}
   if(req.method==='POST') {
    if(req.headers.origin&&req.headers.origin!==origin){res.writeHead(403);return res.end('Origin rejected');}
    if(!req.headers['content-type']?.startsWith('application/json'))throw Error('JSON required');
    const catalogueRequest=req.url==='/api/native-catalogue-part';
    const nativeRequest=catalogueRequest||/^\/api\/native-(open|insert-open|insert-verify|read|poll|complete|cancel|ack|status|navigate|enrich|enrich-request|rebind|rebind-request|document-request|document-status|document-take|document-finish|document-cancel|document-workspace|document-workspace-status)$/.test(req.url);
    const pptResultRequest=req.url==='/api/ppt-workspace-result';
    const pptRequest=pptResultRequest||/^\/api\/ppt-(workspace-update|workspace-status|workspace-poll|document-open|document-thumbnails|equation-activate)$/.test(req.url);
    const ribbonRequest=/^\/api\/ribbon-(create|number|chapter)$/.test(req.url);
    const reloadFonts=req.url==='/api/reload-fonts';
    const ocrRequest=req.url==='/api/ocr/recognize';
    if(!nativeRequest&&!pptRequest&&!ribbonRequest&&!reloadFonts&&!ocrRequest){res.writeHead(404);return res.end();}
    if(!ocrRequest&&currentPort!==37952)throw Error('原生 Word 服务只在本机 37952 端口提供');
    // IncomingMessage closes on normal body completion, even for a live poll.
    const controller=ocrRequest||req.url==='/api/native-poll'?new AbortController():null;
    if(controller)res.once('close',()=>{if(!res.writableEnded)controller.abort();});
    const limit=ocrRequest?JSON_BYTES:reloadFonts?1024:catalogueRequest?MAX_CATALOGUE_REQUEST_BYTES:pptResultRequest?96_000_000:(nativeRequest||pptRequest)?48_000_000:30_000_000;
    let chunks=[],size=0;for await(const c of req){size+=c.length;if(size>limit)throw Error('请求过大');chunks.push(c);}
    let body;
    try{body=JSON.parse(Buffer.concat(chunks).toString());}
    catch(error){if(!ocrRequest)throw error;throw Error('无效的 JSON 请求');}
    let result;
    try{result=await operation(req.url.replace(/^\/api\//,''),body,{signal:controller?.signal});}
    catch(error){
     if(controller?.signal.aborted)return;
     // Only a retryable insertion open may replay this POST. Keep validation
     // failures distinct from temporary worker or session pressure.
     if(req.url==='/api/native-insert-open'&&body?.host!=='powerpoint'&&error.code==='NATIVE_BUSY')error.statusCode=503;
     if(nativeRequest||pptRequest)trace({stage:pptRequest?'ppt':'native',operation:req.url,state:'rejected',status:error.statusCode||400});
     throw error;
    }
    if(res.destroyed)return;
    if(!ocrRequest)trace({stage:reloadFonts?'fonts':pptRequest?'ppt':nativeRequest?'native':'ribbon',operation:req.url,state:result.state||'opened'});
    res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'});return res.end(JSON.stringify(result));
   }
   if(req.method!=='GET'){res.writeHead(405);return res.end();}
   const pathname=new URL(req.url,origin).pathname;
   if(pathname==='/api/ocr/providers'){
    if(req.headers.origin&&req.headers.origin!==origin){res.writeHead(403);return res.end();}
    const result=await operation('ocr/providers');
    res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'});return res.end(JSON.stringify(result));
   }
   if(pathname==='/api/health'){res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'});return res.end(JSON.stringify({app:'Equation Lab',version:APP_VERSION}));}
   res.writeHead(404);return res.end();
  }catch(e){if(res.destroyed)return;res.writeHead(e.statusCode||400,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify({error:e.message}));}
 };
 // On Node 24 the HTTP ESM namespace also initializes Undici. A listener
 // needs only createServer. Leave the client stack for outbound requests.
 const {createServer}=createRequire(import.meta.url)('node:http');
 server=createServer(handler);
 return server;
}

if(await isMainModule(import.meta.url)) {
 const port=Number(process.env.EQUATIONLAB_NATIVE_PORT||37952);
 localServer({port}).listen(port,'127.0.0.1',()=>console.log(`Equation Lab native Word service: http://localhost:${port}`));
}

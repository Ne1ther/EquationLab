import {open} from 'node:fs/promises';
import {constants} from 'node:fs';

export const DOCX_BYTES=128*1024*1024;
export const JSON_BYTES=16*1024*1024;

// Inspect the opened descriptor, then read only its declared bytes. A path
// swap or a growing input cannot turn a checked read into an unbounded one.
export async function readBoundedFile(path,maxBytes,message,{noFollow=false}={}){
 const handle=await open(path,constants.O_RDONLY|constants.O_NONBLOCK|(noFollow?constants.O_NOFOLLOW:0));
 try{
  const info=await handle.stat();
  if(!info.isFile())throw Error('Office input must be a regular file');
  const {size}=info;
  if(!Number.isSafeInteger(size)||size>maxBytes)throw Error(message);
  const bytes=Buffer.allocUnsafe(size);
  let offset=0;
  while(offset<size){
   const {bytesRead}=await handle.read(bytes,offset,Math.min(1024*1024,size-offset),offset);
   if(!bytesRead)throw Error('Input changed while reading');
   offset+=bytesRead;
  }
  if((await handle.stat()).size!==size)throw Error('Input changed while reading');
  return bytes;
 }finally{await handle.close();}
}
export const readDocxFile=(path,options)=>readBoundedFile(path,DOCX_BYTES,'DOCX input exceeds 128 MiB',options);

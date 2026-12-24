import {crc32} from 'node:zlib';

// Process-local preview data. Charge the key, a map entry and the caller's
// upper estimate of the retained value (including any backing storage).
export class ByteCache {
 #entries=new Map();
 #bytes=0;
 constructor(maxEntries,maxBytes){
  if(![maxEntries,maxBytes].every(n=>Number.isSafeInteger(n)&&n>=0))throw Error('Invalid cache limit');
  this.maxEntries=maxEntries;
  this.maxBytes=maxBytes;
 }
 get bytes(){return this.#bytes;}
 get size(){return this.#entries.size;}
 clear(){this.#entries.clear();this.#bytes=0;}
 has(key){return this.#entries.has(key);}
 peek(key){return this.#entries.get(key)?.value;}
 get(key){
  const entry=this.#entries.get(key);
  if(!entry)return;
  this.#entries.delete(key);
  this.#entries.set(entry.key,entry);
  return entry.value;
 }
 delete(key){
  const entry=this.#entries.get(key);
  if(!entry)return false;
  this.#bytes-=entry.bytes;
  return this.#entries.delete(key);
 }
 set(key,value,valueBytes){
  if(!Number.isSafeInteger(valueBytes)||valueBytes<0)throw Error('Invalid cache cost');
  const bytes=192+(typeof key==='string'?2*key.length:0)+valueBytes;
  this.delete(key);
  if(!this.maxEntries||bytes>this.maxBytes)return false;
  while(this.size>=this.maxEntries||this.#bytes+bytes>this.maxBytes)this.delete(this.#entries.keys().next().value);
  this.#entries.set(key,{key,value,bytes});
  this.#bytes+=bytes;
  return true;
 }
}

// These pixels fill an OOXML relationship in the private edit source.
// Older staged sources used opaque black, while new ones use zero alpha.
const legacyPlaceholder='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
export const wordSessionPlaceholder='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADUlEQVQImWNgYGBgAAAABQABh6FO1AAAAABJRU5ErkJggg==';
const placeholders=[legacyPlaceholder,wordSessionPlaceholder].map(value=>Buffer.from(value,'base64'));
const pngSignature=Buffer.from('89504e470d0a1a0a','hex');
const jpegSignature=Buffer.from('ffd8ff','hex');
const gifSignatures=['GIF87a','GIF89a'].map(value=>Buffer.from(value,'ascii'));
export const maxStoredPreviewBytes=16*1024*1024;

export function pngPreviewDimensions(bytes){
 if(!Buffer.isBuffer(bytes)||bytes.length<33||!bytes.subarray(0,8).equals(pngSignature)||
    bytes.readUInt32BE(8)!==13||bytes.toString('ascii',12,16)!=='IHDR')return null;
 const width=bytes.readUInt32BE(16),height=bytes.readUInt32BE(20);
 return width>0&&height>0&&width*height<=32_000_000?{width,height}:null;
}

export function storedPreviewType(path){
 const ext=/\.(png|gif|jpe?g)$/i.exec(path??'')?.[1].toLowerCase();
 if(ext==='jpg'||ext==='jpeg')return 'jpeg';
 return ext==='png'||ext==='gif'?ext:null;
}

export function isStoredPreviewCandidate(bytes,type){
 if(bytes.length>maxStoredPreviewBytes||placeholders.some(placeholder=>bytes.equals(placeholder)))return false;
 if(type==='jpeg')return bytes.subarray(0,3).equals(jpegSignature);
 if(type==='gif')return gifSignatures.some(signature=>bytes.subarray(0,6).equals(signature));
 if(type!=='png'||!pngPreviewDimensions(bytes))return false;
 // ImageIO can tolerate invalid PNG checksums. Confirm complete chunks so
 // a partially decoded image never replaces the missing-preview state.
 for(let at=8;at+12<=bytes.length;){
  const size=bytes.readUInt32BE(at),end=at+8+size;
  if(end+4>bytes.length||crc32(bytes.subarray(at+4,end))!==bytes.readUInt32BE(end))return false;
  if(bytes.toString('ascii',at+4,at+8)==='IEND')return size===0&&end+4===bytes.length;
  at=end+4;
 }
 return false;
}

export function previewDataUrl(bytes,type='png'){
 return `data:image/${type};base64,${bytes.toString('base64')}`;
}

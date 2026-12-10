import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import {ribbonArtwork,ribbonSvg} from './icon-artwork.mjs';

const directory=path.join(import.meta.dirname,'icons');
await fs.mkdir(path.join(directory,'svg'),{recursive:true});
for(const name of Object.keys(ribbonArtwork)){
 await fs.writeFile(path.join(directory,'svg',name+'.svg'),ribbonSvg(name));
 for(const size of [16,32,80]){
  // 80 px large Ribbon buttons use the 1.75 stroke export; 16/32 px use stroke 2 for crispness.
  await sharp(Buffer.from(ribbonSvg(name,{large:size===80})),{density:96*size/24})
   .resize(size,size).png().toFile(path.join(directory,`${name}-${size}.png`));
 }
}
console.log(JSON.stringify({icons:Object.keys(ribbonArtwork).length,sizes:[16,32,80],fontIndependent:true}));

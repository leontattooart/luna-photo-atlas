'use strict';
// Optional bounded local difference hash. Similarity is only a ranking
// signal, never license/identity clearance or an automatic hard exclusion.
// A missing decoder or invalid preview cannot interrupt the image pipeline.
const {spawnSync}=require('node:child_process');
const MAX_BYTES=3*1024*1024;
function fromPixels(gray){
 if(!Buffer.isBuffer(gray)||gray.length!==72)return null;
 let v=0n;
 for(let y=0;y<8;y++)for(let x=0;x<8;x++)
  v=(v<<1n)|BigInt(gray[y*9+x]>gray[y*9+x+1]);
 return v.toString(16).padStart(16,'0');
}
function distance(a,b){
 if(!/^[a-f0-9]{16}$/u.test(a||'')||! /^[a-f0-9]{16}$/u.test(b||''))return Infinity;
 let v=BigInt('0x'+a)^BigInt('0x'+b),n=0;while(v){v&=v-1n;n++;}return n;
}
let decoder;
function fingerprint(bytes,mime,{spawn=spawnSync}={}){
 if(!Buffer.isBuffer(bytes)||bytes.length>MAX_BYTES||bytes.length<128)return null;
 const coder={'image/jpeg':'jpeg','image/png':'png','image/webp':'webp'}[mime];
 if(!coder)return null;
 if(decoder===false)return null;
 for(const bin of decoder?[decoder]:['magick','convert']){
  try{
   const result=spawn(bin,['-limit','memory','64MiB','-limit','map','64MiB','-limit','disk','0',
    '-limit','width','4096','-limit','height','4096','-limit','time','2',
    coder+':-','-auto-orient','-colorspace','Gray','-resize','9x8!','-depth','8','gray:-'],
    {input:bytes,timeout:2500,maxBuffer:4096,windowsHide:true,env:{PATH:process.env.PATH||'/usr/bin:/bin',LANG:'C'}});
   if(result.error?.code==='ENOENT')continue;
   decoder=bin;
   return result.status===0?fromPixels(result.stdout):null;
  }catch{return null;}
 }
 decoder=false;return null;
}
function similar(a,b){
 const ratio=x=>Number(x.width)/Number(x.height);
 const ar=ratio(a),br=ratio(b);
 if(!Number.isFinite(ar)||!Number.isFinite(br)||Math.abs(Math.log(ar/br))>.18)return false;
 return distance(a.local_visual_dhash,b.local_visual_dhash)<=5;
}
module.exports={fingerprint,fromPixels,distance,similar};

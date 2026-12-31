'use strict';
// Large photo atlases (Japan 2026-12-31: over 512 MB) cannot pass through one
// JavaScript string, the limit of JSON.stringify and readFileSync(...,'utf8').
// writeAtlas() writes the same JSON with one place and one photo per line;
// readJson() reads any JSON file and, when a file is too large for one string,
// parses that line layout piece by piece. Small files stay plain JSON.parse.
const fs=require('node:fs');
const path=require('node:path');

const ONE_STRING=400*1024*1024;
const LIST_KEYS=['places','photos'];

function writeAtlas(file,value){
 fs.mkdirSync(path.dirname(path.resolve(file)),{recursive:true});
 const fd=fs.openSync(file,'w');
 try{
  const out=s=>fs.writeSync(fd,s);
  const head={},tail={};
  let seenPhotos=false;
  for(const [k,v] of Object.entries(value)){
   if(LIST_KEYS.includes(k)){if(k==='photos')seenPhotos=true;continue;}
   (seenPhotos?tail:head)[k]=v;
  }
  const headText=JSON.stringify(head);
  out((headText==='{}'?'{':headText.slice(0,-1)+',')+'"places":[\n');
  const places=value.places||[];
  places.forEach((p,i)=>out(JSON.stringify(p)+(i<places.length-1?',':'')+'\n'));
  out('],"photos":{\n');
  const ids=Object.keys(value.photos||{});
  ids.forEach((id,i)=>out(JSON.stringify(id)+':'+JSON.stringify(value.photos[id])+(i<ids.length-1?',':'')+'\n'));
  const tailText=JSON.stringify(tail);
  out('}'+(tailText==='{}'?'}':','+tailText.slice(1))+'\n');
 }finally{fs.closeSync(fd);}
}

// Lines of a buffer without building one string of the whole file.
function* lines(buf){
 let start=0;
 while(start<buf.length){
  let end=buf.indexOf(10,start);if(end<0)end=buf.length;
  yield buf.toString('utf8',start,end);start=end+1;
 }
}
const strip=s=>s.endsWith(',')?s.slice(0,-1):s;

function parseLines(buf){
 const it=lines(buf);
 const first=it.next().value||'';
 if(!first.endsWith('"places":['))throw Error('Atlas too large for one string and not in line layout');
 const headText=first.slice(0,-'"places":['.length);
 const out=headText==='{'?{}:JSON.parse(headText.slice(0,-1)+'}');
 out.places=[];out.photos={};
 let mode='places';
 for(const raw of it){
  const line=raw.trimEnd();
  if(!line)continue;
  if(mode==='places'){
   if(line==='],"photos":{'){mode='photos';continue;}
   out.places.push(JSON.parse(strip(line)));continue;
  }
  if(mode==='photos'){
   if(line.startsWith('}')){Object.assign(out,line==='}}'?{}:JSON.parse('{'+line.slice(2)));mode='done';continue;}
   Object.assign(out.photos,JSON.parse('{'+strip(line)+'}'));continue;
  }
  throw Error('Unexpected text after the atlas end');
 }
 if(mode!=='done')throw Error('Atlas file ends early');
 return out;
}

function parseBuffer(buf){
 if(buf.length<ONE_STRING)return JSON.parse(buf.toString('utf8'));
 return parseLines(buf);
}
function readJson(file){return parseBuffer(fs.readFileSync(file));}

module.exports={writeAtlas,readJson,parseBuffer,parseLines,ONE_STRING};

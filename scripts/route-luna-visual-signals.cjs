#!/usr/bin/env node
'use strict';
// FREE local signals for the visual calibration: for every photo the paid
// review already judged, the pinned local model (B12 SigLIP2) scores how well
// it fits the place's motif profile, plus technical image quality. No provider
// call. The paid verdicts (labels) never leave the private repository: the
// export step writes only place profiles and public photo preview addresses.
//
// Private repository (no model needed):
//   node scripts/route-luna-visual-signals.cjs export --archive DIR [--archive DIR] --out signals-input.json
// Any machine with the local model (e.g. the public atlas repository's free runner):
//   node scripts/route-luna-visual-signals.cjs score --input signals-input.json --out signals.json
// Back in the private repository:
//   node scripts/route-luna-visual-calibration.cjs --archive DIR --signals signals.json --out cal.json
const fs=require('node:fs'),path=require('node:path');
const rank=require('./lib/route-luna-local-visual-rank.cjs'),visual=require('./lib/route-luna-visual-input.cjs');
const PHOTO_FIELDS=['id','provider','preview_url','file_sha1'];
// Labels (verdicts, costs) are dropped here on purpose.
function exportInput(archives){
 const rows=require('./route-luna-visual-calibration.cjs').collect(archives),places=new Map();
 for(const r of rows){
  if(!places.has(r.place_key))places.set(r.place_key,{key:r.place_key,profile:r.place_profile,photos:[]});
  const pl=places.get(r.place_key);
  if(!pl.photos.some(p=>p.id===r.id))pl.photos.push(Object.fromEntries(PHOTO_FIELDS.filter(k=>r.record[k]!==undefined||k==='id').map(k=>[k,k==='id'?r.id:r.record[k]])));
 }
 return {schema:1,kind:'luna_visual_signals_input',places:[...places.values()],labels_included:false,publication_allowed:false};
}
function checkInput(input){
 if(input?.kind!=='luna_visual_signals_input'||!Array.isArray(input.places)||input.labels_included!==false)throw Error('Not a label-free signals input');
 for(const p of input.places){
  if(typeof p?.profile?.name!=='string'||!Array.isArray(p.photos))throw Error('Invalid place in signals input');
  for(const x of p.photos)if(Object.keys(x).some(k=>!PHOTO_FIELDS.includes(k)))throw Error('Signals input carries more than public photo fields');
 }
 return input;
}
async function score(input,{runtime=rank.localRuntime(),fetchImpl=fetch,model=rank.modelScores,technical=rank.technicalBatch,log=()=>{}}={}){
 if(!runtime)throw Error('Local image model missing: run scripts/route-luna-install-local-vision.sh first');
 checkInput(input);
 const out={},total=input.places.reduce((s,p)=>s+p.photos.length,0);let n=0;
 for(const place of input.places){
  const prof=rank.profile(place.profile),items=[];
  for(const photo of place.photos){
   const res=await visual.fetchOne(photo,{fetchImpl,timeoutMs:12000});
   if(res.status!=='verified_image_bytes'){out[photo.id]={error:res.status};continue;}
   items.push({id:photo.id,visual_input_data_url:res.input_image_url});
  }
  for(let i=0;i<items.length;i+=8){
   const group=items.slice(i,i+8);
   const sem=model(group,prof,{runtime,timeout:60000})||{},tech=technical(group,{runtime,timeout:20000})||{};
   for(const x of group){const q=tech[x.id]?.quality?.score;
    out[x.id]={...(Number.isFinite(sem[x.id])?{semantic:+sem[x.id].toFixed(4)}:{}),...(Number.isFinite(q)?{quality:+q.toFixed(4)}:{})};}
  }
  n+=place.photos.length;log(n+'/'+total+' photos');
 }
 return out;
}
// Image embeddings (SigLIP2, int8, as in the photo atlas) for the
// reference comparison: photo vs. other photos of the same place. Labels are
// not needed; the comparison is computed in the private repository.
async function embed(input,{runtime=rank.localRuntime(),fetchImpl=fetch,runner=null,log=()=>{}}={}){
 if(!runtime&&!runner)throw Error('Local image model missing: run scripts/route-luna-install-local-vision.sh first');
 checkInput(input);
 const run=runner||require('./lib/route-luna-photo-atlas-vision.cjs').pythonRunner();
 const out={},total=input.places.reduce((s,p)=>s+p.photos.length,0);let n=0;
 for(const place of input.places){
  const images=[];
  for(const photo of place.photos){
   const res=await visual.fetchOne(photo,{fetchImpl,timeoutMs:12000});
   if(res.status!=='verified_image_bytes'){out[photo.id]={error:res.status};continue;}
   images.push({id:photo.id,data:res.input_image_url.split(',')[1]});
  }
  for(let i=0;i<images.length;i+=32){
   const r=await run(images.slice(i,i+32));
   for(const x of r?.results||[])if(typeof x.embedding==='string')out[x.id]={embedding:x.embedding};
  }
  n+=place.photos.length;log(n+'/'+total+' photos');
 }
 return out;
}
// Convenience for a machine that has both the archives and the model.
async function signals(archives,options){return score(exportInput(archives),options);}
function arg(a,f){const i=a.indexOf(f);return i<0?null:a[i+1];}
function write(out,value){fs.mkdirSync(path.dirname(path.resolve(out)),{recursive:true});fs.writeFileSync(out,JSON.stringify(value)+'\n');}
async function main(args){
 const [cmd]=args,out=arg(args,'--out');
 if(!out||!['export','score','embed'].includes(cmd))throw Error('Usage: export --archive DIR [--archive DIR] --out input.json | score|embed --input input.json --out FILE');
 if(cmd==='export'){
  const archives=args.flatMap((a,i)=>a==='--archive'?[args[i+1]]:[]);
  if(!archives.length)throw Error('export needs --archive DIR');
  const input=exportInput(archives);write(out,input);
  console.log(JSON.stringify({places:input.places.length,photos:input.places.reduce((s,p)=>s+p.photos.length,0),labels_included:false}));return;
 }
 const input=JSON.parse(fs.readFileSync(arg(args,'--input'),'utf8'));
 const s=cmd==='embed'?await embed(input,{log:m=>console.error(m)}):await score(input,{log:m=>console.error(m)});write(out,s);
 console.log(JSON.stringify({photos:Object.keys(s).length,done:Object.values(s).filter(x=>Number.isFinite(x.semantic)||typeof x.embedding==='string').length}));
}
if(require.main===module)main(process.argv.slice(2)).catch(e=>{console.error(e.message);process.exit(1);});
module.exports={exportInput,checkInput,score,embed,signals};

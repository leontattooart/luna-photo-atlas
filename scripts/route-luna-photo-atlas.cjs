#!/usr/bin/env node
'use strict';
// L31 photo atlas CLI. FREE: Wikimedia Commons + Wikidata only, no model,
// no paid call, no database write, no publication.
//
//   build   --area <luna-area.json> | --boxes "s,w,n,e;s,w,n,e" --id <area-id> --out <atlas.json> [--max-requests N] [--vision local]
//   preset  <koh-samui|bodensee|muenchen> --out <atlas.json> [--vision local]   (the windows of existing Luna areas)
//   --vision local: free local SigLIP2 pass (B12 model in ROUTE_B12_HOME)
//   --vision-cache FILE: reuse model results of earlier builds (gzip JSON lines)
//   --world-geo DIR: Commons file positions from the extracted world tiles (release world-commons-geo)
//   --world-cats DIR: Commons category contents from the extracted category tiles (release world-commons-cats)
//   --flickr N: Flickr photos via Openverse for at most N places (counted only with a local visual match)
//   --area-word <w> (build --boxes): area words for the Flickr mutual basis
//   replay  --atlas <a.json> [--atlas <b.json>] --archives <dir> [--archives <dir>] --out <report.json>
//   merge   --atlas <part1.json> --atlas <part2.json> ... --out <atlas.json>   (parallel window builds)
//   preset  <name> --part <k>: only window k (one runner per window)
//   summary --atlas <a.json>
const fs=require('node:fs'),path=require('node:path');
const atlasLib=require('./lib/route-luna-photo-atlas.cjs');
function args(list){
 const out={_:[]};
 for(let i=0;i<list.length;i++){
  const a=list[i];
  if(a.startsWith('--')){const k=a.slice(2),v=list[i+1];if(v===undefined||v.startsWith('--'))throw Error('Missing value for '+a);(out[k]=out[k]||[]).push(v);i++;}
  else out._.push(a);
 }
 return out;
}
const one=(o,k,required=true)=>{const v=o[k]?.[0];if(required&&!v)throw Error('Missing --'+k);return v;};
function parseBoxes(text){return String(text).split(';').filter(Boolean).map(b=>b.split(',').map(Number));}
function write(file,value){fs.mkdirSync(path.dirname(path.resolve(file)),{recursive:true});fs.writeFileSync(file,JSON.stringify(value));}
// areaWords: words a Flickr title/tag must contain for the mutual visual basis
// (places without Commons photos), see route-luna-photo-atlas-flickr.cjs.
const MUENCHEN_BOXES=[[48.06,11.36,48.155,11.54],[48.06,11.54,48.155,11.73],[48.155,11.36,48.25,11.54],[48.155,11.54,48.25,11.73]];
function presetBoxes(name){
 if(name==='koh-samui')return {id:'th-koh-samui-photo-atlas',areaWords:['samui','koh samui','ko samui','thailand'],boxes:require('./lib/route-luna-koh-samui.cjs').SUBAREAS.map(s=>[...s.box])};
 if(name==='bodensee')return {id:'de-at-ch-bodensee-photo-atlas',areaWords:['bodensee','lake constance','konstanz','constance','überlingen','meersburg','friedrichshafen','lindau','bregenz','radolfzell','kreuzlingen','romanshorn','rorschach','reichenau','mainau','langenargen','kressbronn','wasserburg','unteruhldingen'],boxes:require('./lib/route-luna-bodensee-regional.cjs').BOXES.map(b=>[...b])};
 // München (user request 2026-12-08): city area in four windows (south/north x west/east).
 if(name==='muenchen')return {id:'de-muenchen-photo-atlas',areaWords:['münchen','muenchen','munich','monaco di baviera','bayern','bavaria'],boxes:MUENCHEN_BOXES.map(b=>[...b])};
 throw Error('Unknown preset (koh-samui, bodensee, muenchen)');
}
// flickr: {maxQueries, areaWords} or null (Openverse, registered client from
// OPENVERSE_CLIENT_ID / OPENVERSE_CLIENT_SECRET when set).
// areaWords also drive the free Commons title search (with or without Flickr).
// --vision-cache FILE: model results of earlier builds (read if present,
// written after the build); unchanged photos skip download and model.
let VISION_CACHE=null;
// --world-geo DIR: extracted world tiles (release world-commons-geo) instead of
// the Commons file geosearch.
let WORLD_GEO=null;
// --world-cats DIR: extracted category tiles (release world-commons-cats)
// instead of the Commons category member requests.
let WORLD_CATS=null;
async function build(boxes,id,out,maxRequests,withVision=false,flickr=null,areaWords=flickr?.areaWords||[]){
 const started=Date.now(),V=require('./lib/route-luna-photo-atlas-vision.cjs');
 const cache=withVision&&VISION_CACHE?V.loadCache(VISION_CACHE):null;
 const vision=withVision?{runner:V.pythonRunner(),cache}:null;
 const fl=flickr?{maxQueries:flickr.maxQueries,areaWords:flickr.areaWords||[],
  pageSize:process.env.OPENVERSE_CLIENT_ID&&process.env.OPENVERSE_CLIENT_SECRET?50:20}:null;
 const atlas=await atlasLib.build({boxes,areaId:id,maxRequests,vision,flickr:fl,areaWords,worldGeo:WORLD_GEO,worldCats:WORLD_CATS,log:m=>console.error('['+Math.round((Date.now()-started)/1000)+'s] '+m)});
 write(out,atlas);
 if(cache){V.saveCache(VISION_CACHE,cache);console.error('vision cache: '+cache.map.size+' photos -> '+VISION_CACHE);}
 console.log(JSON.stringify(atlasLib.summary(atlas),null,1));
 return atlas;
}
// --flickr N: search Flickr (Openverse) for at most N places of this build.
function flickrOpt(o,areaWords){
 const n=one(o,'flickr',false);if(!n)return null;
 const maxQueries=Number(n);if(!Number.isInteger(maxQueries)||maxQueries<1)throw Error('--flickr needs a positive number of places');
 return {maxQueries,areaWords};
}
async function main(argv){
 const [cmd,...rest]=argv,o=args(rest);
 VISION_CACHE=one(o,'vision-cache',false)||null;
 WORLD_GEO=one(o,'world-geo',false)||null;
 if(WORLD_GEO&&!(fs.existsSync(WORLD_GEO)&&fs.readdirSync(WORLD_GEO).some(f=>/^world-geo-.*\.tsv\.gz$/u.test(f))))throw Error('--world-geo needs the extracted world tiles (world-geo-*.tsv.gz)');
 WORLD_CATS=one(o,'world-cats',false)||null;
 if(WORLD_CATS&&!(fs.existsSync(WORLD_CATS)&&fs.readdirSync(WORLD_CATS).some(f=>/^world-cats-.*\.tsv\.gz$/u.test(f))))throw Error('--world-cats needs the extracted category tiles (world-cats-*.tsv.gz)');
 if(cmd==='build'){
  const max=Number(one(o,'max-requests',false)||8000);
  if(o.area){const area=JSON.parse(fs.readFileSync(one(o,'area'),'utf8'));
    const words=[area.destination,area.city,area.region,area.country_name].filter(x=>typeof x==='string'&&x.trim().length>=4).map(x=>x.toLowerCase());
   return build([...area.boxes,...(area.expansion_boxes||[])],one(o,'id',false)||String(area.area_id).toLowerCase(),one(o,'out'),max,one(o,'vision',false)==='local',flickrOpt(o,words),words);}
  return build(parseBoxes(one(o,'boxes')),one(o,'id'),one(o,'out'),max,one(o,'vision',false)==='local',flickrOpt(o,(o['area-word']||[]).map(x=>x.toLowerCase())),(o['area-word']||[]).map(x=>x.toLowerCase()));
 }
 if(cmd==='merge'){
  const parts=(o.atlas||[]).map(f=>JSON.parse(fs.readFileSync(f,'utf8')));
  const merged=atlasLib.merge(parts,{areaId:one(o,'id',false)||undefined});
  write(one(o,'out'),merged);console.log(JSON.stringify(atlasLib.summary(merged),null,1));return merged;
 }
 // --part k (1-based): build only the k-th window of the preset (parallel runners).
 if(cmd==='preset'&&o.part){const p=presetBoxes(o._[0]),k=Number(one(o,'part'));
  if(!Number.isInteger(k)||k<1||k>p.boxes.length)throw Error('--part must be 1..'+p.boxes.length);
  return build([p.boxes[k-1]],p.id,one(o,'out'),Number(one(o,'max-requests',false)||8000),one(o,'vision',false)==='local',flickrOpt(o,p.areaWords),p.areaWords);}
 if(cmd==='preset'){const p=presetBoxes(o._[0]);return build(p.boxes,p.id,one(o,'out'),Number(one(o,'max-requests',false)||8000),one(o,'vision',false)==='local',flickrOpt(o,p.areaWords),p.areaWords);}
 if(cmd==='replay'){
  const replay=require('./lib/route-luna-photo-atlas-replay.cjs');
  const atlases=(o.atlas||[]).map(f=>JSON.parse(fs.readFileSync(f,'utf8')));
  if(!atlases.length||!o.archives)throw Error('replay needs --atlas and --archives');
  const r=replay.report(atlases,o.archives);
  write(one(o,'out'),r);
  console.log(JSON.stringify({verdict:r.verdict,places:r.places,criteria:Object.fromEntries(Object.entries(r.criteria_results).map(([k,v])=>[k,{pass:v.pass,value:v.value,detail:v.detail}]))},null,1));
  return r;
 }
 if(cmd==='summary'){console.log(JSON.stringify(atlasLib.summary(JSON.parse(fs.readFileSync(one(o,'atlas'),'utf8'))),null,1));return null;}
 throw Error('Usage: build | preset | replay | summary (see header)');
}
module.exports={main,parseBoxes,presetBoxes};
if(require.main===module)main(process.argv.slice(2)).catch(e=>{console.error(e.stack||e);process.exitCode=1;});

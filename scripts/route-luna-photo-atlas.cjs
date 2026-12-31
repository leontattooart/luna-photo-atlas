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
//   slim    --atlas <a.json> --out <b.json>   (published atlas: no embeddings, no photo without a place)
//   flickr-fill --atlas <merged.json | part1.json --atlas part2.json ...> [--id <area-id>] --order <order.json> --out <atlas.json> [--max-places N] [--vision local]
//                                            (L52: Flickr for places still lacking photos, small destinations first)
//   order-parts <order.json>                 (L43 country order from the Luna repo: one build part per grid cell)
//   order <order.json> --part <city>.<k> --out <atlas.json>   (build one cell of one destination)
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
const LJ=require('./lib/route-luna-large-json.cjs');
// An atlas is written with one place and one photo per line: a country atlas can
// exceed the 512 MB limit of one JavaScript string (Japan 2026-12-31).
function write(file,value){
 if(Array.isArray(value?.places)&&value.photos&&typeof value.photos==='object')return LJ.writeAtlas(file,value);
 fs.mkdirSync(path.dirname(path.resolve(file)),{recursive:true});fs.writeFileSync(file,JSON.stringify(value));
}
const readAtlas=f=>LJ.readJson(f);
// The published atlas keeps what Luna reads: no image embeddings (only the atlas
// build compares them) and no photo that no place links to.
function slim(atlas){
 const used=new Set();for(const p of atlas.places)for(const l of p.links||[])used.add(l.id);
 const photos={};let dropped=0,embeddings=0;
 for(const [id,rec] of Object.entries(atlas.photos)){
  if(!used.has(id)){dropped++;continue;}
  if(rec?.atlas_visual?.embedding!==undefined){const {embedding,...v}=rec.atlas_visual;photos[id]={...rec,atlas_visual:v};embeddings++;}
  else photos[id]=rec;
 }
 atlas.photos=photos;atlas.slim={photos_without_place:dropped,embeddings_removed:embeddings};
 return atlas;
}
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
// L43 country order (written by the Luna repo's route-luna-country-campaign.cjs order):
// every destination box is cut into cells of at most CELL_KM side, one runner each.
const CELL_KM=12; // 2026-12-13: 20 km cells of dense cities hit the 300-minute job limit (Hong Kong Island)
function readOrder(file){
 const o=JSON.parse(fs.readFileSync(file,'utf8'));
 if(o?.kind!=='luna_country_order'||!/^[a-z]{2}-\d{1,5}$/u.test(String(o.id))||!Array.isArray(o.cities)||!o.cities.length)throw Error('Not a Luna country order');
 for(const c of o.cities)if(!/^[a-z0-9-]{1,40}$/u.test(String(c.key))||!Array.isArray(c.boxes)||!c.boxes.length||!Array.isArray(c.area_words))throw Error('Bad destination in order: '+c.key);
 return o;
}
function orderCells(ord){
 const out=[];
 for(const c of ord.cities){let k=0;
  for(const [s,w,n,e] of c.boxes){
   const hKm=(n-s)*111.32,wKm=(e-w)*111.32*Math.cos((s+n)/2*Math.PI/180);
   const rows=Math.max(1,Math.ceil(hKm/CELL_KM)),cols=Math.max(1,Math.ceil(wKm/CELL_KM));
   for(let i=0;i<rows;i++)for(let j=0;j<cols;j++){k++;
    const r4=x=>Math.round(x*1e4)/1e4;
    out.push({part:c.key+'.'+k,city:c,box:[r4(s+(n-s)*i/rows),r4(w+(e-w)*j/cols),r4(s+(n-s)*(i+1)/rows),r4(w+(e-w)*(j+1)/cols)]});}
  }}
 return out;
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
  const parts=(o.atlas||[]).map(readAtlas);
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
  const atlases=(o.atlas||[]).map(readAtlas);
  if(!atlases.length||!o.archives)throw Error('replay needs --atlas and --archives');
  const r=replay.report(atlases,o.archives);
  write(one(o,'out'),r);
  console.log(JSON.stringify({verdict:r.verdict,places:r.places,criteria:Object.fromEntries(Object.entries(r.criteria_results).map(([k,v])=>[k,{pass:v.pass,value:v.value,detail:v.detail}]))},null,1));
  return r;
 }
 if(cmd==='order-parts'){const parts=orderCells(readOrder(o._[0])).map(c=>({preset:'order',part:c.part}));console.log(JSON.stringify(parts));return parts;}
 if(cmd==='order'){const ord=readOrder(o._[0]),cell=orderCells(ord).find(c=>c.part===one(o,'part'));if(!cell)throw Error('Unknown --part '+one(o,'part'));
  return build([cell.box],ord.id+'-'+cell.city.key,one(o,'out'),Number(one(o,'max-requests',false)||8000),one(o,'vision',false)==='local',flickrOpt(o,cell.city.area_words),cell.city.area_words);}
 // L52: Flickr fill of a merged country atlas (once, serially, small destinations first).
 if(cmd==='flickr-fill'){
  const FF=require('./lib/route-luna-photo-atlas-flickr-fill.cjs'),F=require('./lib/route-luna-photo-atlas-flickr.cjs');
  // Several --atlas parts are merged here, in memory, instead of through one big file.
  const files=o.atlas||[];if(!files.length)throw Error('flickr-fill needs --atlas');
  const atlas=files.length===1?readAtlas(files[0]):atlasLib.merge(files.map(readAtlas),{areaId:one(o,'id',false)||undefined}),ord=readOrder(one(o,'order'));
  const max=Number(one(o,'max-places',false)||FF.DEFAULT_MAX_PLACES);
  if(!Number.isInteger(max)||max<1||max>20000)throw Error('--max-places must be 1..20000');
  const started=Date.now(),log=m=>console.error('['+Math.round((Date.now()-started)/1000)+'s] '+m);
  const runner=one(o,'vision',false)==='local'?require('./lib/route-luna-photo-atlas-vision.cjs').pythonRunner():null;
  const pageSize=process.env.OPENVERSE_CLIENT_ID&&process.env.OPENVERSE_CLIENT_SECRET?50:20;
  const sum=await FF.fill(atlas,ord.cities,{get:F.makeGetter({log}).get,runner,maxPlaces:max,log,pageSize});
  write(one(o,'out'),atlas);console.log(JSON.stringify(sum,null,1));return sum;
 }
 if(cmd==='summary'){console.log(JSON.stringify(atlasLib.summary(readAtlas(one(o,'atlas'))),null,1));return null;}
 if(cmd==='slim'){const atlas=slim(readAtlas(one(o,'atlas')));if(atlas.schema!==1||atlas.publication_allowed!==false)throw Error('Not a photo atlas');write(one(o,'out'),atlas);
  console.log(JSON.stringify({...atlas.slim,places:atlas.places.length,photos:Object.keys(atlas.photos).length,bytes:fs.statSync(one(o,'out')).size}));return atlas.slim;}
 throw Error('Usage: build | preset | replay | summary (see header)');
}
module.exports={main,parseBoxes,presetBoxes,orderCells,slim};
if(require.main===module)main(process.argv.slice(2)).catch(e=>{console.error(e.stack||e);process.exitCode=1;});

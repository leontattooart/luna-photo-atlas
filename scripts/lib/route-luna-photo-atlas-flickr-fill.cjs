'use strict';
// L52 Flickr fill (user decision 2026-12-28): small places and islands first.
//
// Vietnam atlas vn-400 (245 windows built at once): 8,113 Flickr searches were
// planned, 1,940 ran. The parallel windows ran into the Openverse rate limit
// and 177 of them stopped when their wait budget was spent, so most places
// without Commons photos were never searched on Flickr.
//
// This pass runs ONCE after the merge, on one runner, serially and patiently:
//  - only visitor places that still lack photos (tier none/thin) and have no
//    Flickr link yet; never towns or areas (a town name matches anything)
//  - destinations with few photo-ready places first, big cities last, and
//    within a destination the best-known places first (round robin, so every
//    small destination gets its turn before the wait budget can end the pass)
//  - each destination's own area words (the mutual Flickr basis)
// The same Flickr rules as the build hold unchanged (licence, author, size,
// name in title/tags; counted only with a local visual match). Free: Openverse
// and the local model only. The paid Luna visual review still decides.
const F=require('./route-luna-photo-atlas-flickr.cjs');
const V=require('./route-luna-photo-atlas-vision.cjs');
const atlasLib=require('./route-luna-photo-atlas.cjs');
const VERSION='LUNA_ATLAS_FLICKR_FILL_V1';
const BIG_CITY_READY=40,DEFAULT_MAX_PLACES=1500;
const GOOD=new Set([atlasLib.TIERS.RICH,atlasLib.TIERS.SUFFICIENT]);
const NEEDS=new Set(['none','thin']);
// A merged country atlas holds more windows than one build may (verify()
// limits a build to 64): only the format is checked here.
function checkAtlas(a){
 if(a?.schema!==1||a.version!==atlasLib.VERSION||!Array.isArray(a.places)||typeof a.photos!=='object'||a.publication_allowed!==false||!Array.isArray(a.boxes))
  throw Error('Invalid photo atlas');
}
// Wikidata types that are no visitor place (Vietnam atlas: communes, wards,
// townships, districts, dioceses, offices, lodging, ports, air bases, schools,
// stadiums, canals, battles, border crossings). A Flickr search for them returns photos of anything.
const NOT_VISITOR=new Set(['Q2389082','Q687188','Q1070942','Q2582669','Q12357832','Q3146899','Q665487','Q10823547',
 'Q654772','Q2460422','Q27686','Q63099748','Q695850','Q1248784','Q44782','Q3918','Q483110','Q12284','Q3914','Q9842',
 'Q178561','Q114350932','Q645883','Q757292']); // battles, military operations, border crossings

const inside=(p,b)=>p.latitude>=b[0]&&p.latitude<=b[2]&&p.longitude>=b[1]&&p.longitude<=b[3];
function cityOf(p,cities){return cities.find(c=>(c.boxes||[]).some(b=>inside(p,b)))||null;}
const fame=p=>(p.sitelinks||0)+(p.wikivoyage?10:0)+(p.heritage?5:0)+(p.footprint?1:0);
// Pure: which places are searched, in which order.
function plan(places,cities,{maxPlaces=DEFAULT_MAX_PLACES}={}){
 const ready=new Map(cities.map(c=>[c.key,0])),groups=new Map(cities.map(c=>[c.key,[]]));
 for(const p of places){
  const c=cityOf(p,cities);if(!c)continue;
  if(GOOD.has(p.tier))ready.set(c.key,ready.get(c.key)+1);
  if(['settlement','area'].includes(p.kind)||String(p.label||'').trim().length<4||!NEEDS.has(p.tier))continue;
  if((p.links||[]).some(l=>l.link===F.LINK)||(p.types||[]).some(t=>NOT_VISITOR.has(t)))continue;
  groups.get(c.key).push(p);
 }
 for(const g of groups.values())g.sort((a,b)=>fame(b)-fame(a)||a.atlas_place_id.localeCompare(b.atlas_place_id));
 const order=[...cities].sort((a,b)=>(ready.get(a.key)>=BIG_CITY_READY)-(ready.get(b.key)>=BIG_CITY_READY)||ready.get(a.key)-ready.get(b.key)||a.key.localeCompare(b.key));
 const small=order.filter(c=>ready.get(c.key)<BIG_CITY_READY),big=order.filter(c=>ready.get(c.key)>=BIG_CITY_READY);
 const out=[];
 for(const tier of [small,big]){
  const queues=tier.map(c=>({c,q:[...groups.get(c.key)]}));
  while(out.length<maxPlaces&&queues.some(x=>x.q.length))
   for(const x of queues){if(x.q.length&&out.length<maxPlaces)out.push({place:x.q.shift(),city:x.c});}
 }
 return {todo:out,ready:Object.fromEntries(ready)};
}

// Searches Flickr for the planned places, embeds the new photos with the
// local model and re-scores the touched places. Changes atlas in place.
async function fill(atlas,cities,{get,runner=null,fetchThumbsImpl=V.fetchThumbs,maxPlaces=DEFAULT_MAX_PLACES,log=()=>{},now=()=>new Date().toISOString(),pageSize=20}={}){
 checkAtlas(atlas);
 const {todo,ready}=plan(atlas.places,cities,{maxPlaces});
 const before=new Set(Object.keys(atlas.photos));
 const summary={policy:VERSION,planned:todo.length,queried:0,failed:0,places_with_flickr:0,photos:0,area_named:0,per_city:{}};
 const touched=[];
 for(const {place,city} of todo){
  const r=await F.apply([place],atlas.photos,{get,maxQueries:1,areaWords:city.area_words||[],stubOf:atlasLib.stubOf,termsOf:p=>atlasLib.searchTerms(p),now,pageSize});
  summary.queried+=r.queried;summary.failed+=r.failed;summary.photos+=r.photos;summary.area_named+=r.area_named;
  const pc=summary.per_city[city.key]||(summary.per_city[city.key]={searched:0,places_with_flickr:0,photos:0,ready_before:ready[city.key]});
  pc.searched++;pc.photos+=r.photos;
  if(r.places_with_flickr){summary.places_with_flickr++;pc.places_with_flickr++;touched.push(place);}
  if(r.stopped==='wait_budget'){summary.stopped='wait_budget';break;}
  if(summary.failed>=25&&summary.failed>summary.queried){summary.stopped='too_many_failures';break;}
  if(summary.queried&&summary.queried%100===0)log('   flickr fill '+summary.queried+'/'+todo.length+' searches, '+summary.photos+' photos');
 }
 const fresh=Object.keys(atlas.photos).filter(id=>!before.has(id));
 summary.vision=null;
 if(runner&&touched.length){
  const ids=fresh.filter(id=>atlas.photos[id]?.preview_url),results=[];let thumbErrors=0;
  for(let i=0;i<ids.length;i+=192){
   const {images,errors}=await fetchThumbsImpl(ids.slice(i,i+192),atlas.photos,{log});thumbErrors+=errors.length;
   if(images.length){const r=await runner(images);results.push(...(r.results||[]));}
   log('   flickr fill embedded '+results.length+'/'+ids.length);
  }
  summary.vision={...V.reanalyse(atlas.places,atlas.photos,results,touched),thumbnail_errors:thumbErrors};
 }
 const byId=new Map(touched.map(p=>[p.atlas_place_id,p]));
 let gained=0;
 atlas.places=atlas.places.map(p=>{
  if(!byId.has(p.atlas_place_id))return p;
  const s=atlasLib.scorePlace(p,atlas.photos);
  if(GOOD.has(s.tier)&&!GOOD.has(p.tier))gained++;
  if(GOOD.has(s.tier)&&!GOOD.has(p.tier)){const c=cityOf(s,cities);if(c)summary.per_city[c.key].photo_ready_gained=(summary.per_city[c.key].photo_ready_gained||0)+1;}
  return s;
 }).sort((a,b)=>(b.strong_photos+b.visual_matches)-(a.strong_photos+a.visual_matches)||a.atlas_place_id.localeCompare(b.atlas_place_id));
 summary.photo_ready_gained=gained;
 atlas.flickr_fill=summary;
 atlas.stats={...atlas.stats,photos:Object.keys(atlas.photos).length,flickr_photos:Object.values(atlas.photos).filter(x=>x.provider==='openverse_flickr').length,
  tiers:Object.fromEntries(Object.values(atlasLib.TIERS).map(t=>[t,atlas.places.filter(p=>p.tier===t).length]))};
 checkAtlas(atlas);
 return summary;
}
module.exports={checkAtlas,NOT_VISITOR,VERSION,BIG_CITY_READY,DEFAULT_MAX_PLACES,cityOf,plan,fill};

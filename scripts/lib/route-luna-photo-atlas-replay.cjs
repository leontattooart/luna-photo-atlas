'use strict';
// L31 offline proof: replays finished paid Luna archives against photo
// atlases. Free and read-only: no model, no network, no write into archives.
// The acceptance criteria are fixed HERE, before any atlas result is seen
// (docs/ROUTE_LUNA_L31_PHOTO_ATLAS_PLAN.md, section "Offline-Nachweis").
const fs=require('node:fs'),path=require('node:path');
const atlasLib=require('./route-luna-photo-atlas.cjs');
const CRITERIA=Object.freeze({
 K1_premium_places_found_min_share:1.0,     // every former premium place has an atlas place, tier >= sufficient
 K2_accepted_commons_photos_in_atlas_min_share:0.7,
 K3_reviewed_atlas_photos_identity_min_share:0.6,K3_min_sample:10,
 K4_photo_multiplier_min:2.0,               // median atlas strong photos / median old strong candidates (matched places)
 K7_accepted_photos_flagged_junk_max_share:0.05, // local visual pass must not drop photos the paid review accepted
 K6_atlas_complete:true
});
const readJson=f=>JSON.parse(fs.readFileSync(f,'utf8'));
function placeDirs(root){
 const out=[];
 const walk=(dir,depth)=>{
  if(depth>6)return;
  for(const e of fs.readdirSync(dir,{withFileTypes:true})){
   if(!e.isDirectory())continue;
   const d=path.join(dir,e.name);
   if(fs.existsSync(path.join(d,'pool.json'))&&fs.existsSync(path.join(d,'place-result.json')))out.push(d);
   else walk(d,depth+1);
  }
 };
 walk(root,0);
 return out.sort();
}
function archivePlace(dir){
 const pool=readJson(path.join(dir,'pool.json')),result=readJson(path.join(dir,'place-result.json'));
 const c=pool.candidates?.[0]||{};
 const candidates=new Map();
 const media=path.join(dir,'media-batch-01.json');
 if(fs.existsSync(media))for(const r of readJson(media).reports||[])for(const k of ['photo_candidates','alternatives'])
  for(const p of r[k]||[])if(p?.id&&!candidates.has(p.id))candidates.set(p.id,p);
 const reviewed=new Map();let reviewUsd=0;
 const calls=path.join(dir,'paid-calls.json');
 if(fs.existsSync(calls))for(const e of Object.values(readJson(calls).entries||{})){
  const photos=e?.response?.output?.photos;
  if(!Array.isArray(photos)||!['visual_review','visual_deep_review'].includes(e.kind))continue;
  reviewUsd+=Number(e.cost_usd)||0;
  for(const p of photos)if(p?.id){const old=reviewed.get(p.id);reviewed.set(p.id,Boolean(old)||p.identity_likely===true);}
 }
 const oldStrong=[...candidates.values()].filter(p=>p.provider==='wikimedia_commons'&&atlasLib.strongRecord(p)&&
  ['name_match_requires_visual_review','wikidata_associated_photo_requires_visual_review'].includes(p.identity_status)).length;
 return {dir,name:c.name,candidate:c,status:result.status,premium:result.status==='ready_for_import',
  candidates,reviewed,review_usd:reviewUsd,old_strong_candidates:oldStrong};
}
function evaluate(place,atlases){
 let best=null;
 for(const a of atlases){
  const served=atlasLib.photosForCandidate(a,place.candidate,{max:1000});
  if(served.match&&(!best||served.match.name_score>best.match.name_score||served.match.name_score===best.match.name_score&&served.match.strong_photos>best.match.strong_photos))
   best={...served,area_id:a.area_id};
 }
 const ids=new Set((best?.photos||[]).map(p=>p.id));
 const accepted=[...place.reviewed].filter(([id,ok])=>ok&&id.startsWith('commons:')).map(([id])=>id);
 const reviewedInAtlas=[...place.reviewed].filter(([id])=>ids.has(id));
 const strong=(best?.photos||[]).filter(p=>p.identity_status!=='anchor_requires_visual_review'&&atlasLib.strongRecord(p));
 const atlas=atlases.find(a=>a.area_id===best?.area_id);
 const acceptedInAtlas=accepted.filter(id=>atlas?.photos?.[id]);
 return {name:place.name,status:place.status,premium:place.premium,archive:path.basename(path.dirname(path.dirname(place.dir)))+'/'+path.basename(place.dir),
  atlas_area:best?.area_id||null,atlas_place:best?.match?.label||null,atlas_place_id:best?.match?.atlas_place_id||null,
  name_score:best?.match?.name_score??null,distance_km:best?.match?.distance_km??null,tier:best?.match?.tier||'no_match',
  atlas_strong_photos:strong.length,atlas_visual_matches:(best?.photos||[]).filter(p=>p.atlas_link==='atlas_geo_pool'||p.atlas_local_visual?.visual_match===true).length,
  atlas_served_photos:(best?.photos||[]).length,
  atlas_flickr_photos:(best?.photos||[]).filter(p=>p.provider==='openverse_flickr').length,
  accepted_in_atlas_flagged_junk:acceptedInAtlas.filter(id=>atlas.photos[id].atlas_visual?.junk===true||atlas.photos[id].atlas_visual?.near_duplicate_of).length,accepted_in_atlas_any_link:acceptedInAtlas.length,
  old_strong_candidates:place.old_strong_candidates,old_candidates_total:place.candidates.size,
  new_photos_not_in_archive:strong.filter(p=>!place.candidates.has(p.id)).length,
  accepted_commons_photos:accepted.length,accepted_found_in_atlas:accepted.filter(id=>ids.has(id)).length,
  reviewed_atlas_photos:reviewedInAtlas.length,reviewed_atlas_photos_identity_ok:reviewedInAtlas.filter(([,ok])=>ok).length,
  archive_review_usd:+place.review_usd.toFixed(4)};
}
const median=a=>{if(!a.length)return 0;const s=[...a].sort((x,y)=>x-y),m=s.length>>1;return s.length%2?s[m]:(s[m-1]+s[m])/2;};
function report(atlases,archiveRoots){
 for(const a of atlases)atlasLib.verify(a);
 const rows=archiveRoots.flatMap(placeDirs).map(archivePlace).map(p=>evaluate(p,atlases));
 const premium=rows.filter(r=>r.premium),failed=rows.filter(r=>!r.premium),matched=rows.filter(r=>r.atlas_place);
 const good=r=>['rich','sufficient'].includes(r.tier);
 const acc=rows.reduce((s,r)=>s+r.accepted_commons_photos,0),accIn=rows.reduce((s,r)=>s+r.accepted_found_in_atlas,0);
 const rev=rows.reduce((s,r)=>s+r.reviewed_atlas_photos,0),revOk=rows.reduce((s,r)=>s+r.reviewed_atlas_photos_identity_ok,0);
 const oldMed=median(matched.map(r=>r.old_strong_candidates)),newMed=median(matched.map(r=>r.atlas_strong_photos));
 const k={
  K1:{label:'Alle früheren Premium-Orte im Atlas mit genug Fotos (mind. "sufficient")',value:premium.length?premium.filter(good).length/premium.length:null,
   detail:premium.map(r=>r.name+': '+r.tier),pass:premium.length>0&&premium.filter(good).length/premium.length>=CRITERIA.K1_premium_places_found_min_share},
  K2:{label:'Anteil der damals angenommenen Commons-Fotos, die der Atlas ebenfalls hat',value:acc?accIn/acc:null,detail:accIn+'/'+acc,pass:acc>0&&accIn/acc>=CRITERIA.K2_accepted_commons_photos_in_atlas_min_share},
  K3:{label:'Anteil der Atlas-Fotos, die die bezahlte Prüfung damals als richtigen Ort bestätigt hat',value:rev?revOk/rev:null,detail:revOk+'/'+rev,
   pass:rev<CRITERIA.K3_min_sample?null:revOk/rev>=CRITERIA.K3_reviewed_atlas_photos_identity_min_share},
  K4:{label:'Mehr Bilder: Median starke Atlas-Fotos je Ort gegenüber den alten Kandidaten',value:oldMed?newMed/oldMed:newMed>0?Infinity:null,detail:'Atlas '+newMed+' vs. alt '+oldMed,
   pass:newMed>=Math.max(3,oldMed*CRITERIA.K4_photo_multiplier_min)},
  K5:{label:'Information: gescheiterte Orte, die der Atlas mit genug Fotos kennt / ohne Fotos aussortiert hätte',
   value:null,detail:failed.filter(good).length+' mit genug Fotos, '+failed.filter(r=>!good(r)).length+' ohne genug Fotos',pass:null},
  K7:{label:'Lokale Bildprüfung sortiert keine damals bezahlt angenommenen Fotos aus (Ausschuss/Duplikat)',
   value:(()=>{const n=rows.reduce((s,r)=>s+r.accepted_in_atlas_any_link,0);return n?rows.reduce((s,r)=>s+r.accepted_in_atlas_flagged_junk,0)/n:null;})(),
   detail:rows.reduce((s,r)=>s+r.accepted_in_atlas_flagged_junk,0)+'/'+rows.reduce((s,r)=>s+r.accepted_in_atlas_any_link,0),
   pass:atlases.some(a=>a.vision&&!a.vision.failed)?(()=>{const n=rows.reduce((s,r)=>s+r.accepted_in_atlas_any_link,0);return n?rows.reduce((s,r)=>s+r.accepted_in_atlas_flagged_junk,0)/n<=CRITERIA.K7_accepted_photos_flagged_junk_max_share:null;})():null},
  K6:{label:'Atlas vollständig gebaut (keine API-Fehler, kein Abbruch)',value:atlases.every(a=>a.complete),detail:atlases.map(a=>a.area_id+': '+(a.complete?'vollständig':a.stats.error_count+' Fehler')),
   pass:atlases.every(a=>a.complete)===CRITERIA.K6_atlas_complete}
 };
 const decided=['K1','K2','K4','K6'].every(x=>k[x].pass===true)&&k.K3.pass!==false&&k.K7.pass!==false;
 return {schema:1,engine:atlasLib.VERSION,criteria:CRITERIA,vision:atlases.map(a=>({area_id:a.area_id,vision:a.vision})),places:rows.length,premium_places:premium.length,failed_places:failed.length,
  verdict:decided?'BESTANDEN':'NICHT_BESTANDEN',criteria_results:k,rows,publication_allowed:false};
}
module.exports={CRITERIA,placeDirs,archivePlace,evaluate,report,median};

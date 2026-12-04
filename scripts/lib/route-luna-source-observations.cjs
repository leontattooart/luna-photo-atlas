'use strict';
// B7: compact OPTIONAL cross-campaign learning. Only hashed venue identities
// and counters, not URL inventories, text, paid receipts or photo metadata.
// No recommendation changes identity, rights, robots, or quality decisions.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {atomic,read}=require('../route-area-review.cjs');
const {cleanUrl}=require('./route-source-research.cjs');
const failures=require('./route-source-failure.cjs');
const DAY=86400000,WINDOW=30*DAY,NEGATIVE_TTL=7*DAY,MIN=5,RATIO=.8;
const MAX_BUCKETS=512,MAX_PLACES=64,MAX_BYTES=8*1024*1024;
const digest=x=>crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex');
const empty=()=>({schema:2,buckets:{}});
const keyOk=x=>/^[a-f0-9]{64}$/u.test(x||'');
const eligibleStatus=new Set(['source_access_denied','source_not_found','source_unsupported_format']);
function source(value){
 const safe=cleanUrl(value);if(!safe)return null;
 const u=new URL(safe);
 // Query-bearing addresses may carry credentials or private identifiers.
 // They remain eligible in normal research; they simply do not train B7.
 if(u.search||u.username||u.password)return null;
 if(require('./route-luna-preferred-source-sites.cjs').isGoogleMapsContentUrl(safe))return null;
 return {host:u.hostname.toLowerCase().replace(/^www\./u,''),exact:digest(safe)};
}
function venue(place){
 return /^[A-Z]{2}$/u.test(place?.country_code||'')&&typeof place?.candidate_ref==='string'&&place.candidate_ref?
   digest([place.country_code,place.candidate_ref]):null;
}
function bucketKey(country,kind,scope,id){return digest([country,kind,scope,id]);}
function clean(data,now){
 const next=empty();
 if(data?.schema!==2||!data.buckets||typeof data.buckets!=='object')return next;
 const candidates=[];
 for(const [key,b] of Object.entries(data.buckets)){
  if(!keyOk(key)||!b||!['information','image'].includes(b.kind)||!['host','exact'].includes(b.scope)||
    !/^[A-Z]{2}$/u.test(b.country||'')||
    (b.scope==='host'?!/^[a-z0-9.-]+$/u.test(b.id||''):!keyOk(b.id))||
    key!==bucketKey(b.country,b.kind,b.scope,b.id))continue;
  const places=Object.entries(b.places||{}).filter(([ref,o])=>keyOk(ref)&&o&&Number.isFinite(o.at)&&
    o.at<=now&&now-o.at<WINDOW&&['positive','mixed',...eligibleStatus].includes(o.vote))
    .sort((a,b)=>b[1].at-a[1].at||a[0].localeCompare(b[0])).slice(0,MAX_PLACES);
  if(!places.length)continue;
  candidates.push([key,{country:b.country,kind:b.kind,scope:b.scope,id:b.id,places:Object.fromEntries(places)}]);
 }
 candidates.sort((a,b)=>Math.max(...Object.values(b[1].places).map(x=>x.at))-
   Math.max(...Object.values(a[1].places).map(x=>x.at))||a[0].localeCompare(b[0]));
 next.buckets=Object.fromEntries(candidates.slice(0,MAX_BUCKETS));
 return next;
}
function load(file,{now=Date.now()}={}){
 if(!file||!fs.existsSync(file))return empty();
 if(fs.statSync(file).size>MAX_BYTES)throw Error('Source learning index exceeds bound');
 return clean(read(file),now);
}
function update(file,fn,now){
 if(!file)return false;
 let lock,fd;
 try{
  const absolute=path.resolve(file);
  fs.mkdirSync(path.dirname(absolute),{recursive:true});
  lock=absolute+'.lock';
  fd=fs.openSync(lock,'wx'); // concurrent worker never overwrites another snapshot
  const data=load(absolute,{now});
  if(fn(data)===false)return false;
  const bounded=clean(data,now);
  if(Buffer.byteLength(JSON.stringify(bounded,null,2),'utf8')+1>MAX_BYTES)return false;
  atomic(absolute,bounded);
  return true;
 }catch{return false;} // optional learning MUST NOT interrupt research
 finally{if(fd!==undefined){try{fs.closeSync(fd);}catch{}try{fs.unlinkSync(lock);}catch{}}}
}
function vote(data,place,s,kind,scope,value,at){
 const ref=venue(place);if(!ref||!s||!Number.isFinite(at))return;
 const id=scope==='host'?s.host:s.exact;
 const key=bucketKey(place.country_code,kind,scope,id);
 const b=data.buckets[key]||{country:place.country_code,kind,scope,id,places:{}};
 const old=b.places[ref];
 // Repeated reads and crash/resume do not add votes or extend their TTL.
 // Contradictory independent results from this venue remain one mixed vote.
 const merged=mergeVote(old,{vote:value,at});
 if(old&&old.vote===merged.vote&&old.at===merged.at)return false;
 b.places[ref]=merged;
 data.buckets[key]=b;return true;
}
function mergeVote(a,b){
 if(!a)return {...b};
 return {vote:a.vote===b.vote?a.vote:'mixed',at:Math.min(a.at,b.at)};
}
function observationTime(x,now){
 const t=Date.parse(x||'');return Number.isFinite(t)&&t<=now&&now-t<WINDOW?t:null;
}
// Old named-page observations alone do not demonstrate useful facts.
// The only positive input is the existing evidence proof, no extra AI.
function observe(place,_records=[],failure=null,{file=process.env.ROUTE_LUNA_SOURCE_OBSERVATIONS_FILE,now=Date.now()}={}){
 const status=failures.canonical(failure?.status);
 if(!file||!venue(place)||!eligibleStatus.has(status))return false;
 const s=source(failure.url),at=observationTime(failure.checked_at,now);
 if(!s||at===null)return false;
 return update(file,data=>{
  // Host votes inform preference confidence, never a host-wide blacklist.
  const a=vote(data,place,s,'information','host',status,at);
  const b=vote(data,place,s,'information','exact',status,at);
  return a||b;
 },now);
}
function observeProof(place,checked,{file=process.env.ROUTE_LUNA_SOURCE_OBSERVATIONS_FILE,now=Date.now()}={}){
 if(!file||!venue(place)||checked?.place_ref!==place.candidate_ref||
    checked?.conflict_resolution?.critical_identity_or_safety_conflict||
    checked?.machine_release_policy!=='documentary_evidence_checked_v4_optional_visitor_facts_not_legal_warranty')return false;
 const events=[];
 for(const fact of checked.visitor_information?.accepted_fact_proofs||[]){
  const s=source(fact.source_url),at=observationTime(fact.checked_at,now);
  if(s&&at!==null&&fact.fact_id&&/^[a-f0-9]{64}$/iu.test(fact.page_sha256||'')&&fact.supporting_quote)
    events.push({s,at,kind:'information'});
 }
 for(const photo of checked.pictures?.candidates_with_proof||[]){
  const s=source(photo.source_url),at=observationTime(photo.checked_at,now);
  if(s&&at!==null&&photo.id&&photo.license_url&&photo.view)
    events.push({s,at,kind:'image'});
 }
 if(!events.length)return false;
 return update(file,data=>{
  let changed=false;
  for(const {s,at,kind} of events){
   changed=vote(data,place,s,kind,'host','positive',at)||changed;
   // Exact positive counters only for URLs with an existing negative bucket.
   // Never build a list of every successfully visited page.
   if(data.buckets[bucketKey(place.country_code,kind,'exact',s.exact)])
     changed=vote(data,place,s,kind,'exact','positive',at)||changed;
  }
  return changed;
 },now);
}
function rating(b,now){
 const rows=Object.values(b?.places||{}).filter(x=>x.at<=now&&now-x.at<WINDOW);
 if(rows.length<MIN)return 'neutral';
 const positive=rows.filter(x=>x.vote==='positive');
 if(positive.length/rows.length>=RATIO)return 'positive';
 if(b.scope==='exact')for(const status of eligibleStatus){
  const negative=rows.filter(x=>x.vote===status);
  if(negative.length/rows.length>=RATIO&&now-Math.max(...negative.map(x=>x.at))<NEGATIVE_TTL)return 'negative';
 }
 return 'neutral';
}
const snapshots=new Map();
function snapshot(file,now){
 if(!file||!fs.existsSync(file))return empty();
 const st=fs.statSync(file),key=[st.ino,st.size,st.mtimeMs,Math.floor(now/DAY)].join(':');
 const prior=snapshots.get(file);if(prior?.key===key&&prior.now<=now)return prior.data;
 const data=load(file,{now});
 if(snapshots.size>=8&&!snapshots.has(file))snapshots.delete(snapshots.keys().next().value);
 snapshots.set(file,{key,now,data});return data;
}
function preferences(place,{file=process.env.ROUTE_LUNA_SOURCE_OBSERVATIONS_FILE,now=Date.now(),kind='information'}={}){
 try{return Object.values(snapshot(file,now).buckets).filter(b=>b.country===place.country_code&&
  b.kind===kind&&b.scope==='host'&&rating(b,now)==='positive')
  .sort((a,b)=>Object.keys(b.places).length-Object.keys(a.places).length||a.id.localeCompare(b.id))
  .slice(0,24).map(b=>b.id);}catch{return [];}
}
function disposition(place,url,{file=process.env.ROUTE_LUNA_SOURCE_OBSERVATIONS_FILE,now=Date.now(),kind='information'}={}){
 try{
  const s=source(url);if(!s)return 'neutral';
  const data=snapshot(file,now).buckets;
  if(rating(data[bucketKey(place.country_code,kind,'exact',s.exact)],now)==='negative')return 'negative';
  return rating(data[bucketKey(place.country_code,kind,'host',s.host)],now)==='positive'?'positive':'neutral';
 }catch{return 'neutral';}
}
// Exact historical URL leads belong to the existing per-place dossiers,
// not to the long-term aggregate. Do not migrate unverified legacy counts.
function urlsForPlace(){return [];}
function prune(file,{now=Date.now()}={}){return update(file,()=>{},now);}
// Merge immutable snapshots, including overlapping parallel campaigns.
// Union by country/channel/scope and hashed venue, never add raw counters.
function mergeFiles(file,inputs,{now=Date.now()}={}){
 const snapshots=[];
 for(const input of inputs||[])try{snapshots.push(load(input,{now}));}catch{/* optional artifact */}
 return update(file,data=>{
  for(const incoming of snapshots)for(const [key,b] of Object.entries(incoming.buckets)){
   const target=data.buckets[key]||{country:b.country,kind:b.kind,scope:b.scope,id:b.id,places:{}};
   for(const [ref,value] of Object.entries(b.places))target.places[ref]=mergeVote(target.places[ref],value);
   data.buckets[key]=target;
  }
 },now);
}
module.exports={observe,observeProof,preferences,disposition,urlsForPlace,load,prune,mergeFiles,rating,
 constants:{DAY,WINDOW,NEGATIVE_TTL,MIN,RATIO,MAX_BUCKETS,MAX_PLACES,MAX_BYTES}};

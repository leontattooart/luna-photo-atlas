'use strict';
// Per-job shared cache of ALREADY FETCHED ORIGINAL evidence, not web snippets
// invented by the model. Persisted in the artifacts alongside billing.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {atomic,read}=require('../route-area-review.cjs');
const {cleanUrl}=require('./route-source-research.cjs');
const policy=require('./route-luna-site-policy.cjs');
const FILE='luna-original-source-cache.json';
// New loss-resistant records can contain much more text than the former
// 120k character parser. Bound the serialized representation separately
// from the 2 MiB HTML transport: repeated URL, hash and evidence metadata
// are not raw HTML bytes. Legacy validation is unchanged.
const MAX_SEMANTIC_RECORD_BYTES=32*1024*1024;
function evidenceLimit(record){
  return record.source_text_extraction==='topic_neutral_visible_and_secondary_v2'||
    record.source_text_extraction==='topic_neutral_visible_and_secondary_v1'?
    MAX_SEMANTIC_RECORD_BYTES:1000000;
}
function cacheFile(root){return path.join(root,FILE);}
// Small legacy caches remain plain schema 1. Larger caches keep an atomic
// index plus individually bounded, content-addressed original records.
// Write records before the index so a failed migration preserves the old
// readable cache. The normal job lock remains the single-writer boundary.
const SEGMENT_AT=24*1024*1024;
const digest=record=>crypto.createHash('sha256').update(JSON.stringify(record)).digest('hex');
function segmentFile(root,key){
  if(typeof key!=='string'||!/^[a-f0-9]{64}$/u.test(key))throw Error('Invalid original source segment key');
  return path.join(root,'luna-original-source-records',key,'luna-original-source-record.json');
}
function loadIndex(root){
  const file=cacheFile(root);
  if(!fs.existsSync(file))return {schema:1,entries:{},stats:{reused:0,added:0}};
  const data=read(file);
  if(![1,2].includes(data.schema)||!data.entries||typeof data.entries!=='object'||Array.isArray(data.entries)||
     !data.stats||typeof data.stats!=='object')
    throw Error('Source cache has invalid schema; refuse to trust its contents');
  return data;
}
function recordFor(root,item){
  if(!item)return null;
  if(item.record)return item.record;
  const record=read(segmentFile(root,item.record_sha256));
  if(digest(record)!==item.record_sha256||canonical(record?.source_url)!==item.source_url||
    record.page_sha256!==item.page_sha256||record.checked_at!==item.record_checked_at)
    throw Error('Original source segment integrity mismatch');
  return record;
}
function load(root){
  const data=loadIndex(root);
  if(data.schema===1)return data;
  return {...data,schema:1,entries:Object.fromEntries(Object.entries(data.entries).map(([key,item])=>{
    const {record_sha256,page_sha256,record_checked_at,...meta}=item;
    return [key,{...meta,record:recordFor(root,item)}];
  }))};
}
function persist(root,data){
  if(data.schema===1&&Buffer.byteLength(JSON.stringify(data),'utf8')<SEGMENT_AT){
    atomic(cacheFile(root),data);return;
  }
  const entries={};
  for(const [key,item] of Object.entries(data.entries)){
    if(!item.record){entries[key]=item;continue;}
    const {record,...meta}=item;
    const record_sha256=digest(record),file=segmentFile(root,record_sha256);
    if(fs.existsSync(file)){
      if(digest(read(file))!==record_sha256)throw Error('Existing original source segment integrity mismatch');
    }else atomic(file,record);
    entries[key]={...meta,record_sha256,page_sha256:record.page_sha256,record_checked_at:record.checked_at};
  }
  atomic(cacheFile(root),{...data,schema:2,entries});
}
function canonical(url){
  const safe=cleanUrl(url);
  if(!safe)return null;
  const parsed=new URL(safe);
  parsed.searchParams.sort();
  return parsed.toString();
}
function supportedRecord(record){
  return Boolean(canonical(record?.source_url)&&
    /^[a-f0-9]{64}$/i.test(record?.page_sha256||'')&&
    Array.isArray(record?.evidence)&&
    (record.source_context_mode==='semantic'?Buffer.byteLength(JSON.stringify(record.evidence),'utf8')<=evidenceLimit(record):record.evidence.length<=50)&&
    record.evidence.every(e=>e&&e.source_url===record.source_url&&
      typeof e.snippet==='string'&&e.snippet.length<=500)&&
    typeof record.title==='string'&&record.title.length<=500);
}
function ingest(root,records,{origin='original_fetched_page'}={}){
  const data=loadIndex(root);
  let added=0,refreshed=0;const rejected=[];
  for(const record of records||[]){
    if(!supportedRecord(record)){rejected.push({source_url:record?.source_url||null,
      reason:'original_record_validation_or_storage_limit'});continue;}
    const key=canonical(record.source_url);
    const existing=data.entries[key];
    // Same URL + different page hash is an update, not a blind reuse of
    // historical visitor hours. Keep the newest fetched original record.
    const fetched=Date.parse(record.checked_at||'');
    const earlier=Date.parse(existing?.last_checked_at||existing?.record?.checked_at||existing?.record_checked_at||'');
    if((existing?.record?.page_sha256||existing?.page_sha256)===record.page_sha256){
      if(Number.isFinite(fetched)&&(!Number.isFinite(earlier)||fetched>earlier)){
        // Keep the original evidence IDs, quote timestamps and old audit
        // intact; the new successful fetch is a separate observation.
        existing.last_checked_at=record.checked_at;
        existing.content_changed_at=existing.content_changed_at||existing.record?.checked_at||existing.record_checked_at||null;
        refreshed++;
      }
      continue;
    }
    if(Number.isFinite(earlier)&&(!Number.isFinite(fetched)||fetched<earlier))continue;
    data.entries[key]={source_url:key,origin,record,seen_at:record.checked_at||null,
      last_checked_at:record.checked_at||null,content_changed_at:record.checked_at||null};
    added++;
  }
  if(added||refreshed){
    data.stats.added=(data.stats.added||0)+added;
    data.stats.refreshed=(data.stats.refreshed||0)+refreshed;
    persist(root,data);
  }
  return {added,refreshed,total:Object.keys(data.entries).length,...(rejected.length?{rejected}: {})};
}
function forPlace(root,place,local=[]){
  const data=loadIndex(root),seen=new Set(local.map(r=>canonical(r.source_url)));
  const records=[];
  for(const item of Object.values(data.entries)){
    if(seen.has(item.source_url))continue;
    const record=recordFor(root,item),url=canonical(record?.source_url);
    if(!supportedRecord(record)||seen.has(url))continue;
    // Never attach a provincial/general page to the wrong POI; true name
    // matching must be re-evaluated for the CURRENT destination.
    if(!policy.titleRelevant(record,place))continue;
    seen.add(url);records.push({...record,place_ref:place.candidate_ref,
      source_origin:'reused_original_source_evidence',
      last_checked_at:item.last_checked_at||record.checked_at||null,
      content_changed_at:item.content_changed_at||record.checked_at||null});
  }
  return records;
}
// Freshness of a successful original-page observation is separate from
// the original proof timestamp. An unchanged hash may refresh the former
// but must never rewrite evidence IDs, checked_at or downstream audits.
function recentObservation(record,now,maxAgeMs){
  const first=Date.parse(record?.checked_at||'');
  const latest=Date.parse(record?.last_checked_at||record?.checked_at||'');
  return Number.isFinite(first)&&Number.isFinite(latest)&&Number.isFinite(now)&&
    Number.isFinite(maxAgeMs)&&maxAgeMs>=0&&first<=latest&&latest<=now&&now-latest<=maxAgeMs;
}
function findUrl(root,url,place){
  const item=loadIndex(root).entries[canonical(url)],record=recordFor(root,item);
  return supportedRecord(record)&&policy.titleRelevant(record,place)?
    {...record,place_ref:place.candidate_ref,
      source_origin:'reused_original_source_evidence',
      last_checked_at:item.last_checked_at||record.checked_at||null,
      content_changed_at:item.content_changed_at||record.checked_at||null}:null;
}

/**
 * Negative website observations belong to the same persisted job as the
 * positive source cache. A denied site is NOT an unsuitable destination.
 * Wrong-venue pages are scoped to that venue; access errors are URL-wide.
 * Temporary outages expire so that later campaigns can still retry them.
 */
const failures=require('./route-source-failure.cjs');
function failureKey(url,place,status){
  const normalized=canonical(url);
  if(!normalized)return null;
  const scoped=failures.isVenueFailure(status);
  const ref=String(place?.candidate_ref||'').trim();
  if(scoped&&!ref)return null;
  return normalized+'|'+(scoped?ref:'*');
}
function validFailure(row,now=Date.now()){
  if(!row||!Number.isFinite(Date.parse(row.checked_at)))return false;
  const date=Date.parse(row.checked_at);
  if(date>now)return false;
  // A transient failure must not become an indefinite blacklist.
  const retry=failures.isTransient(row.status)?Date.parse(row.retry_after_at||''):NaN;
  return now-date<(failures.isTransient(row.status)?20*60*1000:24*60*60*1000)||
    (Number.isFinite(retry)&&retry>now);
}
function rememberProbe(root,place,url,observation,{now=Date.now()}={}){
  if(!root||!observation)return false;
  const status=failures.canonical(observation.status);
  if(!failures.isUrlFailure(status)&&!failures.isVenueFailure(status))return false;
  const key=failureKey(url,place,status);
  if(!key)return false;
  const data=loadIndex(root);
  data.failed_probes=data.failed_probes||{};
  const retry=failures.isTransient(status)?Date.parse(observation.retry_after_at||''):NaN;
  const previous=data.failed_probes[key];
  const previousRetry=failures.isTransient(status)?Date.parse(previous?.retry_after_at||''):NaN;
  const deadline=Math.max(Number.isFinite(retry)?retry:0,Number.isFinite(previousRetry)?previousRetry:0);
  const retryUrl=canonical(observation.retry_url||url);
  // A host-provided 429/503 delay is also relevant to other requests to
  // that same origin during this job; never delay an unrelated publisher.
  const retryOrigin=deadline>now&&retryUrl?
    (observation.retry_after_at?new URL(retryUrl).origin:previous?.retry_origin):null;
  data.failed_probes[key]={url:canonical(url),candidate_ref:failures.isVenueFailure(status)?
    place.candidate_ref:null,status,checked_at:new Date(now).toISOString(),
    ...(deadline>now?{retry_after_at:new Date(deadline).toISOString(),
      ...(retryOrigin?{retry_origin:retryOrigin}:{})}:{})};
  persist(root,data);
  require('./route-luna-source-observations.cjs').observe(place,[],{url,status,checked_at:new Date(now).toISOString()});
  return true;
}
function blockedProbe(root,place,url,{now=Date.now()}={}){
  if(!root)return null;
  const normalized=canonical(url);
  if(!normalized)return null;
  const failed=loadIndex(root).failed_probes||{};
  for(const key of [normalized+'|*',
    normalized+'|'+String(place?.candidate_ref||'')]){
    const row=failed[key];
    if(validFailure(row,now))return row;
  }
  const origin=new URL(normalized).origin;
  for(const row of Object.values(failed)){
    if(row?.retry_origin===origin&&failures.isTransient(row.status)&&
      Date.parse(row.retry_after_at||'')>now)return row;
  }
  return null;
}
function canRetryProbe(root,place,url,{now=Date.now()}={}){
  const normalized=canonical(url);if(!normalized)return false;
  const row=loadIndex(root).failed_probes?.[normalized+'|*'];
  return Boolean(row&&failures.isTransient(row.status)&&!validFailure(row,now)&&!blockedProbe(root,place,url,{now}));
}
function failedUrls(root,place,{limit=50,now=Date.now()}={}){
  if(!root)return [];
  const failed=loadIndex(root).failed_probes||{};
  const ref=String(place?.candidate_ref||'');
  return [...new Set(Object.values(failed)
    .filter(row=>validFailure(row,now)&&
      (!row.candidate_ref||row.candidate_ref===ref))
    .map(row=>row.url).filter(Boolean))].slice(-limit);
}

module.exports={canonical,load,ingest,forPlace,findUrl,recentObservation,supportedRecord,cacheFile,
  rememberProbe,blockedProbe,canRetryProbe,failedUrls};

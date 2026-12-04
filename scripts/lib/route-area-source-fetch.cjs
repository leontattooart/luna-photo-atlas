'use strict';
// ROUTE. Read-only evidence extraction from source CANDIDATES. Never verifies
// publisher identity, visitor facts, routing coordinates or image rights.
const {cleanUrl,sourceToRecord}=require('./route-source-research.cjs');

const LINK_HINT=/\b(visit|visitor|visiting|about|history|collection|exhibition|architecture|our.story|admission|ticket|opening|hours|getting.?here|direction|access|entrance|location|information|transport|book|schedule|event|contact|entry|explore|preise|eintritt|zugang|anfahrt|öffnungszeit|besuch|buchung)\b|เข้าชม|เวลาเปิด|บัตร|การเดินทาง|ทางเข้า|ตั๋ว|จอง|営業時間|入場|アクセス|チケット/iu;
const BAD_PATH=/\.(?:pdf|jpe?g|png|gif|webp|svg|zip|docx?|xlsx?|mp4|mov)(?:$|[?#])|\/(?:login|logout|signup|register|checkout|cart|privacy|cookie|terms|wp-admin|wp-login)(?:\/|$)/iu;
function safeSource(value){
  const url=cleanUrl(value);
  if(!url||BAD_PATH.test(new URL(url).pathname))return null;
  return url;
}
function seedLinks(task,manual=[]){
  const seen=new Set(),links=[];
  for(const [raw,origin] of [
    ...(Array.isArray(manual)?manual:[]).map(x=>[
      typeof x==='string'?x:x?.url,
      ['wikidata_P856_unverified','wikidata_P973_unverified',
       'overture_places_offline_unverified',
       'luna_web_search_citation_unverified',
       'preexisting_editorial_or_osm_unverified',
       'authority_registry_candidate_unverified'].includes(x?.origin)?
        x.origin:'editorial_candidate_unverified']),
    ...(task.locally_tagged_websites_unverified||[])
      .map(x=>[x,'osm_website_tag_unverified']),
  ]){
    const url=safeSource(raw);
    if(!url||seen.has(url))continue;
    seen.add(url);links.push({url,origin});
    if(links.length>=4)break;
  }
  return links;
}
function decodeAnchor(text){
  return String(text||'').replace(/<[^>]+>/g,' ')
    .replace(/&amp;/gi,'&').replace(/&nbsp;/gi,' ')
    .replace(/&#(\d+);/g,(_,n)=>String.fromCharCode(Number(n)))
    .replace(/\s+/g,' ').trim().slice(0,180);
}
function relevantLinks(rawHtml,base,{limit=6}={}){
  const root=new URL(base),items=[],seen=new Set();
  // The original HTML has already passed the shared transport limit.
   const html=String(rawHtml||'').slice(0,require('./route-source-transport-limits.cjs').PAGE_BYTES);
  // In-memory link hints only, no general crawling and no extracted full page
  // archived. Same-host and relevant visitor-information anchors only.
  const regex=/<a\b([^>]{0,800})>([\s\S]{0,600}?)<\/a\s*>/giu;
  for(const match of html.matchAll(regex)){
    const tag=match[1],href=tag.match(/\bhref\s*=\s*(?:"([^"]{1,600})"|'([^']{1,600})')/iu);
    if(!href)continue;
    let target;
    try{target=safeSource(new URL(href[1]||href[2],base).toString());}
    catch{continue;}
    if(!target)continue;
    const u=new URL(target);
    if(u.hostname.toLowerCase()!==root.hostname.toLowerCase()||
       u.origin!==root.origin||target===base||seen.has(target)||
       (/(?:^|\.)wikipedia\.org$/iu.test(root.hostname)&&
         /(?:^\/wiki\/(?:Wikipedia|Help|Special|Talk|Template):|\/w\/index\.php)/iu.test(u.pathname))||
       /\b(?:print|feed|download|share|subscribe)\b/iu.test(u.pathname))continue;
    const label=decodeAnchor(match[2]);
    if(!LINK_HINT.test(label+' '+u.pathname))continue;
    seen.add(target);items.push({url:target,origin:'same_site_visitor_link_unverified',
      anchor:label});
    if(items.length>=limit)break;
  }
  return items;
}
function sourceRecord(page,task,origin,at,options={}){
  const record=sourceToRecord({origin}, {
    id:task.place_ref,external_id:task.place_ref,name:task.name,
    country_code:task.country_code
  },page,at,options);
  return {...record,source_status:'original_page_fetched_unverified',
    publisher_identity_verified:false,original_source_verified:false,
    original_page_read:false,publication_allowed:false};
}
function cachedRecord(source,task,origin){
  const r=source.record;
  const match=task.name&&r.title&&r.title.toLocaleLowerCase().includes(
    task.name.toLocaleLowerCase());
  return {...r,place_ref:task.place_ref,source_origin:origin,
    page_identity_hint:match?'name_in_title':'unconfirmed',
    // Never upgrade cache content or its original page read status to verified.
    original_page_read:false,publisher_identity_verified:false,
    original_source_verified:false,publication_allowed:false};
}
function validCache(entry,now,ttlMs){
  const date=Date.parse(entry?.checked_at||'');
  return Boolean(entry?.record?.page_sha256&&entry?.record?.evidence&&
    Number.isFinite(date)&&date<=now&&now-date<ttlMs);
}
function dynamicTtl(p){
  return ['event_dependent','session_dependent','program_dependent']
    .includes(p?.schedule_type)?24*3600*1000:7*24*3600*1000;
}
// Legacy report labels retained for existing consumers; the new field
// carries the shared canonical class without changing old checkpoint shapes.
function blockedReason(reason){
  const status=require('./route-source-failure.cjs').classify(reason);
  return ({robots_policy_blocks_scraping:'robots_policy_blocked',
    source_access_denied:'http_access_denied',source_tls_failure:'tls_failure',
    source_unsafe_host:'unsafe_or_unresolvable_host'})[status]||'fetch_failed_other';
}
function candidateReport(task,state){
  const successful=state.attempts.filter(x=>['fetched','cache_reused'].includes(x.status));
  const failed=state.attempts.filter(x=>x.status==='blocked')
    .map(({url,reason,source_failure_class})=>({url,reason,blocked_reason:blockedReason(reason),
      source_failure_class:source_failure_class||require('./route-source-failure.cjs').classify(reason)}));
  const withEvidence=successful.filter(x=>Array.isArray(x.record?.evidence)&&
    x.record.evidence.length>0);
  const resolution=successful.length?
    withEvidence.length?'fetched_with_unverified_evidence':'fetched_without_relevant_evidence':
    state.pending.length?'pending_unsearched_seed':
    failed.length?'candidate_blocked_or_failed':'no_fetchable_url_seed';
  return {place_ref:task.place_ref,name:task.name,
    source_queries_for_manual_fallback:task.source_queries||[],
    detected_source_pages:successful.length,
    sources:successful.map(x=>x.record),failed_attempts:failed,
    source_resolution:resolution,
    publisher_identity_reviewed:false,primary_source_read:false,
    independent_source_read:false,fact_evidence_count:withEvidence.reduce(
      (sum,x)=>sum+x.record.evidence.length,0),
    missing_sources:successful.length===0,
    checked_original_publishers:0,verified_facts:0,approved_media:0,
    verified_visitor_entrance:false,
    publication_allowed:false,
    warning:'Downloaded excerpts and source URLs are unverified suggestions; site owner, source independence and claims need manual review.'};
}
module.exports={safeSource,seedLinks,relevantLinks,sourceRecord,cachedRecord,
  validCache,dynamicTtl,blockedReason,candidateReport};

'use strict';
// EUR 0.00 original-page preflight after free photo screening.
// Check the ORIGINAL venue page, not merely a generic cited province article.
// Readable named pages become cached evidence for the card stage.
const fs=require('node:fs'),path=require('node:path');
const {atomic,read}=require('../route-area-review.cjs');
const freeWork=require('./route-luna-bounded-free-work.cjs');
const ranker=require('./route-luna-prospect-ranker.cjs');
const wd=require('./route-smart-source-discovery.cjs');
const sourceCache=require('./route-luna-source-cache.cjs');
const sitePolicy=require('./route-luna-site-policy.cjs');
const information=require('./route-luna-information-plan.cjs');
const provenance=require('./route-luna-source-provenance.cjs');
const memory=require('./route-luna-place-search-memory.cjs');
const preflight=require('./route-luna-source-preflight.cjs');
const VERSION='route-luna-free-original-source-screen-v2';
function canRetry(entry,nowMs=Date.now()){
  if(!entry||!['temporary_source_provider_failure',
    'unresolved_source_access_or_identity'].includes(entry.status)||
    (entry.retry_count||0)>=3)return false;
  const last=Date.parse(entry.checked_at||'');
  const retryAt=Date.parse(entry.retry_after_at||'');
  return (!Number.isFinite(retryAt)||nowMs>=retryAt)&&
    (!Number.isFinite(last)||nowMs-last>=60000*2**(entry.retry_count||0));
}
function verified(entry){
  if(entry?.schema!==1)return false;
  if(entry.status==='named_independent_nature_geodata')
    return entry.nature_geodata_identity_verified===true&&
      /^https:\/\/www\.openstreetmap\.org\/(?:node|way|relation)\/\d+$/.test(
        entry.geodata_identity_source||'');
  return entry.status==='named_original_source'&&
    entry.name_matched_pages>=1&&Array.isArray(entry.original_source_records)&&
    entry.original_source_records.some(r=>sourceCache.supportedRecord(r));
}
// A visitor attraction explicitly closed for renovation is not presently a
// good in-person card, even when its name and license metadata look perfect.
// This is a negative safety signal, never a claim about unknown opening hours.
function explicitTemporaryClosure(record,place){
  if(!record?.identity_excerpt||!sitePolicy.titleRelevant(record,place))return false;
  const t=record.identity_excerpt.slice(0,2600);
  return /(?:temporarily\s+closed\s+to\s+(?:the\s+)?public|currently\s+closed\s+to\s+(?:the\s+)?public|temporarily\s+closed\s+for\s+(?:building\s+)?renovation|closed\s+for\s+(?:building\s+)?renovation\s+and\s+improvements|ปิดชั่วคราว|ปิดปรับปรุง)/iu.test(t);
}
function stateFor(place,probes,errors){
  const named=probes.filter(x=>x?.readable&&x.identity_match&&
    x.original_source_record&&sourceCache.supportedRecord(x.original_source_record));
  const records=named.map(x=>x.original_source_record);
  const closed=records.some(record=>explicitTemporaryClosure(record,place));
  const leadMap=new Map();
  for(const p of named)for(const lead of p.original_media_leads||[]){
    if(lead?.commercial_use_cleared===false&&lead?.publication_allowed===false&&
       lead.original_page_sha256===p.page_sha256&&lead.asset_url)
      leadMap.set(lead.asset_url,lead);
  }
  const originalImageLeads=[...leadMap.values()].slice(0,12);
  const fields=[...new Set(named.flatMap(x=>x.visitor_fields||[]))];
  const transient=errors.length>0||probes.some(p=>
    require('./route-source-failure.cjs').isUrlFailure(p.status)||
    p.status==='local_preflight_skipped');
  const natural=sitePolicy.independentNaturalGeometry(place);
  const status=named.length?(closed?'named_original_temporarily_closed':
    'named_original_source'):
    natural?'named_independent_nature_geodata':
    errors.length>0&&probes.length===0?'temporary_source_provider_failure':
    transient?'unresolved_source_access_or_identity':
    'no_named_readable_original_source';
  return {schema:1,candidate_ref:place.candidate_ref,name:place.name,
    source_url:place.source_url,checked_at:new Date().toISOString(),
    status,name_matched_pages:named.length,visitor_fact_hints:fields,
    explicit_temporary_public_closure:closed,
    closure_evidence_requires_human_recheck:closed,
    original_source_records:records,
    unconfirmed_original_source_records:probes.filter(x=>!x.identity_match&&x.readable&&sourceCache.supportedRecord(x.unconfirmed_original_source_record)).map(x=>x.unconfirmed_original_source_record),
    unverified_original_image_leads:originalImageLeads,
    publisher_image_lead_counts:Object.fromEntries(
      [...new Set(originalImageLeads.map(x=>x.source_type||'publisher_social_preview'))]
        .map(kind=>[kind,originalImageLeads.filter(x=>(x.source_type||
          'publisher_social_preview')===kind).length])),
    original_image_leads_are_not_approved_media:true,
    probe_statuses:probes.map(x=>({url:x.url,status:x.status,
      readable:x.readable,identity_match:x.identity_match,
      visitor_fields:x.visitor_fields||[],...(x.retry_after_at?{retry_after_at:x.retry_after_at}:{})})),
    errors,source_identity_verified:named.length>0||natural,
    nature_geodata_identity_verified:natural,
    geodata_identity_source:natural?place.source_url:null,
    nature_operating_info_unverified:true,
    retrieval_gap_not_venue_quality_failure:transient&&!named.length,
    publisher_provenance:provenance.summarize(records,place),
     original_publisher_verified_from_name_only:false,
     information_plan:information.analyze({place,sources:records}),
    additional_original_pages_checked:Math.max(0,probes.filter(x=>x?.identity_match).length-1),
    reused_fetched_original_page:probes.some(p=>p.reused_from_cache===true),
    visitor_facts_confirmed:false,paid_eur:0,publication_allowed:false};
}
const PRACTICAL_PATH=/(?:oeffnungszeit|öffnungszeit|offnungszeit|preise|eintritt|besuch|besucherinfo|tickets?|visit|opening|anfahrt|info)/iu;
const NOT_OFFICIAL=/(?:^|\.)(?:facebook|instagram|youtube|tiktok|twitter|x|toubiz|google|tripadvisor|booking|wikipedia|wikimedia)\.[a-z.]+$/iu;
// Explicitly labelled website links in an original page's own text.
function officialLinks(record){
  if(!record)return [];
  let host=null;try{host=new URL(record.source_url).hostname.replace(/^www\./u,'').toLowerCase();}catch{}
  const text=[record.identity_excerpt,...(record.evidence||[]).map(e=>e?.snippet)].filter(x=>typeof x==='string').join('\n');
  const out=[];
  for(const m of text.matchAll(/(?:^|[\s|])(?:Web(?:site|seite)?|Homepage|Internet(?:seite)?)\s*:?\s+((?:https?:\/\/|www\.)[^\s<>"')\]]+)/giu)){
    let url=m[1].replace(/[.,;]+$/u,'');
    if(/^www\./iu.test(url))url='https://'+url;
    url=url.replace(/^http:\/\//iu,'https://');
    try{const u=new URL(url);const h=u.hostname.replace(/^www\./u,'').toLowerCase();
      if(u.protocol!=='https:'||h===host||NOT_OFFICIAL.test(u.hostname))continue;out.push(u.toString());}catch{}
  }
  return [...new Set(out)];
}
// L24.6: an external link on an identity-matched page whose text names this
// venue (captured during the same GET). Re-validated against THIS place.
function venueNamedLinks(record,place){
  const h=record?.image_crawl_hints;
  if(!place||h?.schema!==1||h.page_url!==record.source_url||h.page_sha256!==record.page_sha256||!Array.isArray(h.venue_named_external_links))return [];
  const label=require('./route-luna-image-crawl-hints.cjs').venueNamedLabel;
  const names=[place.name,place.original_name,...(Array.isArray(place.aliases)?place.aliases:[])].filter(Boolean);
  let host=null;try{host=new URL(record.source_url).hostname.replace(/^www\./u,'').toLowerCase();}catch{}
  const out=[];
  for(const x of h.venue_named_external_links){
    if(x?.unverified!==true||!(label(x.anchor,names)||label(x.title,names)))continue;
    try{const u=new URL(x.url);const hh=u.hostname.replace(/^www\./u,'').toLowerCase();
      if(u.protocol!=='https:'||hh===host||NOT_OFFICIAL.test(u.hostname))continue;out.push(u.toString());}catch{}
  }
  return [...new Set(out)];
}
function practicalRecord(record){
  const ai=require('./route-area-ai.cjs');
  return [record?.identity_excerpt,...(record?.evidence||[]).map(e=>e?.snippet)].some(x=>ai.operationalHint({snippet:x})&&/(?:uhr|€|eintritt|preis|öffnungszeit|geöffnet)/iu.test(String(x||'')));
}
async function scanOne(place,{probe=ranker.probeSourcePage,
  discoverLinks=wd.wikidataLookup,root=null,now=Date.now,allowTransientRetry=false,continuationV2=false,informationBreadth=false}={}){
  const registry=require('./route-luna-preferred-source-sites.cjs');
  const learned=require('./route-luna-source-observations.cjs').urlsForPlace(place);
  const links=registry.knownUrls(place,learned).filter(u=>!registry.isGoogleMapsContentUrl(u));
  // Reuse only recent, originally fetched, hash-verified venue pages whose
  // identity matches THIS place. Do not reuse stale opening times as current.
  // Check before any Wikidata/API call; saved original records keep their
  // original checked_at and sha256 for independent downstream review.
  const probes=[];let actualRequests=0;
  const probeOnce=async url=>{
    const result=await preflight.original(root,place,url,async (beforeRedirect,robotCache)=>{actualRequests++;return {probe:await probe(url,place,{beforeRedirect,robotCache})};},{now,allowTransientRetry});
    return preflight.asProbe(result,place,url);
  };
  if(root){
    const candidates=[...new Set(links)].filter(url=>{
      try{return new URL(url).protocol==='https:';}catch{return false;}
    }).sort((a,b)=>sitePolicy.searchPriority(a,place)-
      sitePolicy.searchPriority(b,place));
    for(const url of candidates){
      const decision=preflight.inspect(root,place,url,{now:now()});
      if(decision.action!=='reuse'||!memory.recordOf(decision.result))continue;
      const cached=preflight.asProbe({...decision.result,preflight_reused:true},place,url);
      if(!cached.readable||!cached.identity_match)continue;
      probes.push(cached);
    }
  }
  // Allow a bounded FREE Wikidata lookup to find an actual operator/government
  // site when Luna's citation points to a generic province article.
  const errors=[];
  try{
    const found=await memory.metadata(root,place,'information','wikidata:original-links',()=>{actualRequests++;return discoverLinks(place);});
    if(Array.isArray(found))
      links.push(...found.filter(x=>{
        try{
          const u=new URL(x?.url||'');
          return u.protocol==='https:'&&
            !/(?:facebook|instagram|youtube|tiktok|twitter|x)\.com$/iu.test(u.hostname);
        }catch{return false;}
      }).map(x=>x.url));
  }catch(error){errors.push(('wikidata:'+String(error?.message||error)).slice(0,180));}
  let urls=[...new Set(links)].filter(url=>{
    try{return new URL(url).protocol==='https:';}catch{return false;}
  }).sort((a,b)=>sitePolicy.searchPriority(a,place)-
    sitePolicy.searchPriority(b,place)).slice(0,5);
  // L21.4b: the page Luna's discovery cited for THIS place is always among
  // the free probes (focused campaigns only); it often holds visitor facts.
  const cited=informationBreadth&&(()=>{try{return new URL(place.source_url).protocol==='https:'?place.source_url:null;}catch{return null;}})();
  if(cited&&!urls.some(u=>sourceCache.canonical(u)===sourceCache.canonical(cited)))urls=[...urls.slice(0,4),cited];
  const breadthDone=()=>{
    const named=probes.filter(x=>x?.identity_match&&x?.readable&&sourceCache.supportedRecord(x.original_source_record));
    const citedSeen=!cited||probes.some(x=>sourceCache.canonical(x.url)===sourceCache.canonical(cited));
    return citedSeen&&(named.some(x=>(x.visitor_fields||[]).length>0)||named.length>=3);
  };
  for(const url of urls){
    if(probes.some(x=>sourceCache.canonical(x.url)===sourceCache.canonical(url)))continue;
    let item;
    try{item=await probeOnce(url);}catch(error){
      if(error.preflight_decision){
        const prior=error.preflight_decision;
        probes.push({url,status:prior.status,readable:false,identity_match:false,
          visitor_fields:[],reused_failure:true,
          ...(prior.retry_after_at?{retry_after_at:prior.retry_after_at}:{})});
      }else errors.push(String(error?.message||error).slice(0,180));
      continue;
    }
    probes.push(item);
    if(root&&item.readable&&!item.identity_match)sourceCache.rememberProbe(root,place,url,item,{now:now()});
    if(item?.identity_match&&item?.readable&&
       sourceCache.supportedRecord(item.original_source_record)&&
       !registry.namedUrls(place).some(u=>!probes.some(x=>sourceCache.canonical(x.url)===sourceCache.canonical(u)))&&
       (!informationBreadth||breadthDone()))break;
  }
  // Optional source enrichment is bounded and does not invalidate the original.
  if(information.shouldSeekAnotherOriginal(probes)){
    const first=probes.find(p=>p?.identity_match&&p?.readable&&
      sourceCache.supportedRecord(p.original_source_record));
    const firstHost=first?new URL(first.url).hostname.toLowerCase():null;
    const originalOnly=url=>{
      try{
        const u=new URL(url);
        return u.protocol==='https:'&&
          sitePolicy.sourcePriority(url,place)<=1&&
          (u.hostname.toLowerCase()===firstHost||urls.includes(url));
      }catch{return false;}
    };
    const alternatives=[...(first?.same_site_links||[]),...urls]
      .filter(originalOnly).filter(url=>!probes.some(p=>p.url===url))
      .filter((url,i,all)=>all.indexOf(url)===i).slice(0,2);
    for(const url of alternatives){
      try{
        const item=await probeOnce(url);
        probes.push(item);
        if(root&&item.readable&&!item.identity_match)sourceCache.rememberProbe(root,place,url,item,{now:now()});
      }catch(error){
        // Shared preflight owns technical failure recording.
        errors.push(('extra_original:'+String(error?.message||error)).slice(0,180));
      }
    }
  }
  // L21.4e: the venue's own website, as linked ("Web: …") from an already
  // identity-matched original page, often holds hours and prices. Free,
  // bounded: at most 2 linked sites and 2 practical subpages.
  if(informationBreadth){
    const named=()=>probes.filter(x=>x?.identity_match&&x?.readable&&sourceCache.supportedRecord(x.original_source_record));
    const seen=url=>probes.some(x=>sourceCache.canonical(x.url)===sourceCache.canonical(url));
    const official=[...new Set(named().flatMap(x=>[...officialLinks(x.original_source_record),...venueNamedLinks(x.original_source_record,place)]))].filter(u=>!seen(u)).slice(0,2);
    for(const url of official){
      try{const item=await probeOnce(url);probes.push({...item,official_website_link:true});
        if(root&&item.readable&&!item.identity_match)sourceCache.rememberProbe(root,place,url,item,{now:now()});}
      catch(error){errors.push(('official_site:'+String(error?.message||error)).slice(0,180));}
    }
    const site=probes.find(x=>x.official_website_link&&x.identity_match&&x.readable);
    if(site&&!practicalRecord(site.original_source_record)){
      const sub=(site.same_site_links||[]).filter(u=>PRACTICAL_PATH.test(String(u))&&!seen(u)).slice(0,2);
      for(const url of sub){
        try{const item=await probeOnce(url);probes.push({...item,official_website_link:true});}
        catch(error){errors.push(('official_subpage:'+String(error?.message||error)).slice(0,180));}
      }
    }
  }
  const result=stateFor(place,probes,errors);
  if(continuationV2){result.actual_scout_requests=actualRequests;
    const dates=probes.map(x=>Date.parse(x.retry_after_at||'')).filter(Number.isFinite);
    if(dates.length)result.retry_after_at=new Date(Math.max(...dates)).toISOString();}
  return result;
}
function report(candidates,entries){
  const rows=candidates.map(x=>entries[x.candidate_ref]).filter(Boolean);
  return {schema:1,engine:VERSION,checked:rows.length,
    source_promising:rows.filter(verified).length,
    geodata_nature_identity:rows.filter(x=>x.status==='named_independent_nature_geodata').length,
    missing_original_sources:rows.filter(x=>x.status==='no_named_readable_original_source').length,
    provider_unavailable:rows.filter(x=>x.status==='temporary_source_provider_failure').length,
    individual_website_access_gaps:rows.filter(x=>x.status==='unresolved_source_access_or_identity').length,
    blocked_names:rows.filter(x=>x.status==='no_named_readable_original_source')
      .map(x=>x.name),
    unverified_publisher_image_leads:rows.reduce((n,x)=>n+
      (x.unverified_original_image_leads?.length||0),0),
    copyright_or_visual_approval_from_publisher_html:0,
    paid_eur:0,publication_allowed:false};
}
async function scanBatch({root,candidates,scan=scanOne,maxChecks=72,now=Date.now,continuationV2=false,informationBreadth=false}={}){
  if(!root||!Array.isArray(candidates)||
    !Number.isSafeInteger(maxChecks)||maxChecks<1||maxChecks>50000)
    throw Error('Invalid free original-source screen');
  fs.mkdirSync(root,{recursive:true});
  const file=path.join(root,'luna-free-original-sources.json');
  const old=fs.existsSync(file)?read(file):null;
  if(old&&(old.engine!==VERSION||!old.entries||Array.isArray(old.entries)))
    throw Error('Invalid original-source checkpoint');
  const entries=old?.entries||{},newly=[];
  const frozen=fs.existsSync(path.join(root,'luna-ai-candidate-pool.json'));
  const superseded=[];
  const blockedFrozen=[];
  // All candidate identity/ledger decisions precede free network work.
  // Exactly two free source workers may run; each venue is checkpointed.
  const pending=[];
  let slots=Object.keys(entries).length;
  for(const place of candidates){
    const existing=entries[place.candidate_ref];
    const sourceChanged=Boolean(existing&&existing.source_url!==place.source_url);
    if(sourceChanged&&frozen){
      blockedFrozen.push(place.candidate_ref);
      continue;
    }
    if(sourceChanged)superseded.push({candidate_ref:place.candidate_ref,
      previous_source_url:existing.source_url,
      new_source_url:place.source_url,
      old_snapshot:existing,publication_allowed:false});
    if(existing&&!sourceChanged&&!canRetry(existing,now()))continue;
    if(!existing&&slots>=maxChecks)break;
    if(!existing)slots++;
    pending.push({place,existing});
  }
  await freeWork.each(pending,async({place,existing})=>{
    let result;
    try{result=await scan(place,{root,...(continuationV2?{continuationV2,allowTransientRetry:Boolean(existing&&canRetry(existing,now())),now}:{}),...(informationBreadth?{informationBreadth:true}:{})});}
    catch(error){result=stateFor(place,[],[String(error?.message||error).slice(0,180)]);}
    if(result?.schema!==1||result?.candidate_ref!==place.candidate_ref||
      result.source_url!==place.source_url)
      throw Error('Original-page source checkpoint refers to another venue');
    if(existing?.source_url===place.source_url){
      const prior=[...(existing.unconfirmed_original_source_records||[]),...(result.unconfirmed_original_source_records||[])];
      result.unconfirmed_original_source_records=[...new Map(prior.filter(sourceCache.supportedRecord).map(x=>[JSON.stringify([x.source_url,x.page_sha256]),x])).values()];
    }
    result.retry_count=existing?(existing.retry_count||0)+(continuationV2&&result.actual_scout_requests===0?0:1):0;
    if(continuationV2&&existing&&result.actual_scout_requests===0&&!verified(result)&&!verified(existing)){
      // A replay/cooldown did not spend one of the existing actual retry slots.
      result.retry_without_provider_request=true;
      if(!result.retry_after_at&&existing.retry_after_at)result.retry_after_at=existing.retry_after_at;
    }
    result.last_retry_at=existing?new Date(now()).toISOString():null;
    entries[place.candidate_ref]=result;
    newly.push(place.candidate_ref);
    // Preserve the venue's original evidence first, even if a separate
    // optional shared-cache write encounters a filesystem problem.
    atomic(file,{schema:1,engine:VERSION,entries,publication_allowed:false});
    // The shared cache is a second copy with original hashes and timestamps.
    sourceCache.ingest(root,result.original_source_records||[],{
      origin:'free_original_source_preflight'});
  });
  const summary=report(candidates,entries);
  summary.unscanned_due_to_capacity_or_stale_frozen_identity=candidates
    .filter(p=>!entries[p.candidate_ref]||
      entries[p.candidate_ref].source_url!==p.source_url)
    .map(p=>p.candidate_ref).slice(0,100);
  summary.further_free_review_needed=summary.unscanned_due_to_capacity_or_stale_frozen_identity.length>0;
  summary.frozen_identity_mismatches=blockedFrozen;
  if(superseded.length){
    try{atomic(path.join(root,'luna-free-original-superseded-source-records.json'),
      {schema:1,entries:superseded,never_approved_as_source:true});}
    catch(error){summary.optional_archive_warning=String(error.message||error).slice(0,180);}
  }
  atomic(path.join(root,'luna-free-original-sources-summary.json'),summary);
  return {entries,summary,newly_screened:newly.length};
}
function seedOriginalSources(root,candidates,entries,{allowIncomplete=false}={}){
  const originals=[];
  for(const p of candidates){
    const e=entries[p.candidate_ref];
    if(!e||e.source_url!==p.source_url||(!allowIncomplete&&!verified(e)))
      throw Error('PAID_PREFLIGHT_BLOCK: missing readable venue original for '+p.name);
    originals.push(...(e.original_source_records||[]));
  }
  return sourceCache.ingest(root,originals,{origin:'luna_free_original_source_screen'});
}
module.exports={officialLinks,venueNamedLinks,practicalRecord,VERSION,stateFor,verified,canRetry,scanOne,report,scanBatch,seedOriginalSources,explicitTemporaryClosure};

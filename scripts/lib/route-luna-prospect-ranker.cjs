'use strict';
// Zero-paid candidate scouting. Ranked leads are a hypothesis about likely
// completion, not evidence that their images/facts are already approved.
// Scan in bounded batches for future whole-country work, never 500 paid probes.
const fs=require('node:fs'),path=require('node:path');
const {atomic,read}=require('../route-area-review.cjs');
const commons=require('./route-commons-media.cjs');
const wd=require('./route-smart-source-discovery.cjs');
const proof=require('./route-luna-evidence-proof.cjs');
const sitePolicy=require('./route-luna-site-policy.cjs');
const originalImages=require('./route-luna-original-image-leads.cjs');
const originalSourceLinks=require('./route-area-source-fetch.cjs');
const sourceWeb=require('./route-source-research.cjs');
const {pinnedFetch}=require('./route-public-https.cjs');
const wikiThrottle=require('./route-luna-wikimedia-throttle.cjs');
function candidateKey(p){return p.candidate_ref||p.source_url||p.name;}
function officialHints(p,found=[]){
  const list=[p.source_tags?.website,p.source_tags?.['contact:website'],
    p.source_tags?.['operator:website'],...(p.lead_source_urls||[]),
    ...found.map(x=>x.url)].filter(Boolean);
  return [...new Set(list.filter(proof.authoritativeSource)
    .filter(url=>{
      try{
        const u=new URL(url);
        // A UNESCO property-wide heritage listing is identity context, not
        // site-specific visitor hours or admission evidence.
        return !(u.hostname==='whc.unesco.org'&&/^\/en\/list\/\d+\/?$/.test(u.pathname));
      }catch{return false;}
    }))];
}
function score(record){
  const media=Number(record?.commons_license_candidates||0);
  const original=Number(record?.commons_name_matched||0);
  const official=Number(record?.official_link_hints||0);
  const localGov=Number(record?.provincial_government_url_hints||0);
  const errors=Number(record?.provider_errors||0);
  // Missing official URLs are a risk, NOT a hard filter: they can be
  // discovered later by Luna once there is enough visual evidence.
  const readable=Number(record?.readable_named_source_pages||0);
  const visitorTypes=Number(record?.plausible_visitor_fact_types||0);
  const scanned=record?.free_source_scan_version===2;
  const kind=record?.site_type||'unknown';
  const imageEvidence=Math.min(6,media)*5+Math.min(5,original)*3;
  const identityEvidence=Math.min(2,readable)*19;
  const visitEvidence=Math.min(3,visitorTypes)*13;
  const sourceLinkEvidence=(official>0?8:0)+(localGov>0?8:0);
  const culturalOrNatural=['nature','cultural'].includes(kind);
  const sourceRisk=scanned&&readable===0?(culturalOrNatural?12:24):0;
  // Missing machine-readable fields is not evidence of missing visitor facts.
  // Neutral original passages will be interpreted by the existing model.
  const operationalRisk=0;
  // A large gallery is NOT a reason to spend when identity and accessible
  // source pages failed. Conversely, wilderness sites need no fee schedule.
  return Math.round(imageEvidence+identityEvidence+visitEvidence+
    sourceLinkEvidence+(record?.wikidata_matched?4:0)-
    sourceRisk-operationalRisk-Math.min(12,errors*2));
}
// Wikipedia language links are authoritative for article equivalence. Never
// merge two nearby temples merely because their GPS points overlap.
function normalizeWikiTitle(s){return String(s||'').normalize('NFKC')
  .replace(/\s*\([^)]*\)\s*$/u,'').replace(/[_\s]+/gu,' ').trim().toLowerCase();}
function km(a,b){
  const lat=(Number(a.latitude)+Number(b.latitude))*Math.PI/360;
  return Math.hypot((a.latitude-b.latitude)*111,
    (a.longitude-b.longitude)*111*Math.cos(lat));
}
async function wikipediaSignals(place,{fetchImpl=fetch}={}){
  const m=String(place.candidate_ref||'').match(/^wikipedia:(en|th)\/(\d+)$/);
  if(!m)return {language_links:[],official_urls:[]};
  const lang=m[1],id=m[2];
  const url=new URL('https://'+lang+'.wikipedia.org/w/api.php');
  for(const [k,v] of Object.entries({
    action:'query',prop:'langlinks|extlinks',pageids:id,
    lllang:lang==='en'?'th':'en',lllimit:'100',
    ellimit:'100',format:'json',formatversion:'2'
  }))url.searchParams.set(k,v);
  const response=await wikiThrottle.request(url.toString(),{fetchImpl});
  if(!response.ok)throw Error('Wikipedia metadata HTTP '+response.status);
  const data=await response.json();
  const page=data?.query?.pages?.[0];
  if(!page||page.missing)return {language_links:[],official_urls:[]};
  const languages=(page.langlinks||[]).filter(x=>x&&typeof x.title==='string')
    .map(x=>({lang:x.lang,title:x.title}));
  const officials=(page.extlinks||[]).map(x=>x.url||x['*'])
    .filter(proof.authoritativeSource);
  return {language_links:languages,official_urls:[...new Set(officials)]};
}
async function mergeWikipediaLanguages(candidates,{lookupFn=wikipediaSignals,
  checkpointFile,maxLookups=80}={}){
  if(!Array.isArray(candidates))throw Error('Candidates not an array');
  const state=checkpointFile&&fs.existsSync(checkpointFile)?
    read(checkpointFile):{schema:1,entries:{},retry_after_by_ref:{}};
  if(state.schema!==1||!state.entries)throw Error('Invalid Wikipedia equivalence cache');
  state.retry_after_by_ref=state.retry_after_by_ref||{};
  let calls=0;
  for(const p of candidates.filter(x=>/^wikipedia:en\/\d+$/.test(x.candidate_ref))
    .slice(0,maxLookups)){
    if(state.entries[p.candidate_ref])continue;
    const retryAt=Date.parse(state.retry_after_by_ref[p.candidate_ref]||'');
    if(Number.isFinite(retryAt)&&retryAt>Date.now())continue;
    let record;
    try{record=await lookupFn(p);}catch(error){
      if(wikiThrottle.isTransient(error)){
        state.retry_after_by_ref[p.candidate_ref]=error.retry_at||
          new Date(Date.now()+30000).toISOString();
        calls++;
        if(checkpointFile)atomic(checkpointFile,state);
        continue; // A temporary 429 is NEVER a permanent "no sources".
      }
      record={language_links:[],official_urls:[],
        error:String(error.message||error).slice(0,100)};
    }
    delete state.retry_after_by_ref[p.candidate_ref];
    state.entries[p.candidate_ref]=record;
    calls++;
    if(checkpointFile)atomic(checkpointFile,state);
  }
  const ignored=new Set();
  const kept=candidates.map(p=>({...p}));
  const merged=[];
  for(const en of kept.filter(p=>/^wikipedia:en\/\d+$/.test(p.candidate_ref))){
    const signal=state.entries[en.candidate_ref];
    if(signal?.official_urls?.length)
      en.lead_source_urls=[...new Set([...(en.lead_source_urls||[]),
        ...signal.official_urls])];
    const linked=(signal?.language_links||[]).filter(l=>l.lang==='th');
    for(const link of linked){
      const thai=kept.find(p=>!ignored.has(p.candidate_ref)&&
        /^wikipedia:th\/\d+$/.test(p.candidate_ref)&&
        normalizeWikiTitle(p.name)===normalizeWikiTitle(link.title)&&km(p,en)<=2);
      if(!thai)continue;
      en.aliases=[...new Set([...(en.aliases||[]),thai.name,
        ...(thai.aliases||[])])];
      en.original_name=thai.original_name||thai.name;
      en.cross_language_refs=[...new Set([...(en.cross_language_refs||[]),
        thai.candidate_ref])];
      if(thai.lead_source_urls?.length)
        en.lead_source_urls=[...new Set([...(en.lead_source_urls||[]),
          ...thai.lead_source_urls])];
      ignored.add(thai.candidate_ref);
      merged.push({canonical:en.candidate_ref,duplicate:thai.candidate_ref});
    }
  }
  return {candidates:kept.filter(p=>!ignored.has(p.candidate_ref)),
    merged,lookups:calls};
}
const sourceFailure=require('./route-source-failure.cjs').classify;
async function probeSourcePage(url,place,{fetchPage=sourceWeb.safeFetch,beforeRedirect=null,robotCache=new Map()}={}){
  const clean=sourceWeb.cleanUrl(url);
  if(!clean)return {url,status:'invalid_url',readable:false,
    identity_match:false,visitor_fields:[]};
  // Our source fetch pipeline intentionally handles only readable HTML/Text.
  // A PDF must not be counted as a usable source during the FREE scout.
  const format=require('./route-source-failure.cjs').formatStatus(clean);
  if(format)return {url:clean,status:format,readable:false,identity_match:false,
    visitor_fields:[],reason:'not_html_text'};
  let page;
  try{page=await fetchPage(clean,{fetchImpl:pinnedFetch,
    robotCache,includeRawHtml:true,semanticSourceContext:true,
    requestTimeoutMs:5500,beforeRedirect});}
  catch(error){
    if(['LOCAL_SOURCE_REPLAY','LOCAL_SEARCH_ALREADY_ATTEMPTED','SOURCE_PREFLIGHT_DEFERRED'].includes(error.code))throw error;
    return {url:clean,status:sourceFailure(error),readable:false,
      identity_match:false,visitor_fields:[],reason:String(error.message||error).slice(0,110),
      ...(error.retry_after_at?{retry_after_at:error.retry_after_at,retry_url:error.retry_url}:{}),
      ...(error.source_failure_url?{source_failure_url:error.source_failure_url}:{})};
  }
  // Save the actual freely fetched original snippets and page hash, not
  // merely a score that later forces another fetch of the same page.
  const at=new Date().toISOString();
  const record={...sourceWeb.sourceToRecord({origin:'luna_free_original_preflight'},
    {...place,id:place.candidate_ref},page,at,{semantic:true}),
    // Retain the original identity excerpt for exact venue and closure checks.
    identity_excerpt:String(page.semantic_text_regions?.main??page.text??'').slice(0,2400),
    identity_verification_mode:'original_html_body_and_specific_url_unreviewed'};
  const evaluation=sitePolicy.sourceAssessment([record],place);
  const match=evaluation.name_matched_pages>0;
  return {url:clean,status:match?
    (evaluation.visit_excerpt_hints?'named_page_with_operational_leads':'named_page_no_operational_leads'):
    'readable_but_not_proven_same_venue',
    readable:true,identity_match:match,
    visitor_fields:match?evaluation.visit_fields:[],
    page_sha256:page.sha256,
    // Same-host, relevant visitor/culture links only; no general crawler and
    // no bypass of robots, TLS, copyright or venue attribution.
    same_site_links:match?originalSourceLinks.relevantLinks(
      page.raw_html,page.url,{limit:6}).map(x=>x.url):[],
    // These are UNVERIFIED publisher-suggested visuals, not licensed images.
    original_media_leads:match?originalImages.originalImageLeads(page.raw_html,{
      pageUrl:page.url,pageSha256:page.sha256,maxLeads:12,
      placeName:place.name,aliases:[place.original_name,...(place.aliases||[])]}):[],
    original_source_record:match?record:null,
    unconfirmed_original_source_record:match?null:record};
}
async function scout(place,{contact=process.env.ROUTE_WIKIMEDIA_CONTACT,
  commonsFn=commons.commonsSearch,wdFn=wd.wikidataLookup,
  wikiFn=wikipediaSignals,probeFn=probeSourcePage,now=()=>Date.now(),root=null}={}){
  const queries=commons.queryPlan(place,{maxQueries:2});
  const pictures=new Map(),matched=new Set(),errors=[];
  for(const query of queries){
    try{
      const raw=await commonsFn(query,{contact,count:17});
      for(const p of commons.fromApi(raw,place,{checkedAt:new Date(now()).toISOString()})){
        if(!proof.licenseClaim(p))continue;
        pictures.set(p.file_sha1||p.source_url,p);
        if(p.identity_status==='name_match_requires_visual_review')matched.add(p.file_sha1||p.source_url);
      }
    }catch(error){errors.push(('commons:'+String(error.message||error)).slice(0,100));}
  }
  let foundLinks=[];
  try{
    foundLinks=await wdFn(place);
    if(!Array.isArray(foundLinks))foundLinks=[];
  }catch(error){errors.push(('wikidata:'+String(error.message||error)).slice(0,100));}
  let wiki={language_links:[],official_urls:[]},transientWiki=null;
  try{wiki=await wikiFn(place);}
  catch(error){
    errors.push(('wikipedia:'+String(error.message||error)).slice(0,100));
    if(wikiThrottle.isTransient(error))
      transientWiki=error.retry_at||new Date(Date.now()+30000).toISOString();
  }
  const official=officialHints({...place,lead_source_urls:[
    ...(place.lead_source_urls||[]),...(wiki.official_urls||[])]},foundLinks);
  const profile=sitePolicy.classify(place);
  // A FREE attempt at relevant original pages belongs in the preflight.
  // The fetched result is only a lead, not a verified fact or legal approval.
  const urls=[...new Set([...official,
    ...(official.length?[]:[place.source_url])].filter(Boolean))].sort((a,b)=>sitePolicy.searchPriority(a,place)-sitePolicy.searchPriority(b,place)).slice(0,2);
  const probes=[];
  for(const url of urls){
    try{
      const preflight=require('./route-luna-source-preflight.cjs');
      const result=await preflight.original(root,place,url,async (beforeRedirect,robotCache)=>({
        probe:await probeFn(url,place,{beforeRedirect,robotCache})}),{now});
      probes.push(preflight.asProbe(result,place,url));
    }
    catch(error){probes.push({url,status:sourceFailure(error),
      readable:false,identity_match:false,visitor_fields:[],
      reason:String(error.message||error).slice(0,110)});}
  }
  const named=probes.filter(p=>p.readable&&p.identity_match);
  const visitorFields=[...new Set(named.flatMap(p=>p.visitor_fields||[]))];
  const record={candidate_ref:candidateKey(place),
    checked_at:new Date(now()).toISOString(),
    commons_license_candidates:pictures.size,
    commons_name_matched:matched.size,
    official_link_hints:official.length,official_urls:official.slice(0,4),
    provincial_government_url_hints:official.filter(url=>{
      try{return new URL(url).hostname.endsWith('.go.th');}
      catch{return false;}
    }).length,
    wikidata_matched:foundLinks.length>0,
    transient_retry_at:transientWiki,
    site_type:profile.type,
    free_source_scan_version:2,
    source_pages_probed:probes.length,
    readable_named_source_pages:named.length,
    plausible_visitor_fact_types:visitorFields.length,
    plausible_visitor_fields:visitorFields,
    original_page_probes:probes.map(p=>({url:p.url,status:p.status,
      readable:p.readable,identity_match:p.identity_match,
      visitor_fields:p.visitor_fields||[],reason:p.reason||null})),
    original_source_records:named.map(p=>p.original_source_record)
      .filter(Boolean).slice(0,2),
    provider_errors:errors.length,errors,
    confirmed_ready:0,paid_eur:0,reviewed_images:0};
  record.score=score(record);
  return record;
}
async function rankCandidates(candidates,{checkpointFile,scoutFn=scout,
  maxScouts=60}={}){
  if(!Array.isArray(candidates)||!candidates.length)return {ordered:[],records:[]};
  if(!Number.isSafeInteger(maxScouts)||maxScouts<1||maxScouts>5000)
    throw Error('Invalid free scouting batch size');
  const state=checkpointFile&&fs.existsSync(checkpointFile)?
    read(checkpointFile):{schema:1,engine:'route-free-success-likelihood-v2',entries:{}};
  if(state.schema!==1||!state.entries||Array.isArray(state.entries))
    throw Error('Scouting checkpoint invalid');
  // Preserve input index for stable queue names. Only NEW jobs should sort
  // before creating their first paid place directory.
  let attempted=0;
  for(const place of candidates.slice(0,maxScouts)){
    const key=candidateKey(place);
    if(state.entries[key]?.free_source_scan_version===2&&
       (!state.entries[key].transient_retry_at||
        Date.parse(state.entries[key].transient_retry_at)>Date.now()))continue;
    let result;
    try{result=await scoutFn(place,{root:checkpointFile?path.dirname(checkpointFile):null});}
    catch(error){
      result={candidate_ref:key,commons_license_candidates:0,commons_name_matched:0,
        official_link_hints:officialHints(place).length,provider_errors:1,
        site_type:sitePolicy.classify(place).type,free_source_scan_version:2,
        readable_named_source_pages:0,plausible_visitor_fact_types:0,
        errors:[String(error.message||error).slice(0,120)]};
    }
    result.score=score(result);
    state.entries[key]=result;
    attempted++;
    if(checkpointFile)atomic(checkpointFile,state);
  }
  const order=candidates.map((p,i)=>({
    place:p,index:i,preflight:state.entries[candidateKey(p)]||
      {score:0,unchecked:true}
  }));
  order.sort((a,b)=>Number(b.preflight.score||0)-Number(a.preflight.score||0)||
    a.index-b.index);
  return {ordered:order.map(x=>x.place),
    records:order.map(x=>({candidate_ref:candidateKey(x.place),
      name:x.place.name,score:x.preflight.score||0,
      photo_license_leads:x.preflight.commons_license_candidates||0,
      official_source_leads:x.preflight.official_link_hints||0,
      original_pages_read_and_matching:x.preflight.readable_named_source_pages||0,
      usable_visitor_fact_kinds:x.preflight.plausible_visitor_fact_types||0,
      source_probe_statuses:(x.preflight.original_page_probes||[]).map(p=>p.status),
      content_profile:x.preflight.site_type||'unknown',
      unchecked:x.preflight.unchecked===true})),
    newly_scouted:attempted,total_free_scouted:Object.keys(state.entries).length};
}
module.exports={scout,score,rankCandidates,officialHints,candidateKey,
  wikipediaSignals,mergeWikipediaLanguages,normalizeWikiTitle,
  probeSourcePage,sourceFailure};

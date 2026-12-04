'use strict';
// Shared entry point for original HTML/text. All decisions before the GET
// are local, except the existing mandatory DNS/TLS/robots transport checks.
// No additional HEAD, model call, topical filtering or source-quality gate.
const failures=require('./route-source-failure.cjs');
const memory=require('./route-luna-place-search-memory.cjs');
const cache=require('./route-luna-source-cache.cjs');
const {cleanUrl}=require('./route-source-research.cjs');
const {isGoogleMapsContentUrl}=require('./route-luna-preferred-source-sites.cjs');
const robotsByRun=new Map();
function robotCache(root){
  if(!root)return new Map();
  if(!robotsByRun.has(root))robotsByRun.set(root,new Map());
  return robotsByRun.get(root);
}
function inspect(root,place,value,{now=Date.now(),maxAgeMs=24*60*60*1000,allowTransientRetry=false}={}){
  const url=cleanUrl(value);
  if(!url)return {action:'skip',status:'source_unsafe_host',url:null};
  if(isGoogleMapsContentUrl(url))return {action:'skip',status:'source_provider_policy_excluded',url};
  const format=failures.formatStatus(url);
  if(format)return {action:'skip',status:format,url};
  const key=memory.sourceKey(url);
  const prior=memory.lookup(root,place,'information',key);
  const retry=memory.lookup(root,place,'information',key+'|explicit_transient_retry_1');
  if(retry?.result)return {action:'reuse',url,result:retry.result,origin:'local_search_memory'};
  // One explicit free source retry inside an existing scout retry slot.
  // Never retry TLS/certificate, denied, robots, unsafe-host or format errors.
  const transient=prior?.status==='failed'&&['source_server_error','source_rate_limited','source_network_timeout'].includes(failures.canonical(prior.error_class));
  if(prior?.result&&!(allowTransientRetry&&transient&&!retry))
    return {action:'reuse',url,result:prior.result,origin:'local_search_memory'};
  // A durable original can also serve a compacted successful B4 journal.
  const record=root?cache.findUrl(root,url,place):null;
  if(record&&cache.recentObservation(record,now,maxAgeMs))
    return {action:'reuse',url,result:{record},origin:'shared_original_cache'};
  const blocked=root?cache.blockedProbe(root,place,url,{now}):null;
  if(prior){
    const checkedAt=Date.parse(prior.finished_at||prior.started_at||'');
    const due=Number.isFinite(checkedAt)&&now>=checkedAt+20*60*1000;
    if(allowTransientRetry&&transient&&!retry&&due&&!blocked)
      return {action:'fetch',url,retryTransient:true};
    if(allowTransientRetry&&transient&&!retry&&(blocked||!due))
      return {action:'skip',url,status:blocked?.status||failures.canonical(prior.error_class),
        retry_after_at:new Date(Math.max(Number.isFinite(checkedAt)?checkedAt+20*60*1000:now,Date.parse(blocked?.retry_after_at||'')||0)).toISOString(),
        origin:'technical_backoff'};
    return {action:'skip',url,status:'local_preflight_skipped',origin:'local_search_memory'};
  }
  if(blocked)return {action:'skip',url,status:failures.canonical(blocked.status),origin:'technical_cache',
    retry_after_at:blocked.retry_after_at,retry_url:blocked.retry_origin||blocked.url};
  return {action:'fetch',url};
}
function refusal(decision){
  return failures.error(decision.status,'Originalquelle technisch zurückgestellt: '+decision.status,
    'SOURCE_PREFLIGHT_DEFERRED',{preflight_decision:decision,
    ...(decision.retry_after_at?{retry_after_at:decision.retry_after_at,retry_url:decision.retry_url}:{})});
}
function remember(root,place,url,status,details={},now=Date.now()){
  if(root&&failures.isUrlFailure(status)){
    // A redirect can land on another publisher. Record the failure at
    // the actual attempted page, not at an unrelated alias. Retry-After
    // retains its real origin independently (including robots.txt).
    const failed=cleanUrl(details.source_failure_url)||url;
    cache.rememberProbe(root,place,failed,{status,retry_after_at:details.retry_after_at,
      retry_url:details.retry_url},{now});
  }
}
async function original(root,place,value,fn,options={}){
  const now=options.now||Date.now;
  const decision=inspect(root,place,value,{...options,now:now()});
  if(decision.action==='reuse')return {...decision.result,preflight_reused:true};
  if(decision.action==='skip')throw refusal(decision);
  const url=decision.url;
  try{
    const result=await memory.original(root,place,url,async reserveRedirect=>{
      const beforeRedirect=next=>{
        const checked=inspect(root,place,next,{...options,allowTransientRetry:false,now:now()});
        if(checked.action==='reuse'){
          throw Object.assign(Error('Reuse original redirect target'),{code:'LOCAL_SOURCE_REPLAY',result:{...checked.result,preflight_reused:true}});
        }
        if(checked.action==='skip')throw refusal(checked);
        reserveRedirect(next);
      };
      return fn(beforeRedirect,robotCache(root));
    },{retryTransient:decision.retryTransient===true});
    const probe=result?.probe;
    if(probe&&!probe.readable&&!result.preflight_reused)
      remember(root,place,url,failures.canonical(probe.status),probe,now());
    // Original content is retained by its owning caller. In particular a
    // source for another place is not promoted into a verified venue here.
    return result;
  }catch(error){
    // A cached refusal is not another provider failure/learning observation.
    if(!['SOURCE_PREFLIGHT_DEFERRED','LOCAL_SEARCH_ALREADY_ATTEMPTED','LOCAL_SOURCE_REPLAY','HTTP_REQUEST_BUDGET_EXHAUSTED'].includes(error.code))
      remember(root,place,url,failures.classify(error),error,now());
    throw error;
  }
}
function asProbe(result,place,url){
  if(result?.probe&&!result.preflight_reused)return result.probe;
  const record=memory.recordOf(result);
  if(!record&&result?.probe)return {...result.probe,identity_match:false,reused_from_cache:false};
  const check=require('./route-luna-site-policy.cjs').sourceAssessment(record?[record]:[],place);
  const match=Boolean(check.name_matched_pages);
  return {url,status:match?'named_original_reused_from_fetched_page_cache':'readable_but_not_proven_same_venue',
    readable:Boolean(record),identity_match:match,visitor_fields:check.visit_fields||[],
    original_source_record:match?record:null,unconfirmed_original_source_record:match?null:record,
    ...(match?{same_site_links:(result?.links||result?.probe?.same_site_links||[]).map(x=>typeof x==='string'?x:x.url),
      page_sha256:record.page_sha256,
      original_media_leads:result?.probe?.original_media_leads||[]}:{}),reused_from_cache:match};
}
module.exports={inspect,original,robotCache,asProbe};

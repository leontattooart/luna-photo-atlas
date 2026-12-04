'use strict';
// Payment firewall for GPT web-search tool. Not a prompt instruction:
// physical charged() calls are forbidden once the durable quota is consumed.
// A second search needs a remaining gap and a genuinely different strategy.
// A settled zero-result search is not itself a reason to stop.
const fs=require('node:fs'),path=require('node:path');
const {atomic,read}=require('../route-area-review.cjs');
const crypto=require('node:crypto');
const FILE='luna-web-search-allowance.json';
const MAX_PAID_SEARCHES=2;
const DEFAULT_SEARCHES=1;
// Exactly the statuses returned BEFORE any network request by the existing
// budget/time wrappers. Unknown provider statuses never belong here.
const PRECHARGE_REFUSALS=new Set(['budget_exhausted','time_budget_exhausted',
  'quality_allowance_exhausted','rescue_allowance_exhausted','reserved_for_remaining_fixed_places',
  'reserved_for_other_fixed_places_or_final_quality']);
function isPrechargeRefusal(status){return PRECHARGE_REFUSALS.has(status);}
function file(dir){return path.join(dir,FILE);}
function load(dir){
  if(!fs.existsSync(file(dir))){
    const historic=path.join(dir,'luna-extra-sources.json');
    const evidence=fs.existsSync(historic)?read(historic):{rounds:[]};
    const seen=new Set();
    const prior=(evidence.rounds||[]).filter(x=>
      x?.search_response_id||x?.call_status||x?.search_status).filter(x=>{
      if(seen.has(x.round))return false;
      seen.add(x.round);return true;});
    return {schema:1,cached_queries:[],version:'source-gate-v2',
      searches:prior.map(x=>({round:x.round,
        request_signature:'legacy_round_'+x.round,
        targeted_fields:['historical_unknown'],
        status:'legacy_spend_preserved_for_resume',
        useful_source_gain:false,new_meaningful_fields:0,
        found_fields:[],reserved_at:null}))};
  }
  const d=read(file(dir));
  if(d.schema!==1||!Array.isArray(d.searches))throw Error('Malformed paid web-search allowance');
  return d;
}
const questionKey=value=>String(value||'').normalize('NFKC').toLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu,' ').trim();
const targetDigest=(need,question)=>crypto.createHash('sha256').update(JSON.stringify([
  [...new Set(need)].sort(),questionKey(question)
])).digest('hex');
function signature(place,goal,_attempted,{strategy=null,question=null}={}){
  // A larger exclusion list, round number or punctuation-only variation
  // cannot turn an old failed plan into a new billable search.
  return crypto.createHash('sha256').update(JSON.stringify({
    place_ref:place?.candidate_ref||place?.place_ref,
    target:targetDigest(goal,question),strategy
  })).digest('hex');
}
const STRATEGIES=[
 ['operator','venue operator and named local source'],
 ['municipal','municipal or regional tourism'],
 ['heritage','heritage authority'],
 ['local_language','local-language destination accounts'],
 ['independent','reputable independent attraction profile'],
 ['cultural','academic or cultural reference'],
 ['documentation','original named place documentation']
];
function nextStrategy(state,need,question=null,{excludedStrategies=[]}={}){
  if(!need?.length)return null;
  const targetKey=targetDigest(need,question);
  const legacyKey=crypto.createHash('sha256').update(JSON.stringify([
    [...new Set(need)].sort(),String(question||'').normalize('NFKC').trim().toLowerCase()
  ])).digest('hex');
  const tried=new Set(state.searches.filter(x=>x.target_key===targetKey||x.target_key===legacyKey||
    (x.question!=null&&targetDigest(x.targeted_fields||[],x.question)===targetKey)).map(x=>x.strategy));
  if(!Array.isArray(excludedStrategies)||excludedStrategies.some(x=>!STRATEGIES.some(s=>s[0]===x)))throw Error('Invalid coordinator source exclusion');
  for(const id of excludedStrategies)tried.add(id);
  const option=STRATEGIES.find(([id])=>!tried.has(id));
  return option?{id:option[0],angle:option[1],targetKey}:null;
}
function permit(state,{need=[],alreadyComplete=false,requestSig=null,fixedFive=false,strategy=null,
    strategyAware=false,targetKey=null,question=null}={}){
  if(alreadyComplete)return {allowed:false,reason:'already_product_ready'};
  if(!Array.isArray(need)||!need.length)
    return {allowed:false,reason:'no_specific_missing_claim_to_research'};
  if(strategyAware){
    if(state.searches.some(x=>!['settled','settled_unusable_citations_salvaged','unusable_paid','legacy_spend_preserved_for_resume'].includes(x.status)))
      return {allowed:false,reason:'prior_search_not_safely_settled'};
    if(!strategy||!targetKey||state.searches.some(x=>x.target_key===targetKey&&x.strategy===strategy))
      return {allowed:false,reason:'source_strategies_exhausted_or_duplicate'};
  }
  if(!strategyAware&&!fixedFive&&state.searches.length>=MAX_PAID_SEARCHES)
    return {allowed:false,reason:'absolute_two_web_searches_per_place_cap'};
  if(fixedFive&&!strategyAware&&strategy&&state.searches.some(x=>x.strategy===strategy&&
    targetDigest(x.targeted_fields||[],x.question)===targetDigest(need,question)))
    return {allowed:false,reason:'duplicate_search_plan'};
  if(requestSig&&state.searches.some(x=>x.request_signature===requestSig))
    return {allowed:false,reason:'duplicate_search_plan'};
  if(!strategyAware&&!fixedFive&&state.searches.length>=DEFAULT_SEARCHES){
    const prior=state.searches[0];
    if(!['settled','settled_unusable_citations_salvaged'].includes(prior.status))
      return {allowed:false,reason:'prior_search_not_safely_settled'};
    if(!prior.useful_source_gain&&(!strategy||!prior.strategy||strategy===prior.strategy))
      return {allowed:false,reason:'no_distinct_alternative_strategy'};
    const outstanding=need.filter(k=>!(prior.found_fields||[]).includes(k));
    if(!outstanding.length)
      return {allowed:false,reason:'initial_search_satisfied_target'};
  }
  return {allowed:true,reason:fixedFive?'fixed_five_budget_led_search':
    state.searches.length?'one_distinct_targeted_followup':'one_targeted_search'};
}
// The completion and Premium counters are not interchangeable. Free-only
// rounds may create gaps; the next paid stage must not alias an old receipt.
function nextPaidRound(dir,requested=1){
  const used=load(dir).searches.map(x=>x.round);
  const ledgerFile=path.join(dir,'paid-calls.json');
  if(fs.existsSync(ledgerFile))for(const e of Object.values(read(ledgerFile).entries||{})){
    const match=/^source_deep_search_(\d+)$/u.exec(e?.kind||'');
    if(match)used.push(Number(match[1]));
  }
  let round=Number.isSafeInteger(requested)&&requested>0?requested:1;
  for(const n of used)if(Number.isSafeInteger(n)&&n>=round)round=n+1;
  if(!Number.isSafeInteger(round))throw Error('Invalid paid source round');
  return round;
}
function readPaidLedger(dir){
  const filename=path.join(dir,'paid-calls.json');
  if(!fs.existsSync(filename))return null;
  const ledger=read(filename);
  if(ledger?.schema!==1||!ledger.entries||Array.isArray(ledger.entries)||typeof ledger.entries!=='object')
    throw Error('FINANCIAL_STATE_UNSAFE: malformed paid ledger');
  return ledger;
}
function ledgerDigest(ledger){return crypto.createHash('sha256').update(JSON.stringify(ledger)).digest('hex');}
function reserve(dir,{round,requestSignature,requestSha=null,need,fixedFive=false,strategy=null,strategyAware=false,targetKey=null,question=null,durableIntent=false}={}){
  const state=load(dir);
  if(strategyAware&&(!Number.isSafeInteger(round)||round<1||nextPaidRound(dir,round)!==round))
    return {allowed:false,reason:'duplicate_paid_source_round'};
  const decision=permit(state,{need,requestSig:requestSignature,fixedFive,strategy,strategyAware,targetKey,question});
  if(!decision.allowed)return decision;
  const item={round,request_signature:requestSignature,
    ...(requestSha?{request_sha256:requestSha}:{}),
    targeted_fields:[...need],strategy,...(question?{question:questionKey(question)}:{}),...(targetKey?{target_key:targetKey}:{}),status:'reserved_before_api_call',
    useful_source_gain:false,new_meaningful_fields:0,
    found_fields:[],reserved_at:new Date().toISOString()};
  if(durableIntent){
    if(!/^[a-f0-9]{64}$/u.test(requestSha||''))throw Error('D11 requires exact request SHA');
    const filename=path.join(dir,'paid-calls.json');
    let ledger=readPaidLedger(dir);
    if(!ledger){ledger={schema:1,entries:{}};atomic(filename,ledger);}
    if(ledger.entries[requestSha]||Object.values(ledger.entries).some(e=>e?.kind==='source_deep_search_'+round))
      throw Error('FINANCIAL_STATE_UNSAFE: intent collides with existing reservation');
    item.precharge_ledger_sha256=ledgerDigest(ledger);
  }
  state.searches.push(item);
  atomic(file(dir),state);
  return {allowed:true,item,reason:decision.reason};
}
function settle(dir,round,{status,foundFields=[],newEvidence=0,urls=[]}={}){
  const state=load(dir);
  const item=state.searches.find(x=>x.round===round);
  if(!item)throw Error('Cannot settle paid tool search without durable reservation');
  if(isPrechargeRefusal(status)&&item.status==='reserved_before_api_call'){
    // Preserve the refused plan for diagnosis, but do not consume a paid
    // search quota for an action that provably never left the process.
    state.nonbillable_refusals=[...(state.nonbillable_refusals||[]),
      {...item,status,settled_at:new Date().toISOString()}].slice(-30);
    state.searches=state.searches.filter(x=>x!==item);
    atomic(file(dir),state);return item;
  }
  item.status=status||'unknown_charge_requires_reconciliation';
  item.new_meaningful_fields=Number(newEvidence)||0;
  item.found_fields=[...new Set(foundFields||[])];
  item.useful_source_gain=item.status==='settled'&&item.new_meaningful_fields>0;
  item.cited_original_urls=[...new Set(urls)].slice(0,6);
  item.settled_at=new Date().toISOString();
  atomic(file(dir),state);
  return item;
}
function pendingSearch(dir,{recoverIntent=false}={}){
  const pending=load(dir).searches.filter(x=>['reserved_before_api_call','unknown_charge_requires_reconciliation','reserved_unknown'].includes(x.status));
  if(!pending.length)return null;
  if(pending.length!==1)return {status:'reserved_unknown'};
  const item=pending[0],file=path.join(dir,'paid-calls.json');
  let ledger;
  try{ledger=readPaidLedger(dir);}catch{return {item,status:'reserved_unknown'};}
  const matches=Object.entries(ledger?.entries||{}).filter(([,x])=>x?.kind==='source_deep_search_'+item.round);
  if(!matches.length&&ledger&&item.status==='reserved_before_api_call'&&
     /^[a-f0-9]{64}$/u.test(item.request_sha256||'')&&
     item.precharge_ledger_sha256===ledgerDigest(ledger)&&!ledger.entries[item.request_sha256]){
    // Only the unchanged, durable baseline proves no reservation was made.
    // Unknown, missing or malformed ledgers and legacy intents stay blocked.
    if(!recoverIntent)return {item,status:'unstarted_intent'};
    const state=load(dir);
    state.unstarted_intents=[...(state.unstarted_intents||[]),
      {...item,status:'proved_no_provider_reservation',recovered_at:new Date().toISOString()}];
    state.searches=state.searches.filter(x=>x.round!==item.round);
    atomic(path.join(dir,FILE),state);
    return null;
  }
  if(matches.length!==1||item.request_sha256&&matches[0][0]!==item.request_sha256)
    return {item,status:'reserved_unknown'};
  const entry=matches[0][1];
  if(item.precharge_ledger_sha256&&['settled','settled_unusable'].includes(entry.status)&&
     (!Number.isFinite(entry.reserved_max_usd)||entry.reserved_max_usd<0||
      !Number.isFinite(entry.cost_usd)||entry.cost_usd<0||entry.cost_usd>entry.reserved_max_usd+1e-9||
      (entry.status==='settled_unusable'&&!entry.provider_receipt)))
    return {item,status:'reserved_unknown'};
  if(entry.status==='settled'&&entry.response)
    return {item,status:'settled',response:{status:'settled',...entry.response}};
  if(entry.status==='settled_unusable')
    return {item,status:'settled_unusable',response:{status:'unusable_paid',error:entry.error,
      source_citations:entry.provider_receipt?.verified_web_citation_urls||[]}};
  return {item,status:'reserved_unknown'};
}
// A new D11 intent is also checked by the package-wide financial firewall.
function unsafeDurableIntent(dir){
  const state=load(dir);
  const hasPending=state.searches.some(x=>x.precharge_ledger_sha256&&
    ['reserved_before_api_call','unknown_charge_requires_reconciliation','reserved_unknown'].includes(x.status));
  if(!hasPending)return false;
  const pending=pendingSearch(dir);
  return !pending||!['unstarted_intent','settled','settled_unusable'].includes(pending.status);
}
function paidSearchCount(dir){return load(dir).searches.length;}
module.exports={file,load,permit,signature,reserve,settle,pendingSearch,nextPaidRound,paidSearchCount,isPrechargeRefusal,nextStrategy,STRATEGIES,
  MAX_PAID_SEARCHES,DEFAULT_SEARCHES,unsafeDurableIntent};

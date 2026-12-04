'use strict';
// Cooperative guard for a five-place paid research invocation. It never
// authorizes a call and never edits receipts or historical checkpoints.
// A separate shell timeout is the hard wall-clock safety net.
const fs=require('node:fs'),path=require('node:path');
const FIVE_PLACE_LIMIT_MS=20*60*1000;
const PER_PLACE_LIMIT_MS=FIVE_PLACE_LIMIT_MS/5;
const CLOCK_FILE='luna-fixed-cohort-time-budget.json';
const MIN_SAFE_PAID_REQUEST_WINDOW_MS=30000;
const ENV='ROUTE_LUNA_DEADLINE_UNIX_MS';
function deadline(env=process.env){
  const raw=env[ENV];
  if(raw===undefined||raw==='')return null;
  const ms=Number(raw);
  if(!Number.isSafeInteger(ms)||ms<1_600_000_000_000)
    throw Error('Invalid Luna paid runtime deadline');
  return ms;
}
// The new policy cannot gain time from a missing or extended process env.
// This is an additional paid-start guard, not a new clock or authorization.
// L20.3: campaign clock length is bound to the immutable manifest. Only an
// adaptive replacement manifest may carry 40 minutes; all others stay 20.
function campaignLimitMs(root){
 const manifest=require('./route-luna-budget-policy.cjs').readCampaignBudget(root);
 return require('./route-luna-coordinator-mode.cjs').timeLimitMinutes(manifest)*60*1000;
}
function mayBeginCampaignPaid(root,{env=process.env,now=Date.now}={}){
 const manifest=require('./route-luna-budget-policy.cjs').readCampaignBudget(root);
 // L20.10a/L20.3: adaptive replacement may start a new charge only under the
 // separate explicit L20.3 live authorization inherited by every worker.
 const mode=require('./route-luna-coordinator-mode.cjs');
 if(mode.replacementEnabled(manifest)&&(!mode.liveAdaptive(env)||mode.requested(env)!==true))return false;
 if(!require('./route-luna-site-policy.cjs').visitorProfileEnabled(manifest))return mayBeginPaid({env,now});
 const c=readFixedClock(root);
 if(!c)throw Error('FINANCIAL_STATE_UNSAFE: missing original campaign deadline');
 const end=Math.min(deadline(env)??Infinity,effectiveDeadline(c));
 return now()+MIN_SAFE_PAID_REQUEST_WINDOW_MS<end;
}
function installFivePlaceDeadline(count,{env=process.env,now=Date.now}={}){
  if(count!==5)return null;
  if(deadline(env)===null)env[ENV]=String(now()+FIVE_PLACE_LIMIT_MS);
  return deadline(env);
}
function expired({env=process.env,now=Date.now}={}){
  const t=deadline(env);
  return t!==null&&now()>=t;
}
function mayBeginPaid({env=process.env,now=Date.now}={}){
  const t=deadline(env);
  return t===null||now()+MIN_SAFE_PAID_REQUEST_WINDOW_MS<t;
}
// B9: new fixed-five orders have ONE absolute wall-clock origin, not a
// fresh window after discovery or a restarted process. Legacy archives
// without this marker continue under their existing resume contract.
function readFixedClock(root){
  const file=path.join(root,CLOCK_FILE);
  if(!fs.existsSync(file))return null;
  const c=require('../route-area-review.cjs').read(file);
  const policy=require('./route-luna-budget-policy.cjs');
  if((c?.policy==='FIXED_FIVE_ORIGINAL_DEADLINE_V2')!==(policy.readCampaignBudget(root).resource_policy===policy.RESOURCE_POLICY))
    throw Error('Invalid fixed time/resource policy binding');
  const ms=x=>Number.isSafeInteger(x)&&x>=1600000000000;
  if(c?.schema!==1||!['FIXED_FIVE_PROPORTIONAL_TIME_V1','FIXED_FIVE_ORIGINAL_DEADLINE_V2'].includes(c.policy)||
    c.publication_allowed!==false||!ms(c.started_at_ms)||
    !ms(c.original_deadline_ms)||
    c.original_deadline_ms>c.started_at_ms+campaignLimitMs(root)||
    (c.eligible_count!==null&&(!Number.isSafeInteger(c.eligible_count)||c.eligible_count<0||c.eligible_count>5))||
    (c.eligible_count===null?(c.frozen_at_ms!==null||c.candidate_refs!==null):
      (!ms(c.frozen_at_ms)||c.frozen_at_ms<c.started_at_ms||
       !Array.isArray(c.candidate_refs)||c.candidate_refs.length!==c.eligible_count||
       new Set(c.candidate_refs).size!==c.eligible_count||c.candidate_refs.some(x=>typeof x!=='string'||!x))))
    throw Error('Invalid immutable fixed cohort time budget');
  return c;
}
// R3 fixes the discovery debit at the same moment as the candidate cohort.
 // A disappeared or replaced receipt file must not create free money.
function discoveryDebit(root,{originalOnly=false}={}){
 const dir=path.join(root,'places','_discovery');
 const ledgerNames=fs.existsSync(dir)?fs.readdirSync(dir).filter(n=>n==='paid-calls.json'||
   n==='source-discovery-01.checkpoint.json'||/^ai-ledger-.*\.json$/u.test(n)).sort():[];
 const crypto=require('node:crypto');
 let refillUsd=0;
 const receipts=[];
 for(const name of ledgerNames){
  let bytes=fs.readFileSync(path.join(dir,name));
  if(originalOnly&&name==='paid-calls.json'){
   const ledger=JSON.parse(bytes),entries=Object.entries(ledger.entries);
   const isRefill=require('./route-luna-candidate-refill.cjs').isRefillKind;
   const prior=entries.filter(([,entry])=>!isRefill(entry.kind));
   if(prior.length!==entries.length){
    for(const [,entry] of entries.filter(([,entry])=>isRefill(entry.kind)))
     refillUsd+=['settled','settled_unusable'].includes(entry.status)?entry.cost_usd:entry.reserved_max_usd;
    if(!prior.length)continue;
    bytes=JSON.stringify({...ledger,entries:Object.fromEntries(prior)},null,2)+'\n';
   }
  }
  receipts.push([name,crypto.createHash('sha256').update(bytes).digest('hex')]);
 }
 const held=require('../route-luna-five-sequential.cjs').heldForPlace(dir);
 return {held_usd:Number((held-refillUsd).toFixed(6)),receipts};
}
function verifyFrozenDebit(root,c){
 if(c?.policy!=='FIXED_FIVE_ORIGINAL_DEADLINE_V2'||c.eligible_count===null)return null;
 const manifest=require('./route-luna-budget-policy.cjs').readCampaignBudget(root);
 const current=discoveryDebit(root,{originalOnly:require('./route-luna-coordinator-mode.cjs').scaleResilience(manifest)});
 if(!c.discovery_debit||JSON.stringify(c.discovery_debit)!==JSON.stringify(current))
   throw Error('FINANCIAL_STATE_UNSAFE frozen discovery debit or receipt inventory changed');
 return current;
}
function effectiveDeadline(c){
  if(c.policy==='FIXED_FIVE_ORIGINAL_DEADLINE_V2')return c.original_deadline_ms;
  return Math.min(c.original_deadline_ms,c.started_at_ms+
    PER_PLACE_LIMIT_MS*(c.eligible_count===null?5:c.eligible_count));
}
function applyFixedClock(c,{env=process.env}={}){
  if(!c)return null;
  const limit=Math.min(deadline(env)??Infinity,effectiveDeadline(c));
  env[ENV]=String(limit);return limit;
}
function beginFixedClock(root,{env=process.env,now=Date.now}={}){
  let c=readFixedClock(root);
  if(!c){
    const policy=require('./route-luna-budget-policy.cjs');
    const shared=policy.readCampaignBudget(root).resource_policy===policy.RESOURCE_POLICY;
    // Do not retroactively invent elapsed time for an old paid order.
    if(['luna-ai-campaign-identity.json','luna-ai-discovery-checkpoint.json',
      'luna-ai-candidate-pool.json','luna-dynamic-candidate-queue.json',
      'luna-ai-campaign-result.json'].some(f=>fs.existsSync(path.join(root,f)))||
      fs.existsSync(path.join(root,'places'))){
      if(shared)throw Error('Missing original fixed cohort deadline; cannot restart authorized time');
      return null;
    }
    const started=now();
    const original=Math.min(deadline(env)??Infinity,started+campaignLimitMs(root));
    // An already expired parent window is a legitimate pause, not a
    // reason to create a later authorization.
    c={schema:1,policy:shared?'FIXED_FIVE_ORIGINAL_DEADLINE_V2':'FIXED_FIVE_PROPORTIONAL_TIME_V1',
      started_at_ms:started,original_deadline_ms:original,
      eligible_count:null,frozen_at_ms:null,candidate_refs:null,publication_allowed:false};
    require('../route-area-review.cjs').atomic(path.join(root,CLOCK_FILE),c);
  }
  verifyFrozenDebit(root,c);
  applyFixedClock(c,{env});return c;
}
function freezeFixedClock(root,refs,{env=process.env,now=Date.now}={}){
  let c=readFixedClock(root);if(!c)return null;
  if(!Array.isArray(refs)||refs.length>5||new Set(refs).size!==refs.length||
    refs.some(x=>typeof x!=='string'||!x))throw Error('Invalid immutable fixed cohort time identities');
  if(c.eligible_count!==null){
    if(JSON.stringify(c.candidate_refs)!==JSON.stringify(refs))
      throw Error('Invalid immutable fixed cohort time identities on resume');
    verifyFrozenDebit(root,c);
  }else{
    if(c.policy==='FIXED_FIVE_ORIGINAL_DEADLINE_V2')
      require('./route-luna-safe-continuation.cjs').ensureFinanciallySettled(root);
    c={...c,eligible_count:refs.length,candidate_refs:[...refs],frozen_at_ms:Math.max(c.started_at_ms,now()),
      ...(c.policy==='FIXED_FIVE_ORIGINAL_DEADLINE_V2'?{discovery_debit:discoveryDebit(root)}:{})};
    require('../route-area-review.cjs').atomic(path.join(root,CLOCK_FILE),c);
  }
  applyFixedClock(c,{env});return c;
}
function fixedReport(root,{env=process.env,now=Date.now}={}){
  const c=readFixedClock(root);if(!c)return null;
  const at=now(),end=Math.min(deadline(env)??Infinity,effectiveDeadline(c));
  return {policy:c.policy,requested_places:5,eligible_places:c.eligible_count,
    maximum_minutes:c.policy==='FIXED_FIVE_ORIGINAL_DEADLINE_V2'?campaignLimitMs(root)/60000:c.eligible_count===null?20:4*c.eligible_count,
    started_at:new Date(c.started_at_ms).toISOString(),
    effective_deadline:new Date(end).toISOString(),
    elapsed_seconds:Math.max(0,Math.ceil((at-c.started_at_ms)/1000)),
    discovery_elapsed_seconds:c.frozen_at_ms===null?null:Math.ceil((c.frozen_at_ms-c.started_at_ms)/1000),
    remaining_seconds:Math.max(0,Math.floor((end-at)/1000)),
    discovery_already_consumed_time:c.frozen_at_ms!==null&&c.frozen_at_ms>=end,
    no_new_paid_request_window:at+MIN_SAFE_PAID_REQUEST_WINDOW_MS>=end,
    time_limit_is_cooperative_paid_start_guard:true,
    in_flight_requests_and_checkpoint_saves_may_finish_after_deadline:true,
    clock_is_not_restarted_on_freeze_or_process_resume:true};
}
module.exports={ENV,FIVE_PLACE_LIMIT_MS,PER_PLACE_LIMIT_MS,CLOCK_FILE,MIN_SAFE_PAID_REQUEST_WINDOW_MS,
  campaignLimitMs,readFixedClock,beginFixedClock,freezeFixedClock,applyFixedClock,fixedReport,verifyFrozenDebit,
  deadline,installFivePlaceDeadline,expired,mayBeginPaid,mayBeginCampaignPaid};

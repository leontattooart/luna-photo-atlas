'use strict';
// K8: no new spending ledger. Only the original charged() path can bill.
// The immutable fixed-five clock, shared resource pool and exclusive
// worker lock remain authoritative; model-supplied estimates never are.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {read}=require('../route-area-review.cjs'),{isDeepStrictEqual}=require('node:util');
const budget=require('./route-luna-budget-policy.cjs'),clock=require('./route-luna-time-budget.cjs'),pool=require('./route-luna-resource-pool.cjs'),mode=require('./route-luna-coordinator-mode.cjs'),safe=require('./route-luna-safe-continuation.cjs'),editor=require('./route-editorial-ai.cjs');
const VERSION='LUNA_COORDINATOR_FINANCE_V1';
const hash=x=>crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex');
const isHash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/u.test(x);
function fail(reason){throw Error('FINANCIAL_STATE_UNSAFE: '+reason);}
function owner(root){
 let o;try{o=read(path.join(root,'.review.lock'));}catch{}
 if(o?.schema!==2||o.pid!==process.pid||o.hostname!==os.hostname()||typeof o.token!=='string'||!o.token)fail('coordinator requires exclusive package owner');
 return o.token;
}
function scope(root,index,p,{env=process.env}={}){
 root=path.resolve(root);
 const token=owner(root),manifest=budget.readCampaignBudget(root);
 const originalSeed=read(path.join(root,'luna-ai-candidate-pool.json'));
 let seed=originalSeed,admission=null;
 const regional=require('./route-luna-bodensee-regional.cjs');
 if(regional.assertSeed(seed)&&manifest.country_code!==regional.ENVELOPE)fail('regional coordinator manifest mismatch');
 if(!mode.assertMode(manifest,seed,{env}))throw Error('Coordinator disabled');
 // K1 explicitly limits first activation to fixed-five. Never silently
 // substitute a package cap for the national owner/allocation policy.
 if(manifest.national_discovery_cap_usd!==undefined||manifest.fixed_five_deep_research!==true||manifest.resource_policy!==budget.RESOURCE_POLICY)throw Error('Coordinator finance requires original fixed-five authorization; national activation not accepted');
 if(mode.replacementEnabled(manifest)&&fs.existsSync(path.join(root,require('./route-luna-replacement-transaction.cjs').FILE))){
  const runtime=require('./route-luna-adaptive-e1.cjs').cohort(root,{prepared:true});
  const e=runtime.view.entries[index];
  if(!e||e.state!=='current'||!isDeepStrictEqual(e.candidate,p))fail('coordinator parked or foreign admitted candidate');
  seed=runtime.pool;
  if(e.origin==='reserve')admission=runtime.body.committed[e.admitted_by_sequence-1]?.event;
  if(e.origin==='reserve'&&!admission)fail('coordinator missing committed admission');
 }
 if(!Number.isSafeInteger(index)||index<0||!isDeepStrictEqual(seed.candidates?.[index],p))fail('coordinator frozen candidate mismatch');
 const fixed=clock.readFixedClock(root);
 if(!fixed||fixed.eligible_count===null||!isDeepStrictEqual(fixed.candidate_refs,originalSeed.candidates.map(x=>x.candidate_ref)))fail('coordinator missing immutable deadline/cohort');
 clock.verifyFrozenDebit(root,fixed);
 const dir=path.join(root,'places',String(index+1).padStart(3,'0'));
 const deadline=Math.min(fixed.original_deadline_ms,clock.deadline(env)??Infinity);
 const binding=hash([VERSION,manifest,originalSeed.candidates,fixed.original_deadline_ms,fixed.discovery_debit,p.candidate_ref,index,...(admission?[admission.event_sha256]:[])]);
 return {root,dir,index,p,manifest,seed,deadline,token,binding};
}
function ledger(dir){
 const file=path.join(dir,'paid-calls.json');
 const l=fs.existsSync(file)?read(file):{schema:1,entries:{}};
 if(l?.schema!==1||!l.entries||typeof l.entries!=='object'||Array.isArray(l.entries))fail('malformed coordinator paid ledger');
 for(const [k,e] of Object.entries(l.entries)){
  if(!e||!isHash(k)&&String(e.kind||'').startsWith('coordinator_')||typeof e.kind!=='string'||!Number.isFinite(e.reserved_max_usd)||e.reserved_max_usd<0)fail('malformed existing reservation');
  if(['settled','settled_unusable'].includes(e.status)&&(!Number.isFinite(e.cost_usd)||e.cost_usd<0||e.cost_usd>e.reserved_max_usd+1e-9))fail('invalid settled provider cost');
 }
 return l;
}
function receipt(dir,key,kind){
 const e=ledger(dir).entries[key];
 if(!e)return null;
 if(e.kind!==kind)fail('coordinator receipt stage mismatch');
 if(e.status==='settled'&&e.response&&typeof e.response==='object'&&e.response.cost_usd===e.cost_usd)return {status:'settled',entry:e};
 if(e.status==='settled_unusable'&&e.provider_receipt)return {status:'settled_unusable',entry:e};
 return {status:'reserved_unknown',entry:e};
}
function validateCall(kind,call,{planner=false}={}){
 if(typeof kind!=='string'||!kind||!isHash(call?.request_sha256)||!call.payload||!Number.isFinite(call.reservation_usd)||call.reservation_usd<=0)fail('invalid paid call');
 const expected=editor.expectedRequestUsd(call.payload);
 if(!Number.isFinite(expected)||expected<=0||call.reservation_usd+1e-9<expected)fail('insufficient conservative request reservation');
 if(planner){
  if(!/^coordinator_plan_[a-f0-9]{64}$/u.test(kind)||call.payload.model!==require('./route-luna-research-coordinator.cjs').MODEL||
    call.payload.tools!==undefined||call.payload.tool_choice!==undefined||call.payload.max_tool_calls!==undefined||call.payload.store!==false||
    hash(call.payload)!==call.request_sha256||call.authorizes_paid_request!==false||call.publication_allowed!==false||
    Math.abs(call.reservation_usd-expected)>1e-9)fail('invalid text-only coordinator planning call');
 }else if(kind.startsWith('coordinator_'))fail('worker cannot create planner stages');
 return expected;
}
function resources(bound,{env=process.env,now=Date.now}={}){
 const fresh=scope(bound.root,bound.index,bound.p,{env});
 fresh.deadline=Math.min(fresh.deadline,bound.deadline);
 if(fresh.binding!==bound.binding||fresh.token!==bound.token)fail('coordinator authorization or owner changed');
 const state=pool.snapshot(fresh.root),card=state.cards.find(x=>x.package_id===state.package_id&&x.index===fresh.index+1);
 if(!card||card.candidate_ref!==fresh.p.candidate_ref)fail('missing coordinator resource allocation');
 const at=now();if(!Number.isSafeInteger(at))throw Error('Invalid coordinator clock');
 return {remaining_usd:card.available_usd,package_remaining_usd:state.remaining_usd,deadline_ms:fresh.deadline,remaining_ms:Math.max(0,fresh.deadline-at),held_usd:card.held_usd,released:card.released||null};
}
function inspect(bound,kind,call,{planner=false,env=process.env,now=Date.now}={}){
 const fresh=scope(bound.root,bound.index,bound.p,{env});
 fresh.deadline=Math.min(fresh.deadline,bound.deadline);
 if(fresh.binding!==bound.binding||fresh.token!==bound.token)fail('coordinator authorization or owner changed');
 validateCall(kind,call,{planner});
 // Receipt-first also after expiry or exhaustion; never a new purchase.
 const existing=receipt(fresh.dir,call.request_sha256,kind);
 if(existing)return {status:existing.status==='reserved_unknown'?'reserved_unknown':'reuse_receipt',existing,bound:fresh};
 // Existing package-wide guard is authoritative; also validates pending
 // durable source intents. Do not isolate an unknown charge as a bad card.
 safe.ensureFinanciallySettled(fresh.root);
 pool.assertNationalOwner(fresh.root);
 const snapshot=resources(fresh,{env,now});
 if(snapshot.released)return {status:'released_place_no_new_charge',bound:fresh,snapshot};
 if(snapshot.remaining_ms<=clock.MIN_SAFE_PAID_REQUEST_WINDOW_MS)return {status:'time_budget_exhausted',bound:fresh,snapshot};
 if(call.reservation_usd>snapshot.remaining_usd+1e-9)return {status:'budget_exhausted',bound:fresh,snapshot};
 if(mode.replacementEnabled(fresh.manifest)&&fs.existsSync(path.join(fresh.root,require('./route-luna-replacement-transaction.cjs').FILE))){
  const stage=require('./route-luna-adaptive-e1.cjs').stageCheck(fresh.root,fresh.dir,kind,call);
  if(!stage.fits)return {status:stage.status,reason:stage.reason,bound:fresh,snapshot};
 }
 return {status:'fits_original_authorization',bound:fresh,snapshot,authorizes_paid_request:false};
}
// K10 must call only with an already persisted exact intent. The live
// feature gate is still locked in K8/K9. Existing core.charged is used
// verbatim and the original absolute clock installed for its own guard.
async function charge(bound,kind,call,{planner=false,intent}={}){
 const d=inspect(bound,kind,call,{planner});
 if(d.status==='reuse_receipt')return require('../route-luna-five-sequential.cjs').charged(d.bound.root,d.bound.dir,kind,call);
 if(d.status!=='fits_original_authorization')return {status:d.status};
 mode.assertMode(d.bound.manifest,d.bound.seed,{execution:true});
 const checkpoint=require('./route-luna-coordinator-memory.cjs');
 checkpoint.assertChargeIntent(d.bound,kind,call,intent);
 const previous=process.env[clock.ENV];
 process.env[clock.ENV]=String(d.bound.deadline);
 try{return await require('../route-luna-five-sequential.cjs').charged(d.bound.root,d.bound.dir,kind,call);}
 finally{if(previous===undefined)delete process.env[clock.ENV];else process.env[clock.ENV]=previous;}
}
module.exports={VERSION,scope,owner,ledger,receipt,validateCall,resources,inspect,charge,hash};

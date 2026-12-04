'use strict';
// K9: append-only logical checkpoint in an atomic JSON file; monetary
// truth stays in paid-calls.json. Persist exact plan request BEFORE charge,
// never treat a missing receipt as unbilled without unchanged baseline.
const fs=require('node:fs'),path=require('node:path');
const {atomic,read}=require('../route-area-review.cjs'),{isDeepStrictEqual}=require('node:util');
const finance=require('./route-luna-coordinator-finance.cjs'),planner=require('./route-luna-research-coordinator.cjs'),dedup=require('./route-luna-coordinator-dedup.cjs'),wall=require('./route-luna-web-search-firewall.cjs');
const FILE='luna-coordinator-checkpoint.json',VERSION='LUNA_COORDINATOR_CHECKPOINT_V1';
const hash=finance.hash,isHash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/u.test(x);
const bad=x=>{throw Error('FINANCIAL_STATE_UNSAFE: coordinator '+x);};
const allowedOutcomes=new Set(['settled','no_gain','deferred','precharge_refused']);
const SKIP_REASONS=new Set(['condition_not_satisfied','no_longer_valid','unchanged_action_already_completed','no_distinct_paid_source_angle','blocked_source_firewall','duplicate_or_unresolved_exact_query','duplicate_equivalent_query']);
const arr=x=>Array.isArray(x)?x:[];
const file=dir=>path.join(dir,FILE);
function readState(dir){
 if(!fs.existsSync(file(dir)))return null;
 let s;try{s=read(file(dir));}catch{bad('unreadable checkpoint');}
 if(s?.schema!==VERSION||typeof s.candidate_ref!=='string'||!isHash(s.binding)||s.publication_allowed!==false||!Array.isArray(s.events))bad('invalid checkpoint');
 let prev='GENESIS';
 for(const [i,e] of s.events.entries()){
  if(e?.sequence!==i+1||e.previous_hash!==prev||!isHash(e.hash)||hash({...e,hash:undefined})!==e.hash||!['plan_intent','plan_outcome','action_intent','action_stage','stage_refusal','stage_abandoned','action_outcome','action_skipped','plan_closed'].includes(e.type))bad('broken checkpoint chain');
  prev=e.hash;
 }
 return s;
}
function load(bound){
 const s=readState(bound.dir)||{schema:VERSION,candidate_ref:bound.p.candidate_ref,binding:bound.binding,events:[],publication_allowed:false};
 if(s.binding!==bound.binding||s.candidate_ref!==bound.p.candidate_ref)bad('checkpoint belongs to different authorization');
 return s;
}
function assertOwner(bound){
 if(finance.owner(bound.root)!==bound.token)bad('owner changed');
}
function append(bound,type,data){
 assertOwner(bound);
 const s=load(bound),previous_hash=s.events.at(-1)?.hash||'GENESIS';
 const event={sequence:s.events.length+1,previous_hash,type,...data};
 event.hash=hash(event);s.events.push(event);
 fs.mkdirSync(bound.dir,{recursive:true});
 atomic(file(bound.dir),s);return event;
}
function ensureLedger(bound){
 const file=path.join(bound.dir,'paid-calls.json');
 if(!fs.existsSync(file))atomic(file,{schema:1,entries:{}});
 return finance.ledger(bound.dir);
}
function stageState(dir,stage){
 if(!fs.existsSync(path.join(dir,'paid-calls.json')))return 'unknown_charge';
 const l=finance.ledger(dir),r=finance.receipt(dir,stage.request_sha256,stage.kind);
 if(r){
  if(Math.abs(r.entry.reserved_max_usd-stage.reservation_usd)>1e-9)bad('receipt reservation changed');
  return r.status==='reserved_unknown'?'unknown_charge':r.status;
 }
 return hash(l)===stage.ledger_before?'proved_unstarted':'unknown_charge';
}
function view(dir,s=readState(dir)){
 const plans=new Map(),actions=new Map(),stages=new Map();
 for(const e of s?.events||[]){
  if(e.type==='plan_intent'){
   if(!isHash(e.id)||plans.has(e.id)||!isHash(e.material_key)||!isHash(e.window_key)||!isHash(e.request_sha256)||e.kind!=='coordinator_plan_'+e.request_sha256||!isHash(e.ledger_before)||!Number.isFinite(e.reservation_usd)||e.reservation_usd<=0)bad('invalid plan intent');
   plans.set(e.id,{intent:e,outcome:null,closed:null,skipped:new Set()});
  }else if(e.type==='plan_outcome'){
   const p=plans.get(e.id);if(!p||p.outcome||!['planned','no_distinct_action','need_context_window','unusable_paid','precharge_refused','invalidated_unstarted'].includes(e.status))bad('invalid plan outcome');
   if(e.status==='precharge_refused'){
    if(!wall.isPrechargeRefusal(e.refusal)||e.no_charge_ledger_sha256!==p.intent.ledger_before||!Number.isFinite(e.remaining_usd)||e.remaining_usd<0)bad('invalid proof of precharge refusal');
   }else if(e.status==='invalidated_unstarted'){
    if(e.no_charge_ledger_sha256!==p.intent.ledger_before||!isHash(e.after_material)||e.after_material===p.intent.snapshot.dossier.planning_fingerprint)bad('invalid unstarted plan invalidation');
   }else if(!['settled','settled_unusable'].includes(stageState(dir,p.intent)))bad('plan outcome without exact receipt');
   p.outcome=e;
  }else if(e.type==='action_intent'){
   const p=plans.get(e.plan_id);
   if(!p||p.closed||p.outcome?.status!=='planned'||!isHash(e.id)||actions.has(e.id)||!isHash(e.action_key)||!Number.isSafeInteger(e.index)||e.index<0||e.index>=p.outcome.plan.actions.length)bad('invalid action intent');
   if(e.command&&(!isDeepStrictEqual(e.command.action,p.outcome.plan.actions[e.index])||e.command.candidate_ref!==s.candidate_ref||e.command.identity?.action_key!==e.action_key||e.command.input_fingerprint!==e.material||e.command.authorizes_execution!==false||e.command.publication_allowed!==false))bad('invalid stored bound command');
   if(e.progress!==undefined&&(!Array.isArray(e.progress)||e.progress.some(x=>!isHash(x))))bad('invalid stored action baseline');
   actions.set(e.id,{intent:e,outcome:null,stages:[]});
  }else if(e.type==='action_stage'){
   const a=actions.get(e.id);
   if(!a||a.outcome||!isHash(e.request_sha256)||!isHash(e.ledger_before)||!isHash(e.payload_sha256)||typeof e.kind!=='string'||e.kind.startsWith('coordinator_')||!Number.isFinite(e.reservation_usd)||e.reservation_usd<=0||stages.has(e.request_sha256)&&!stages.get(e.request_sha256).refused)bad('invalid worker stage');
   const stage={...e,refused:null};a.stages.push(stage);stages.set(e.request_sha256,stage);
  }else if(e.type==='stage_refusal'){
   const stage=stages.get(e.request_sha256);
   if(!stage||stage.id!==e.id||stage.refused||!wall.isPrechargeRefusal(e.refusal)||e.no_charge_ledger_sha256!==stage.ledger_before)bad('invalid worker stage refusal');
   stage.refused=e;
  }else if(e.type==='stage_abandoned'){
   const stage=stages.get(e.request_sha256);
   if(!stage||stage.id!==e.id||stage.refused||e.no_charge_ledger_sha256!==stage.ledger_before||!isHash(e.after_material)||e.after_material===actions.get(e.id)?.intent.material)bad('invalid unstarted stage invalidation');
   stage.refused=e;
  }else if(e.type==='action_outcome'){
   const a=actions.get(e.id);
   if(!a||a.outcome||!allowedOutcomes.has(e.status)||!isHash(e.after_material))bad('invalid action outcome');
   for(const stage of a.stages)if(!stage.refused&&!['settled','settled_unusable'].includes(stageState(dir,stage)))bad('action outcome has unresolved or unstarted stage');
   a.outcome=e;
  }else if(e.type==='action_skipped'){
   const p=plans.get(e.id);
   if(!p||p.closed||p.outcome?.status!=='planned'||!Number.isSafeInteger(e.index)||e.index<0||e.index>=p.outcome.plan.actions.length||p.skipped.has(e.index))bad('invalid conditional skip');
   if(!SKIP_REASONS.has(e.reason)||[...actions.values()].some(a=>a.intent.plan_id===e.id&&a.intent.index===e.index&&!a.outcome))bad('invalid action skip reason or open action');
   p.skipped.add(e.index);
  }else if(e.type==='plan_closed'){
   const p=plans.get(e.id);
   if(!p||p.closed||!p.outcome||[...actions.values()].some(a=>a.intent.plan_id===e.id&&!a.outcome)||!['completed','superseded_by_new_material','no_distinct_action','need_context_window','unusable_paid','precharge_refused','invalidated_unstarted'].includes(e.reason))bad('invalid plan closure');
   p.closed=e;
  }
 }
 return {plans,actions,stages};
}
// A settled receipt never authorizes fresh work. A lost ledger or an
// unmatched reservation keeps the entire existing financial guard closed.
function unsafeIntent(dir){
 const s=readState(dir);if(!s)return false;
 const v=view(dir,s);
 // A paid planner receipt cannot silently outlive its logical checkpoint.
 const receipts=finance.ledger(dir).entries;
 for(const [key,e] of Object.entries(receipts))if(e.kind.startsWith('coordinator_plan_')&&![...v.plans.values()].some(p=>p.intent.request_sha256===key&&p.intent.kind===e.kind&&!['precharge_refused','invalidated_unstarted'].includes(p.outcome?.status)))return true;
 for(const p of v.plans.values())if(!['precharge_refused','invalidated_unstarted'].includes(p.outcome?.status)&&stageState(dir,p.intent)==='unknown_charge')return true;
 for(const a of v.actions.values())for(const stage of a.stages)if(!stage.refused&&stageState(dir,stage)==='unknown_charge')return true;
 return false;
}
function builtSnapshot(built){
 return {dossier:built.dossier,diagnosis:built.diagnosis||built.dossier.diagnosis,references:[...built.references.entries()]};
}
function restore(snapshot){
 if(!snapshot||!Array.isArray(snapshot.references)||new Set(snapshot.references.map(x=>x[0])).size!==snapshot.references.length)bad('invalid saved dossier references');
 return {...snapshot,references:new Map(snapshot.references)};
}
function recoverPlan(bound,id){
 const p=view(bound.dir,load(bound)).plans.get(id);
 if(!p)bad('unknown plan');
 const b=restore(p.intent.snapshot),call=planner.buildCall(b,{maxOutputTokens:p.intent.call.payload.max_output_tokens});
 if(!isDeepStrictEqual(call,p.intent.call)||call.request_sha256!==p.intent.request_sha256||!isDeepStrictEqual(dedup.planningIdentity(b),{material_key:p.intent.material_key,window_key:p.intent.window_key}))bad('saved exact plan request changed');
 return {record:p,built:b,call,status:stageState(bound.dir,p.intent)};
}
function mayRetry(refusal,snapshot){
 // A proved no-charge refusal is not a paid attempt, but cannot create
 // an unchanged retry loop. Only an actual increase in available funds
 // can reopen a budget deferral; the original time limit never grows.
 return refusal?.refusal!=='time_budget_exhausted'&&Number.isFinite(refusal?.remaining_usd)&&snapshot.remaining_usd>refusal.remaining_usd+1e-9&&snapshot.remaining_ms>30000;
}
function beginPlan(bound,built,call){
 assertOwner(bound);
 if(built.dossier.place.candidate_ref!==bound.p.candidate_ref||!isDeepStrictEqual(planner.buildCall(built,{maxOutputTokens:call.payload.max_output_tokens}),call))bad('stale or foreign planning request');
 const identity=dedup.planningIdentity(built),v=view(bound.dir,load(bound));
 if([...v.actions.values()].some(x=>!x.outcome))return {status:'resume_action_first'};
 // At most one plan purchase per material/window. A paid no-gain or
 // unusable result is not reset by changed elapsed time or price.
 const same=[...v.plans.values()].filter(x=>x.intent.material_key===identity.material_key);
 const pending=[...v.plans.values()].find(x=>!x.closed);
 if(pending)return {status:'resume_existing_plan',id:pending.intent.id};
 const previous=same.find(x=>x.intent.window_key===identity.window_key&&!['precharge_refused','invalidated_unstarted'].includes(x.outcome?.status));
 if(previous)return {status:'existing_plan_already_processed',id:previous.intent.id};
 if(built.dossier.window!==0){
  const prior=same.find(x=>x.intent.snapshot.dossier.window===built.dossier.window-1&&x.outcome?.status==='need_context_window'&&x.closed?.reason==='need_context_window'&&x.intent.snapshot.dossier.next_window===built.dossier.window);
  if(!prior)return {status:'no_authorized_context_progression'};
 }
 const id=hash([identity.window_key,call.request_sha256,v.plans.size]),kind='coordinator_plan_'+call.request_sha256;
 const decision=finance.inspect(bound,kind,call,{planner:true});
 if(decision.status!=='fits_original_authorization')return {status:decision.status};
 const refused=same.filter(x=>x.intent.window_key===identity.window_key&&x.outcome?.status==='precharge_refused').at(-1);
 if(refused&&!mayRetry(refused.outcome,decision.snapshot))return {status:'unchanged_precharge_deferral',id:refused.intent.id};
 const event=append(bound,'plan_intent',{id,...identity,kind,request_sha256:call.request_sha256,reservation_usd:call.reservation_usd,ledger_before:hash(ensureLedger(bound)),snapshot:builtSnapshot(built),call,authorization_at_intent:decision.snapshot});
 return {status:'plan_intent_saved',id,intent:event};
}
function settlePlan(bound,id,{refusal=null}={}){
 assertOwner(bound);
 const saved=recoverPlan(bound,id),p=saved.record;
 if(p.outcome)return p.outcome;
 if(saved.status==='proved_unstarted'){
  if(!wall.isPrechargeRefusal(refusal))return {status:'proved_unstarted',id};
  return append(bound,'plan_outcome',{id,status:'precharge_refused',refusal,no_charge_ledger_sha256:p.intent.ledger_before,remaining_usd:finance.resources(bound).remaining_usd});
 }
 if(saved.status==='unknown_charge')return {status:'unknown_charge',id};
 if(saved.status==='settled_unusable')return append(bound,'plan_outcome',{id,status:'unusable_paid'});
 const r=finance.receipt(bound.dir,p.intent.request_sha256,p.intent.kind);
 let plan;
 try{plan=planner.parse(r.entry.response.output,saved.built,saved.call);}catch{
  return append(bound,'plan_outcome',{id,status:'unusable_paid'});
 }
 return append(bound,'plan_outcome',{id,status:plan.outcome==='propose_actions'?'planned':plan.outcome,plan});
}
function invalidateUnstartedPlan(bound,id,built){
 assertOwner(bound);
 const saved=recoverPlan(bound,id),material=built?.dossier?.planning_fingerprint;
 if(saved.record.outcome||saved.status!=='proved_unstarted'||built?.dossier?.place?.candidate_ref!==bound.p.candidate_ref||!isHash(material)||material===saved.built.dossier.planning_fingerprint)bad('cannot invalidate charged or unchanged plan');
 return append(bound,'plan_outcome',{id,status:'invalidated_unstarted',no_charge_ledger_sha256:saved.record.intent.ledger_before,after_material:material});
}
function beginAction(bound,id,index,command,{progress=null}={}){
 assertOwner(bound);
 const v=view(bound.dir,load(bound)),p=v.plans.get(id);
 if(!p||p.closed||p.outcome?.status!=='planned')bad('no saved plan for action');
 if([...v.actions.values()].some(a=>!a.outcome))return {status:'resume_action_first'};
 const previous=[...v.actions.values()].filter(a=>a.intent.plan_id===id);
 if(!Number.isSafeInteger(index)||index<0||index>=p.outcome.plan.actions.length||previous.some(a=>a.intent.index===index&&['settled','no_gain'].includes(a.outcome?.status)))bad('invalid or repeated action index');
 const planned=p.outcome.plan.actions[index];
 if(command?.candidate_ref!==bound.p.candidate_ref||command.authorizes_execution!==false||command.publication_allowed!==false||!isHash(command.identity?.action_key)||!isDeepStrictEqual(command.action,planned))bad('action not bound to stored plan');
 // K10 revalidates current input via tools.bind before this call.
 if(index>0&&!p.skipped.has(index-1)&&!previous.some(a=>a.intent.index===index-1&&['settled','no_gain'].includes(a.outcome?.status)))return {status:'previous_action_pending'};
 const prior=previous.filter(a=>a.intent.index===index-1).at(-1)?.outcome;
 if(p.skipped.has(index))return {status:'condition_not_satisfied'};
 if(planned.condition==='previous_action_no_gain'&&prior?.status!=='no_gain'||planned.condition==='previous_action_gained_evidence'&&!(prior?.status==='settled'&&prior.gained_evidence===true)){
  append(bound,'action_skipped',{id,index,reason:'condition_not_satisfied'});return {status:'condition_not_satisfied'};
 }
 if(['unchanged_action_already_completed','existing_action_reconciliation'].includes(command.identity.status))return {status:command.identity.status};
 const priorDeferral=previous.filter(a=>a.intent.index===index&&a.intent.action_key===command.identity.action_key&&['deferred','precharge_refused'].includes(a.outcome?.status)).at(-1);
 if(priorDeferral&&!mayRetry(priorDeferral.outcome,finance.resources(bound)))return {status:'unchanged_precharge_deferral',id:priorDeferral.intent.id};
 const actionId=hash([id,index,command.identity.action_key,v.actions.size]);
 if(progress!==null&&(!Array.isArray(progress)||progress.some(x=>!isHash(x))))bad('invalid action progress baseline');
 const e=append(bound,'action_intent',{id:actionId,plan_id:id,index,action_key:command.identity.action_key,material:command.input_fingerprint,tool:command.action.tool,command,...(progress===null?{}:{progress:[...new Set(progress)].sort()})});
 return {status:'action_intent_saved',id:actionId,intent:e};
}
function skipAction(bound,id,index,reason){
 assertOwner(bound);
 if(!SKIP_REASONS.has(reason))bad('invalid skip reason');
 const v=view(bound.dir,load(bound)),p=v.plans.get(id);
 if(!p||p.closed||p.outcome?.status!=='planned'||!Number.isSafeInteger(index)||index<0||index>=p.outcome.plan.actions.length||p.skipped.has(index)||[...v.actions.values()].some(a=>!a.outcome))bad('cannot skip open or missing action');
 const processed=i=>p.skipped.has(i)||[...v.actions.values()].some(a=>a.intent.plan_id===id&&a.intent.index===i&&['settled','no_gain'].includes(a.outcome?.status));
 if(processed(index)||Array.from({length:index},(_,i)=>i).some(i=>!processed(i)))bad('cannot skip processed or out-of-order action');
 return append(bound,'action_skipped',{id,index,reason});
}
function beginStage(bound,id,kind,call){
 assertOwner(bound);
 const v=view(bound.dir,load(bound)),a=v.actions.get(id);
 if(!a||a.outcome)bad('no pending action for worker stage');
 finance.validateCall(kind,call);
 const existing=v.stages.get(call.request_sha256);
 if(existing&&!existing.refused){
  if(existing.payload_sha256!==hash(call.payload)||existing.reservation_usd!==call.reservation_usd)bad('worker request changed after intent');
  if(existing.kind!==kind||existing.id!==id&&stageState(bound.dir,existing)!=='settled'&&stageState(bound.dir,existing)!=='settled_unusable')bad('worker stage collision');
  const {refused,...intent}=existing;
  return {status:stageState(bound.dir,existing),intent};
 }
 if(a.stages.some(x=>!x.refused&&stageState(bound.dir,x)==='proved_unstarted'))return {status:'resume_previous_worker_stage'};
 const d=finance.inspect(bound,kind,call);
 if(d.status==='reuse_receipt')return {status:'reuse_receipt'};
 if(d.status!=='fits_original_authorization')return {status:d.status};
 const stage=append(bound,'action_stage',{id,kind,request_sha256:call.request_sha256,reservation_usd:call.reservation_usd,payload_sha256:hash(call.payload),ledger_before:hash(ensureLedger(bound))});
 return {status:'stage_intent_saved',intent:stage};
}
function assertChargeIntent(bound,kind,call,intent){
 assertOwner(bound);
 const v=view(bound.dir,load(bound));
 const item=v.stages.get(call.request_sha256);
 const actual=kind.startsWith('coordinator_plan_')?[...v.plans.values()].find(p=>p.intent.kind===kind&&!p.outcome&&!p.closed)?.intent:item&&!item.refused?Object.fromEntries(Object.entries(item).filter(([k])=>k!=='refused')):null;
 if(!actual||!isDeepStrictEqual(actual,intent)||actual.kind!==kind||actual.request_sha256!==call.request_sha256||actual.reservation_usd!==call.reservation_usd||stageState(bound.dir,actual)!=='proved_unstarted')bad('no exact durable precharge intent');
 if(actual.type==='action_stage'&&actual.payload_sha256!==hash(call.payload))bad('worker payload changed after intent');
 if(actual.type==='plan_intent'&&!isDeepStrictEqual(actual.call,call))bad('planner payload changed after intent');
 if(actual.type==='action_stage'&&v.actions.get(actual.id)?.outcome)bad('worker action already finished');
 return true;
}
function recordStageRefusal(bound,id,request_sha256,refusal){
 assertOwner(bound);
 const stage=view(bound.dir,load(bound)).stages.get(request_sha256);
 if(!stage||stage.id!==id||stage.refused||!wall.isPrechargeRefusal(refusal)||stageState(bound.dir,stage)!=='proved_unstarted')bad('stage refusal not proved unstarted');
 return append(bound,'stage_refusal',{id,request_sha256,refusal,no_charge_ledger_sha256:stage.ledger_before});
}
function abandonUnstartedStage(bound,id,request_sha256,built){
 assertOwner(bound);
 const v=view(bound.dir,load(bound)),stage=v.stages.get(request_sha256),a=v.actions.get(id),material=built?.dossier?.planning_fingerprint;
 if(!a||a.outcome||!stage||stage.id!==id||stage.refused||stageState(bound.dir,stage)!=='proved_unstarted'||built?.dossier?.place?.candidate_ref!==bound.p.candidate_ref||!isHash(material)||material===a.intent.material)bad('cannot invalidate charged or unchanged worker stage');
 return append(bound,'stage_abandoned',{id,request_sha256,no_charge_ledger_sha256:stage.ledger_before,after_material:material});
}
function finishAction(bound,id,{status,after_material,gained_evidence=false,refusal=null}={}){
 assertOwner(bound);
 const a=view(bound.dir,load(bound)).actions.get(id);
 if(!a||a.outcome||!allowedOutcomes.has(status)||!isHash(after_material))bad('invalid action completion');
 if(a.stages.some(x=>!x.refused&&stageState(bound.dir,x)==='unknown_charge'))return {status:'unknown_charge'};
 if(a.stages.some(x=>!x.refused&&stageState(bound.dir,x)==='proved_unstarted'))return {status:'unfinished_worker_stage'};
 if(gained_evidence&&(status!=='settled'||after_material===a.intent.material))bad('unproved action progress');
 if(['deferred','precharge_refused'].includes(status)){
  const actualRefusal=refusal||a.stages.filter(x=>x.refused).at(-1)?.refused.refusal;
  if(!wall.isPrechargeRefusal(actualRefusal))bad('deferred action must identify actual precharge refusal');
  return append(bound,'action_outcome',{id,status,after_material,gained_evidence:false,refusal:actualRefusal,remaining_usd:finance.resources(bound).remaining_usd});
 }
 return append(bound,'action_outcome',{id,status,after_material,gained_evidence:gained_evidence===true});
}
function closePlan(bound,id,reason,{built=null}={}){
 assertOwner(bound);
 const v=view(bound.dir,load(bound)),p=v.plans.get(id);
 if(!p||p.closed||!p.outcome||[...v.actions.values()].some(a=>a.intent.plan_id===id&&!a.outcome))bad('cannot close open plan or action');
 if(p.outcome.status==='planned'){
  if(!['completed','superseded_by_new_material'].includes(reason))bad('invalid plan closure reason');
  if(reason==='superseded_by_new_material'&&(!built||built.dossier.place.candidate_ref!==bound.p.candidate_ref||!isHash(built.dossier.planning_fingerprint)||built.dossier.planning_fingerprint===p.intent.snapshot.dossier.planning_fingerprint))bad('superseding plan requires changed material');
  if(reason==='completed'&&p.outcome.plan.actions.some((_,i)=>!p.skipped.has(i)&&![...v.actions.values()].some(a=>a.intent.plan_id===id&&a.intent.index===i&&['settled','no_gain'].includes(a.outcome?.status))))bad('cannot close plan with unprocessed actions');
 }else if(reason!==p.outcome.status)bad('closure does not match planning outcome');
 return append(bound,'plan_closed',{id,reason});
}
function status(bound,built){
 const v=view(bound.dir,load(bound)),identity=dedup.planningIdentity(built);
 const open=[...v.plans.values()].filter(p=>!p.closed),pending=[...v.actions.values()].filter(a=>!a.outcome);
 const history=[...v.actions.values()].map(a=>({candidate_ref:bound.p.candidate_ref,action_key:a.intent.action_key,status:a.outcome?.status|| (a.stages.some(x=>!x.refused&&stageState(bound.dir,x)==='unknown_charge')?'unknown_charge':'pending')}));
 const attempted=[...v.plans.values()].filter(p=>!['precharge_refused','invalidated_unstarted'].includes(p.outcome?.status)).map(p=>p.intent.material_key);
 const refused=[...v.plans.values()].filter(p=>p.outcome?.status==='precharge_refused'&&p.intent.window_key===identity.window_key).at(-1);
 const planningDeferred=!!refused&&!mayRetry(refused.outcome,finance.resources(bound));
 const windowAllowed=built.dossier.window>0&&[...v.plans.values()].some(p=>p.intent.material_key===identity.material_key&&p.outcome?.status==='need_context_window'&&p.closed?.reason==='need_context_window'&&p.intent.snapshot.dossier.next_window===built.dossier.window)&&![...v.plans.values()].some(p=>p.intent.window_key===identity.window_key&&!['precharge_refused','invalidated_unstarted'].includes(p.outcome?.status));
 return {candidate_ref:bound.p.candidate_ref,pending_plan:open.length>0,input_fingerprint:open.at(-1)?.intent.snapshot.dossier.planning_fingerprint||null,
  attempted_planning_keys:[...new Set(attempted)],unchanged_precharge_deferral:planningDeferred,allowed_context_window:windowAllowed?built.dossier.window:null,
  open_plan_ids:open.map(p=>p.intent.id),pending_action_ids:pending.map(a=>a.intent.id),history,
  requires_billing_reconciliation:unsafeIntent(bound.dir),publication_allowed:false};
}
module.exports={FILE,VERSION,readState,load,view,stageState,unsafeIntent,beginPlan,recoverPlan,settlePlan,invalidateUnstartedPlan,beginAction,skipAction,beginStage,assertChargeIntent,recordStageRefusal,abandonUnstartedStage,finishAction,closePlan,status};

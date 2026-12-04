'use strict';
// K10 first integration: durable coordinator work takes priority over E1
// normal paid work, independently of the current legacy completion status.
// Read-only selection; dispatch remains locked until worker integration
// and K11 security acceptance. No provider, payment or publication authority.
const {isDeepStrictEqual}=require('node:util');
const memory=require('./route-luna-coordinator-memory.cjs');
const finance=require('./route-luna-coordinator-finance.cjs');
const planner=require('./route-luna-research-coordinator.cjs');
const tools=require('./route-luna-coordinator-tools.cjs');
const validator=require('./route-luna-coordinator-validator.cjs');
const mode=require('./route-luna-coordinator-mode.cjs');
const bad=reason=>{throw Error('FINANCIAL_STATE_UNSAFE: coordinator E1 '+reason);};
const complete=a=>['settled','no_gain'].includes(a?.outcome?.status);
function inspectPending(dir,p){
 const s=memory.readState(dir);
 if(!s)return null;
 if(!p?.candidate_ref||s.candidate_ref!==p.candidate_ref)bad('foreign checkpoint');
 const v=memory.view(dir,s),plans=[...v.plans.values()].filter(x=>!x.closed),actions=[...v.actions.values()].filter(x=>!x.outcome);
 if(plans.length>1||actions.length>1||actions.some(a=>!plans.some(p=>p.intent.id===a.intent.plan_id)))bad('ambiguous open work');
 const result=(phase,extra={})=>({candidate_ref:p.candidate_ref,phase,key:s.events.at(-1)?.hash||'GENESIS',...extra,publication_allowed:false,authorizes_paid_request:false});
 if(memory.unsafeIntent(dir))return result('billing_reconciliation');
 if(!plans.length)return null;
 const plan=plans[0],plan_id=plan.intent.id;
 if(actions.length){
  const a=actions[0];
  return result('resume_action',{plan_id,action_id:a.intent.id,action_index:a.intent.index});
 }
 if(!plan.outcome){
  const stage=memory.stageState(dir,plan.intent);
  if(stage==='unknown_charge')return result('billing_reconciliation',{plan_id});
  return result(stage==='proved_unstarted'?'resume_plan_intent':'settle_plan_receipt',{plan_id});
 }
 if(plan.outcome.status!=='planned')return result('close_plan',{plan_id,reason:plan.outcome.status});
 const i=plan.outcome.plan.actions.findIndex((_,index)=>!plan.skipped.has(index)&&![...v.actions.values()].some(a=>a.intent.plan_id===plan_id&&a.intent.index===index&&complete(a)));
 return i===-1?result('close_plan',{plan_id,reason:'completed'}):result('next_action',{plan_id,action_index:i});
}
// Reuse exact provider output rather than trusting persisted parsed text.
// Revalidate all referenced original versions against the current host
// workspace. New references outside the purchased window cannot be added
// to the stored proposal, even when later pagination changes.
function revalidate(bound,host,pending,{allowChangedResume=false}={}){
 if(!pending||!['next_action','resume_action'].includes(pending.phase))bad('no selected action');
 const latest=inspectPending(bound.dir,bound.p);
 if(!isDeepStrictEqual(latest,pending))bad('selected work changed');
 const saved=memory.recoverPlan(bound,pending.plan_id),record=saved.record;
 const r=finance.receipt(bound.dir,record.intent.request_sha256,record.intent.kind);
 if(r?.status!=='settled')bad('missing usable exact plan receipt');
 const plan=planner.parse(r.entry.response.output,saved.built,saved.call);
 if(!isDeepStrictEqual(plan,record.outcome?.plan))bad('stored plan differs from exact receipt');
 if(!isDeepStrictEqual(host.p,bound.p)||host.root!==bound.root||host.index!==bound.index||
    !isDeepStrictEqual(host.manifest,bound.manifest)||!isDeepStrictEqual(host.seed,bound.seed))bad('host binding changed');
 const fresh=host.built;
 if(fresh?.dossier?.place?.candidate_ref!==bound.p.candidate_ref||!fresh.inventory)bad('missing current full inventory');
 const refs=new Map();
 for(const [type,items] of Object.entries(fresh.inventory))for(const item of items){
  if(saved.built.references.has(item.ref))refs.set(item.ref,{type,...item});
 }
 const built={...fresh,references:refs};
 validator.refsFor({evidence_refs:plan.evidence_refs},built,host.p,host.report);
 const action=plan.actions[pending.action_index];
 if(!action)bad('invalid selected action');
 const history=memory.status(bound,fresh).history;
 // A resumed action is not a new action; other pending/unknown entries
 // must still block. Changed inputs/strategy cannot silently replay it.
 const previous=pending.action_id?memory.view(bound.dir,memory.load(bound)).actions.get(pending.action_id):null;
 const adapter=tools.bind({...host,built,history:previous?history.filter(x=>!(x.action_key===previous.intent.action_key&&x.status==='pending')):history});
 const current=adapter.compile(action);
 if(previous&&(current.identity.action_key!==previous.intent.action_key||current.input_fingerprint!==previous.intent.material)){
  if(!allowChangedResume||!previous.intent.command)bad('pending action requires exact worker reconciliation');
  return {command:previous.intent.command,current,adapter,changed:true,publication_allowed:false,authorizes_paid_request:false};
 }
 const command=previous?.intent.command||current;
 return {command,current,adapter,changed:false,publication_allowed:false,authorizes_paid_request:false};
}
// Only no-network transitions. The caller must re-inspect after each
// transition; no new planner intent or worker stage is started here.
function replay(bound,pending){
 const latest=inspectPending(bound.dir,bound.p);
 if(!pending||!isDeepStrictEqual(latest,pending))bad('stale replay selection');
 if(pending.phase==='settle_plan_receipt')return memory.settlePlan(bound,pending.plan_id);
 if(pending.phase==='close_plan')return memory.closePlan(bound,pending.plan_id,pending.reason);
 return {status:'preserved_for_worker_integration',phase:pending.phase,publication_allowed:false};
}
function fromCampaign(root,dir,p){
 const fs=require('node:fs'),path=require('node:path');
 if(!fs.existsSync(path.join(dir,memory.FILE)))return null;
 const manifest=require('./route-luna-budget-policy.cjs').readCampaignBudget(root);
 if(!mode.persisted(manifest))bad('checkpoint in disabled campaign');
 return inspectPending(dir,p);
}
// Assemble current material and true shared authorization from the same
// ordinary E1 inventory, not from an old model-selected budget or window.
function hostContext(bound,row,checked,{window=0}={}){
 const fs=require('node:fs'),path=require('node:path');
 const {read}=require('../route-area-review.cjs'),completion=require('./route-luna-complete-place.cjs');
 const readOptional=(name,alt)=>fs.existsSync(path.join(bound.dir,name))?read(path.join(bound.dir,name)):alt;
 if(row?.place_ref!==bound.p.candidate_ref)bad('missing candidate row');
 require('./route-luna-site-policy.cjs').assertVisitorRowPolicy(row,bound.seed);
 const mediaBatch=readOptional('media-batch-01.json',null),media=mediaBatch?.reports?.[0]||{};
 if(media.place_ref&&media.place_ref!==bound.p.candidate_ref)bad('foreign media report');
 const report=completion.sourceReport(bound.dir,bound.p),state=readOptional('luna-completion-state.json',{});
 const resources=finance.resources(bound);
 const inspection=require('./route-luna-continuation-plan.cjs').inspectOrdinary(bound.root,bound.dir,bound.p,row,checked,state,resources.remaining_usd);
 const built=require('./route-luna-coordinator-context.cjs').build({root:bound.root,p:bound.p,row:{...row,...(checked?{auto_release_gate:checked}:{})},report,media,state,inspection,remainingUsd:resources.remaining_usd,remainingMs:resources.remaining_ms,window});
 return {manifest:bound.manifest,seed:bound.seed,root:bound.root,p:bound.p,index:bound.index,row,checked,report,media,mediaBatch,state,built,inspection,resources};
}
// K3 and K4 are now evaluated against live host-owned resources and E1
// diagnosis. Preparing the exact request is not permission to buy it.
function prepare(bound,host,observation=null){
 const pending=inspectPending(bound.dir,bound.p);
 if(pending)return {decision:'resume_existing',pending,publication_allowed:false};
 require('./route-luna-safe-continuation.cjs').ensureFinanciallySettled(bound.root);
 const planState=memory.status(bound,host.built),triggers=require('./route-luna-coordinator-triggers.cjs');
 const args={manifest:bound.manifest,seed:bound.seed,built:host.built,financiallySettled:true,planState,observation,deadlineMs:host.resources.deadline_ms};
 let decision=triggers.classify(args);
 if(decision.decision!=='prepare_plan_request')return decision;
 const call=planner.buildCall(host.built);
 decision=triggers.classify({...args,plannerReservationUsd:call.reservation_usd});
 if(decision.decision!=='propose_planning')return decision;
 const authorization=finance.inspect(bound,'coordinator_plan_'+call.request_sha256,call,{planner:true});
 return {...decision,authorization_status:authorization.status,call,publication_allowed:false,authorizes_paid_request:false};
}
// Real local adapters only. Recovered image metadata is appended through
// the existing candidate rights/identity filter, then independently
// inspected; metadata alone cannot become accepted visual evidence.
function localStep(bound,host,pending){
 const {command,adapter}=revalidate(bound,host,pending);
 if(!['inspect_existing_evidence','recover_existing_images'].includes(command.action.tool))
  return {status:'nonlocal_dispatch_locked',publication_allowed:false};
 if(host.resources.remaining_ms===0)return {status:'time_budget_exhausted',publication_allowed:false};
 const intent=pending.phase==='resume_action'?{status:'action_intent_saved',id:pending.action_id}:memory.beginAction(bound,pending.plan_id,pending.action_index,command);
 if(intent.status!=='action_intent_saved')return {...intent,publication_allowed:false};
 const result=adapter.local(command),completion=require('./route-luna-complete-place.cjs');
 const fs=require('node:fs'),path=require('node:path'),{atomic,read}=require('../route-area-review.cjs');
 let added=0,checked=host.checked;
 if(result.candidates?.length){
  const mediaFile=path.join(bound.dir,'media-batch-01.json'),rowFile=path.join(bound.dir,'place-result.json');
  if(!fs.existsSync(mediaFile)||!fs.existsSync(rowFile)||!isDeepStrictEqual(read(mediaFile),host.mediaBatch)||read(rowFile).place_ref!==bound.p.candidate_ref)bad('local recovery workspace changed');
  if(!Array.isArray(host.media.alternatives))host.media.alternatives=[];
  added=completion.appendPictures(host.media,result.candidates);
  if(added){
   host.mediaBatch.reports[0]=host.media;atomic(mediaFile,host.mediaBatch);
   const report=completion.sourceReport(bound.dir,bound.p),extra=fs.existsSync(path.join(bound.dir,'luna-extra-sources.json'))?read(path.join(bound.dir,'luna-extra-sources.json')):{rounds:[]};
   checked=require('./route-luna-evidence-proof.cjs').inspect(host.row,host.media,{site:bound.p,sources:report.sources,evidence:require('./route-area-ai.cjs').collectEvidence(report),sourceSearch:{rounds:new Set((extra.rounds||[]).filter(x=>x.search_response_id).map(x=>x.round)).size}});
   const quality=require('./route-luna-quality-pass.cjs');
   quality.bindLegacyEditorialEvidence(host.row,host.row.auto_release_gate);
   host.row.auto_release_gate=checked;
   host.row.research_diagnosis=require('./route-luna-proof-diagnosis.cjs').describe(checked);
   host.row.status=host.row.research_diagnosis.card_status;
   host.row.gallery_candidate_count=completion.allPictures(host.media).filter(completion.metadataReady).length;
   host.row.quality_blockers=checked.blockers;
   host.row.publication_allowed=false;
   host.row.knowledge_base=require('./route-luna-knowledge-base.cjs').snapshot(bound.p,report.sources,checked);
   atomic(rowFile,host.row);
  }
 }
 const after=hostContext(bound,host.row,checked),gained=added>0&&after.built.dossier.planning_fingerprint!==command.input_fingerprint;
 const outcome=memory.finishAction(bound,intent.id,{status:gained?'settled':'no_gain',after_material:after.built.dossier.planning_fingerprint,gained_evidence:gained});
 return {status:outcome.status,local_result:result.status,added,checked,publication_allowed:false};
}
module.exports={inspectPending,fromCampaign,revalidate,replay,hostContext,prepare,localStep};

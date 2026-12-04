'use strict';
// K10: host-only E1 executor. One transition per existing E1 sweep;
// no independent scheduler, paid ledger, or publication authority.
const fs=require('node:fs'),path=require('node:path');
const {isDeepStrictEqual}=require('node:util'),{atomic,read}=require('../route-area-review.cjs');
const finance=require('./route-luna-coordinator-finance.cjs'),memory=require('./route-luna-coordinator-memory.cjs'),e1=require('./route-luna-coordinator-e1.cjs'),mode=require('./route-luna-coordinator-mode.cjs'),planner=require('./route-luna-research-coordinator.cjs'),dedup=require('./route-luna-coordinator-dedup.cjs'),wall=require('./route-luna-web-search-firewall.cjs'),clock=require('./route-luna-time-budget.cjs');
const completion=require('./route-luna-complete-place.cjs'),quality=require('./route-luna-quality-pass.cjs'),proof=require('./route-luna-evidence-proof.cjs'),ai=require('./route-area-ai.cjs');
const safe=require('./route-luna-safe-continuation.cjs'),tools=require('./route-luna-coordinator-tools.cjs');
const bad=x=>{throw Error('FINANCIAL_STATE_UNSAFE: coordinator executor '+x);};
const skip=new Set(['unchanged_action_already_completed','no_distinct_paid_source_angle','blocked_source_firewall','duplicate_or_unresolved_exact_query','duplicate_equivalent_query']);
const local=new Set(['inspect_existing_evidence','recover_existing_images']);
const readOptional=(file,alt)=>fs.existsSync(file)?read(file):alt;
const result=(status,extra={})=>({status,...extra,publication_allowed:false});
function requireLive(bound){
 const fresh=finance.scope(bound.root,bound.index,bound.p);
 if(fresh.binding!==bound.binding||fresh.token!==bound.token)bad('authorization changed');
 mode.assertMode(fresh.manifest,fresh.seed,{execution:true});
 safe.ensureFinanciallySettled(bound.root);
}
function progress(host){
 const h=finance.hash,keys=[];
 for(const x of host.report.sources||[])keys.push(h(['source',x.source_url,x.page_sha256]));
 for(const x of ai.collectEvidence(host.report,{all:true}))keys.push(h(['evidence',x.evidence_id,x.source_url,x.page_sha256]));
 for(const x of completion.allPictures(host.media).filter(completion.metadataReady))keys.push(h(['photo',x.id,x.source_url,x.file_sha1,x.context_review_key]));
 for(const x of host.row.visual_recommendations||[])if(x.identity_likely===true)keys.push(h(['visual',x.id,x.context_review_key,x.cover_suitable,x.different_view]));
 if(host.checked?.proof_digest&&host.checked.automatic_card_ready===true)keys.push(h(['proof',host.checked.proof_digest]));
 if(quality.editorialApproved(host.row,host.checked))keys.push(h(['premium',quality.editorialEvidenceDigest(host.checked)]));
 return [...new Set(keys)].sort();
}
function observationFile(bound){return path.join(bound.dir,'luna-coordinator-ordinary-observation.json');}
function observation(bound){
 const x=readOptional(observationFile(bound),null);
 return x?.candidate_ref===bound.p.candidate_ref&&Array.isArray(x.attempted_actions)&&x.publication_allowed===false?x:null;
}
// Do not attribute a worker's entire offered inventory to a single call.
// A paid stage counts only when the exact durable journal/ledger supports
// it. Local work is counted only if its concrete offer disappeared after
// the worker. Refusal, unknown charge, unusable response and no-op are not
// negative evidence. Conservative undercount is preferable to false stall.
function ordinaryObservation(bound,before,after,requests=[],failed=false){
 const a=before.built.dossier.planning_fingerprint,b=after.built.dossier.planning_fingerprint;
 const prior=before.inspection.research_potential?.actions||[],next=after.inspection.research_potential?.actions||[];
 const observed=new Set(),observedKeys=new Set(),settled=[];
 const actionKey=x=>require('./route-luna-continuation-plan.cjs').ordinaryActionKey(bound.p.candidate_ref,x);
 const ledger=readOptional(path.join(bound.dir,'paid-calls.json'),{entries:{}}).entries||{};
 const sourceHistory=wall.load(bound.dir).searches||[];
 const badStatus=requests.some(x=>wall.isPrechargeRefusal(x.status)||/unknown|reserved|error|unusable|technical/iu.test(x.status||''));
 if(!failed&&!badStatus){
   for(const r of requests){
     const l=ledger[r.request_sha256];
     if(l?.status!=='settled'||!l.response||r.existing_receipt===true||r.status!=='settled')continue;
     const stage=r.stage||r.kind||'';
     if(l.kind!==stage)continue;
     let matches=[];
     if(/^source_deep_search_\d+$/u.test(stage)){
       const exact=sourceHistory.find(x=>x.request_sha256===r.request_sha256&&x.status==='settled');
       if(exact)matches=prior.filter(x=>x.kind==='targeted_source_strategy'&&x.refs.includes(exact.target_key)&&x.refs.includes(exact.strategy));
     }else if(/^photo_deep_search_\d+$/u.test(stage)){
       const round=Number(stage.split('_').at(-1));
       const h=(after.row.photo_search_history||[]).find(x=>x.round===round&&x.status==='settled'&&x.search_steering?.outcome==='no_new_usable_evidence');
       if(h)matches=prior.filter(x=>x.kind==='distinct_image_search_angle'&&x.refs.includes(h.search_steering.semantic_key));
     }else if(stage==='visual_deep_review'||stage==='visual_review'){
       const previous=new Set((before.row.visual_recommendations||[]).map(x=>JSON.stringify([x.id,x.context_review_key])));
       const actual=(after.row.visual_recommendations||[]).filter(x=>!previous.has(JSON.stringify([x.id,x.context_review_key]))).map(x=>x.id);
       matches=prior.filter(x=>x.kind==='review_existing_images'&&x.refs.length>0&&x.refs.every(id=>actual.includes(id)));
     }else if(/^quality_distinct_sections_/u.test(stage)){
       matches=prior.filter(x=>x.kind==='premium_copy_information_or_audit'&&after.row.quality_enrichment?.audit&&a!==b);
     }else if(/^luna_image_led_/u.test(stage)){
       matches=prior.filter(x=>x.kind==='image_led_copy_or_audit'&&a!==b);
     }
     if(matches.length===1){observed.add(matches[0].kind);observedKeys.add(actionKey(matches[0]));settled.push({kind:matches[0].kind,action_key:actionKey(matches[0]),stage,request_sha256:r.request_sha256});}
   }
   if(a!==b)for(const x of prior)if(x.mode==='local'&&!next.some(y=>actionKey(y)===actionKey(x))){observed.add(x.kind);observedKeys.add(actionKey(x));}
 }
 return {observation_policy:'LUNA_ORDINARY_EXECUTION_V2',candidate_ref:bound.p.candidate_ref,
  before_material:a,after_material:b,outcome:a===b&&observed.size?'no_distinct_progress':a!==b?'changed_or_deferred':'not_observed_or_deferred',
  normal_action_tried:observed.size>0,attempted_actions:[...observed].sort(),attempted_action_keys:[...observedKeys].sort(),settled_action_receipts:settled,
  publication_allowed:false};
}
function recordOrdinary(bound,before,after,requests=[],failed=false){
 if(require('./route-luna-site-policy.cjs').visitorProfileEnabled(bound.manifest)){
  const actual=ordinaryObservation(bound,before,after,requests,failed);
  const old=observation(bound);
  // A later no-op or resource refusal does not erase prior proved attempts.
  if(actual.before_material===actual.after_material&&old?.observation_policy==='LUNA_ORDINARY_EXECUTION_V2'&&
     old.before_material===actual.before_material&&old.after_material===actual.after_material&&old.outcome==='no_distinct_progress'){
    actual.attempted_actions=[...new Set([...old.attempted_actions,...actual.attempted_actions])].sort();
    actual.attempted_action_keys=[...new Set([...(old.attempted_action_keys||[]),...actual.attempted_action_keys])].sort();
    actual.settled_action_receipts=[...new Map([...(old.settled_action_receipts||[]),...actual.settled_action_receipts].map(x=>[x.request_sha256,x])).values()];
    if(actual.attempted_action_keys.length){actual.normal_action_tried=true;actual.outcome='no_distinct_progress';}
  }
  atomic(observationFile(bound),actual);return actual;
 }
 const a=before.built.dossier.planning_fingerprint,b=after.built.dossier.planning_fingerprint;
 const meaningful=!failed&&!requests.some(x=>wall.isPrechargeRefusal(x.status)||/unknown|reserved|error/iu.test(x.status||''));
 atomic(observationFile(bound),{candidate_ref:bound.p.candidate_ref,before_material:a,after_material:b,
  outcome:a===b&&meaningful?'no_distinct_progress':'changed_or_deferred',normal_action_tried:meaningful,
  attempted_actions:before.inspection.actions||[],publication_allowed:false});
}
function observedActions(bound,host){
 const o=observation(bound),material=host.built.dossier.planning_fingerprint;
 return o?.observation_policy==='LUNA_ORDINARY_EXECUTION_V2'&&o.normal_action_tried===true&&o.outcome==='no_distinct_progress'&&o.before_material===material&&o.after_material===material?o.attempted_action_keys||[]:[];
}
function currentHost(bound,row,checked){
 const host=e1.hostContext(bound,row,checked);
 const key=dedup.planningIdentity(host.built).material_key;
 const plans=[...memory.view(bound.dir,memory.load(bound)).plans.values()];
 const prior=plans.filter(p=>p.intent.material_key===key&&p.closed?.reason==='need_context_window').at(-1);
 const next=prior?.intent.snapshot.dossier.next_window;
 if(Number.isInteger(next)&&next>0&&!plans.some(p=>p.intent.material_key===key&&p.intent.snapshot.dossier.window===next&&!['precharge_refused','invalidated_unstarted'].includes(p.outcome?.status))){
  try{return e1.hostContext(bound,row,checked,{window:next});}catch(error){if(!/window no longer exists/u.test(error.message))throw error;}
 }
 return host;
}
function describe(bound,row,checked){
 const pending=e1.inspectPending(bound.dir,bound.p);
 if(pending)return {pending,decision:'resume_existing',key:pending.key};
 if(!row||row.not_started||row.unreadable_original_checkpoint_preserved)return {decision:'ordinary_work',key:null};
 const host=currentHost(bound,row,checked);
 if(host.resources.released)return {decision:'already_released',key:null};
 const d=e1.prepare(bound,host,observation(bound));
 const profiled=require('./route-luna-site-policy.cjs').visitorProfileEnabled(bound.manifest);
 const completed=profiled?observedActions(bound,host):[];
 const selected=profiled?require('./route-luna-continuation-plan.cjs').chooseAction(host.inspection.research_potential,{completed}):null;
 return {decision:d.decision,reason:d.reason,authorization_status:d.authorization_status,host,...(profiled?{selected_action:selected,observed_action_keys:completed}:{}),
  key:finance.hash([host.built.dossier.planning_fingerprint,host.built.dossier.window,observation(bound),d.decision,d.authorization_status||null,
   memory.readState(bound.dir)?.events.at(-1)?.hash||null]),prepared:d};
}
async function planStep(bound,host,pending=null){
 requireLive(bound);
 let saved;
 if(pending){
  if(pending.phase!=='resume_plan_intent')bad('wrong planning replay selection');
  saved=memory.recoverPlan(bound,pending.plan_id);
  if(saved.status!=='proved_unstarted')bad('plan no longer unstarted');
  if(saved.built.dossier.planning_fingerprint!==host.built.dossier.planning_fingerprint){
   const out=memory.invalidateUnstartedPlan(bound,pending.plan_id,host.built);return result(out.status);
  }
 }else{
  const d=e1.prepare(bound,host,observation(bound));
  if(d.decision!=='propose_planning'||d.authorization_status!=='fits_original_authorization')return result(d.authorization_status||d.decision);
  const started=memory.beginPlan(bound,host.built,d.call);
  if(started.status!=='plan_intent_saved')return result(started.status);
  saved=memory.recoverPlan(bound,started.id);
 }
 const intent=saved.record.intent,answer=await finance.charge(bound,intent.kind,saved.call,{planner:true,intent});
 if(wall.isPrechargeRefusal(answer.status))return result(memory.settlePlan(bound,intent.id,{refusal:answer.status}).status,{request_status:answer.status});
 if(answer.status==='reserved_unknown')bad('planner charge unresolved');
 const settled=memory.settlePlan(bound,intent.id);
 if(settled.status==='unknown_charge')bad('planner receipt unresolved');
 return result(settled.status,{request_status:answer.status});
}
// Actual worker payer: every new stage is durably attached to the action
// before the same core.charged() entry point is called. No new budget.
function stagePayer(bound,id,{replayOnly=false}={}){
 const refusals=[],trace=[];
 const pay=async(root,dir,kind,call)=>{
  if(path.resolve(root)!==bound.root||path.resolve(dir)!==bound.dir)bad('foreign worker charge');
  const existing=finance.receipt(bound.dir,call.request_sha256,kind);
  if(existing){
   const answer=await finance.charge(bound,kind,call);trace.push({kind,request_sha256:call.request_sha256,status:answer.status,reused:true});
   if(answer.status==='reserved_unknown')bad('unresolved worker receipt');return answer;
  }
  if(replayOnly&&!clock.mayBeginPaid()){refusals.push('time_budget_exhausted');return {status:'time_budget_exhausted'};}
  if(replayOnly)bad('changed worker context cannot authorize a new request');
  const stage=memory.beginStage(bound,id,kind,call);
  if(wall.isPrechargeRefusal(stage.status)){refusals.push(stage.status);return {status:stage.status};}
  if(!['stage_intent_saved','proved_unstarted','reuse_receipt','settled','settled_unusable'].includes(stage.status))bad('worker stage cannot proceed: '+stage.status);
  const answer=await finance.charge(bound,kind,call,{intent:stage.intent});
  trace.push({kind,request_sha256:call.request_sha256,status:answer.status,reused:stage.status==='reuse_receipt'||stage.status==='settled'||stage.status==='settled_unusable'});
  if(wall.isPrechargeRefusal(answer.status)){
   refusals.push(answer.status);
   if(stage.intent)memory.recordStageRefusal(bound,id,call.request_sha256,answer.status);
  }
  if(answer.status==='reserved_unknown')bad('worker charge unresolved');
  return answer;
 };
 return {pay,refusals,trace,onRefusal:x=>{if(wall.isPrechargeRefusal(x?.status))refusals.push(x.status);}};
}
function persist(bound,host,output,rows,proofs){
 const mediaFile=path.join(bound.dir,'media-batch-01.json'),rowFile=path.join(bound.dir,'place-result.json');
 if(!fs.existsSync(rowFile)||read(rowFile).place_ref!==bound.p.candidate_ref||host.row.place_ref!==bound.p.candidate_ref)bad('worker changed frozen row');
 let added=0;
 // quality.run uses its own durable media and proof path; reload that
 // authoritative media rather than replacing it with a stale snapshot.
 if(['repair_editorial_copy','premium_audit'].includes(output.tool)){
  const batch=readOptional(mediaFile,null);
  if(batch){host.mediaBatch=batch;host.media=batch.reports?.[0]||{};}
 }
 if(output.result?.candidates?.length){
  if(!host.mediaBatch)bad('missing media workspace for new metadata');
  if(!Array.isArray(host.media.alternatives))host.media.alternatives=[];
  added=completion.appendPictures(host.media,output.result.candidates);
 }
 if(host.mediaBatch){
  if(host.media.place_ref&&host.media.place_ref!==bound.p.candidate_ref)bad('foreign worker media');
  if(output.result?.leads)host.media.unverified_openverse_leads=[...new Map([...(host.media.unverified_openverse_leads||[]),...output.result.leads].filter(x=>x?.source_url).map(x=>[x.source_url,x])).values()].slice(-100);
  host.mediaBatch.reports[0]=host.media;atomic(mediaFile,host.mediaBatch);
 }
 const report=completion.sourceReport(bound.dir,bound.p),extra=readOptional(path.join(bound.dir,'luna-extra-sources.json'),{rounds:[]});
 const checked=proof.inspect(host.row,host.mediaBatch?host.media:null,{site:bound.p,sources:report.sources,evidence:ai.collectEvidence(report),sourceSearch:{rounds:new Set((extra.rounds||[]).filter(x=>x.search_response_id).map(x=>x.round)).size}});
 quality.bindLegacyEditorialEvidence(host.row,host.row.auto_release_gate);
 quality.rebindAdditiveEditorialEvidence(host.row,checked);
 host.row.auto_release_gate=checked;
 host.row.research_diagnosis=require('./route-luna-proof-diagnosis.cjs').describe(checked);
 host.row.status=host.row.research_diagnosis.card_status;
 host.row.gallery_candidate_count=completion.allPictures(host.media).filter(completion.metadataReady).length;
 host.row.quality_blockers=checked.blockers;
 host.row.publication_allowed=false;
 host.row.knowledge_base=require('./route-luna-knowledge-base.cjs').snapshot(bound.p,report.sources,checked);
 atomic(rowFile,host.row);
 rows[bound.index]=host.row;proofs[bound.index]=checked;
 return {added,checked,host:e1.hostContext(bound,host.row,checked)};
}
function pendingStages(bound,id){
 const a=memory.view(bound.dir,memory.load(bound)).actions.get(id);
 if(!a||a.outcome)bad('no open action');
 return a;
}
function finish(bound,a,host,refusal=null){
 const material=host.built.dossier.planning_fingerprint,old=new Set(a.intent.progress||[]);
 const gain=Boolean(a.intent.progress&&material!==a.intent.material&&progress(host).some(x=>!old.has(x)));
 return memory.finishAction(bound,a.intent.id,{status:refusal?'deferred':gain?'settled':'no_gain',after_material:material,gained_evidence:!refusal&&gain,refusal});
}
function validateResumeReferences(bound,host,pending){
 const saved=memory.recoverPlan(bound,pending.plan_id),r=finance.receipt(bound.dir,saved.record.intent.request_sha256,saved.record.intent.kind);
 if(r?.status!=='settled')bad('missing plan receipt');
 const plan=planner.parse(r.entry.response.output,saved.built,saved.call);
 if(!isDeepStrictEqual(plan,saved.record.outcome?.plan))bad('stored plan differs from receipt');
 const a=pendingStages(bound,pending.action_id);
 if(!a.intent.command||!isDeepStrictEqual(a.intent.command.action,plan.actions[pending.action_index]))bad('missing exact durable worker command');
 return {a,plan};
}
async function actionStep(bound,host,pending,{rows,proofs,pool}){
 requireLive(bound);
 const resume=pending.phase==='resume_action';
 let validated,prior=null;
 if(resume){
  prior=validateResumeReferences(bound,host,pending).a;
  // A crash after a worker's durable result but before its logical outcome
  // is settled from the actual current evidence. No repeat paid search.
  const changed=host.built.dossier.planning_fingerprint!==prior.intent.material;
  const receiptWork=host.inspection.receipt_work||[];
  const unfinished=prior.stages.filter(s=>!s.refused&&memory.stageState(bound.dir,s)==='proved_unstarted');
  const freeTool=['search_commons','search_wikidata','search_openverse','crawl_original_source','recover_existing_images'].includes(prior.intent.tool);
   const completedSourceStage=prior.stages.some(s=>!s.refused&&/^source_deep_search_\d+$/u.test(s.kind)&&['settled','settled_unusable'].includes(memory.stageState(bound.dir,s)))&&!wall.pendingSearch(bound.dir);
  if((changed||completedSourceStage)&&!receiptWork.length&&!freeTool&&(!unfinished.length||changed)){
   for(const stage of unfinished)memory.abandonUnstartedStage(bound,prior.intent.id,stage.request_sha256,host.built);
   const out=finish(bound,pendingStages(bound,prior.intent.id),host);
   return result(out.status,{recovered_durable_result:true,checked:host.checked});
  }
 }
 try{validated=e1.revalidate(bound,host,pending,{allowChangedResume:resume});}
 catch(error){
  if(/FINANCIAL_STATE_UNSAFE/u.test(error.message)||resume)throw error;
  if(!/reference|coordinator tool|gap|eligible|hypothesis|query|question|original|target|operational research|proof|venue|source|research need|semantic scope/iu.test(error.message))throw error;
  memory.skipAction(bound,pending.plan_id,pending.action_index,'no_longer_valid');
  return result('no_longer_valid');
 }
 const {command,current,adapter}=validated;
 const blocked=current.identity.status==='unchanged_action_already_completed'?current.identity.status:skip.has(current.query?.status)?current.query.status:skip.has(current.source?.status)?current.source.status:null;
 if(blocked&&!resume){memory.skipAction(bound,pending.plan_id,pending.action_index,blocked);return result(blocked);}
 if(!resume&&current.query?.status==='deferred_existing_provider_backoff')return result('provider_backoff_deferred');
 if(!resume&&current.source?.status==='existing_source_receipt_first')return result('source_receipt_first_preserved');
 if(host.resources.remaining_ms===0&&!resume)return result('time_budget_exhausted');
 const started=resume?{status:'action_intent_saved',id:prior.intent.id}:memory.beginAction(bound,pending.plan_id,pending.action_index,command,{progress:progress(host)});
 if(started.status!=='action_intent_saved')return result(started.status);
 const a=pendingStages(bound,started.id);
 const payment=stagePayer(bound,started.id,{replayOnly:resume&&validated.changed===true});
 let out;
 if(local.has(command.action.tool)){
  // Local replay after metadata was saved but before outcome: the
  // already durable metadata is available to the following proof stage.
  out=resume&&validated.changed?{status:'local_recovery_replayed'}:adapter.local(command);
 }else{
  if(clock.expired()&&!resume)return result('time_budget_exhausted');
  // A previous source receipt is reconciled by the same source worker.
  // Stored command controls the original strategy; the current validator
  // still checks the exact original evidence and active research target.
  out=await adapter.live(command,{authorization:bound,actionId:started.id,rows,proofs,pool,
   remaining:()=>finance.resources(bound).remaining_usd,pay:payment.pay,onRefusal:payment.onRefusal,replay:resume});
 }
 const persisted=persist(bound,host,{tool:command.action.tool,result:out},rows,proofs);
 safe.ensureFinanciallySettled(bound.root);
 const refusal=payment.refusals.at(-1)||[out?.status,out?.callStatus,...(command.action.tool==='review_original_passages'?[host.row.completion_last_status]:[]),...(['repair_editorial_copy','premium_audit'].includes(command.action.tool)?[host.row.quality_pass_status]:[])].find(wall.isPrechargeRefusal)||null;
 // A paid source response can still have outstanding original-page work
 // after the clock expires. Keep that action open, not "no gain".
 if(out?.original_citations_pending||persisted.host.inspection.receipt_work?.length&&refusal)return result('worker_receipt_pending',{checked:persisted.checked,requests:payment.trace});
 const outcome=finish(bound,pendingStages(bound,started.id),persisted.host,refusal);
 return result(outcome.status,{worker_status:out?.status||out?.callStatus||null,added:persisted.added,checked:persisted.checked,requests:payment.trace});
}
async function step(bound,row,checked,cohort){
 requireLive(bound);
 const pending=e1.inspectPending(bound.dir,bound.p);
 if(pending?.phase==='billing_reconciliation')bad('unresolved charge');
 if(['settle_plan_receipt','close_plan'].includes(pending?.phase))return result(e1.replay(bound,pending).status||pending.phase);
 const host=currentHost(bound,row,checked);
 if(pending?.phase==='resume_plan_intent')return planStep(bound,host,pending);
 if(pending)return actionStep(bound,host,pending,cohort);
 return planStep(bound,host);
}
// Read-only current verdict, also usable after a resource release. A
// released card cannot buy a new plan; that fact alone is not exhaustion.
function terminalAssessment(bound,row,checked){
 const pending=e1.inspectPending(bound.dir,bound.p);
 if(pending)return {eligible:false,reason:'coordinator_checkpoint_pending',material_fingerprint:null,publication_allowed:false};
 const host=currentHost(bound,row,checked),material=host.built.dossier.planning_fingerprint;
 const result=(eligible,reason)=>({eligible,reason,material_fingerprint:material,publication_allowed:false});
 if(host.inspection.actions?.length||host.inspection.billing_blocked||host.inspection.technical_image_blocker||host.inspection.technical_source_blocker||
    host.inspection.research_potential?.pending_checkpoint||host.inspection.research_potential?.technical_blocker_present||
    host.inspection.research_potential?.resource_deferral_present||host.checked?.automatic_card_ready)
   return result(false,'current_work_or_blocker');
 const d=e1.prepare(bound,host,observation(bound));
 if(require('./route-luna-site-policy.cjs').visitorProfileEnabled(bound.manifest)&&host.resources.remaining_ms<=clock.MIN_SAFE_PAID_REQUEST_WINDOW_MS)return result(false,'original_paid_window_unavailable');
 if(d.decision==='no_planning'&&d.reason==='no_specific_planning_problem')return result(true,'no_specific_planning_problem');
 if(d.decision!=='no_new_plan')return result(false,d.reason||'coordinator_not_terminal');
 const key=dedup.planningIdentity(host.built).material_key;
 // L26.3 (new campaigns only): a planner request for exactly this material
 // that was paid but unusable may not be repeated (unchanged input), so it
 // has ended too; otherwise the place would stay open forever.
 const ended=row?.open_policy!==undefined?['completed','no_distinct_action','unusable_paid']:['completed','no_distinct_action'];
 const closed=[...memory.view(bound.dir,memory.load(bound)).plans.values()].find(p=>p.intent.material_key===key&&ended.includes(p.closed?.reason));
 return result(Boolean(closed),closed?'current_plan_completed_without_further_work':'no_valid_current_completed_plan');
}
function terminalEligible(bound,row,checked){
 if(require('./route-luna-site-policy.cjs').visitorProfileEnabled(bound.manifest))return terminalAssessment(bound,row,checked).eligible;
 if(e1.inspectPending(bound.dir,bound.p))return false;
 const d=describe(bound,row,checked);
 if(d.host?.inspection.actions?.length||d.host?.inspection.billing_blocked||d.host?.inspection.technical_image_blocker||d.host?.inspection.technical_source_blocker)return false;
 if(d.decision==='no_planning'&&d.reason==='no_specific_planning_problem')return true;
 if(d.decision!=='no_new_plan')return false;
 const key=dedup.planningIdentity(d.host.built).material_key;
 return [...memory.view(bound.dir,memory.load(bound)).plans.values()].some(p=>p.intent.material_key===key&&['completed','no_distinct_action'].includes(p.closed?.reason));
}
module.exports={progress,recordOrdinary,ordinaryObservation,observedActions,observation,currentHost,describe,planStep,stagePayer,persist,actionStep,step,terminalEligible,terminalAssessment};

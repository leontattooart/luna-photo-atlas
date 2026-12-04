'use strict';
// L20.2g: advisory only, no candidate admission, no ledger or cohort change.
const fs=require('node:fs'),path=require('node:path');
const {read}=require('../route-area-review.cjs');
const VERSION='LUNA_REPLACEMENT_RECOMMENDATION_V1';
const isHash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/u.test(x);
const arr=x=>Array.isArray(x)?x:[];
const optional=(dir,file,alt=null)=>fs.existsSync(path.join(dir,file))?read(path.join(dir,file)):alt;
function firstChance(p,row,sourceBatch,mediaBatch){
 const source=sourceBatch?.reports?.[0],media=mediaBatch?.reports?.[0];
 return Boolean(row?.place_ref===p.candidate_ref&&row.publication_allowed===false&&!row.not_started&&
   !row.initial_research_retry_required&&!row.unreadable_original_checkpoint_preserved&&!row.error&&!row.completion_last_error&&
   !['started','unstarted','technical_error','technical_retryable_nonfinancial','completion_error_recoverable'].includes(row.status)&&
   sourceBatch?.schema===1&&sourceBatch.status==='complete'&&sourceBatch.publication_allowed===false&&sourceBatch.reports?.length===1&&
   source?.place_ref===p.candidate_ref&&Array.isArray(source.sources)&&
   mediaBatch?.schema===1&&mediaBatch.publication_allowed===false&&mediaBatch.reports?.length===1&&media?.place_ref===p.candidate_ref&&
   Array.isArray(media.photo_candidates)&&Array.isArray(media.alternatives));
}
function evaluate({p,index,row,checked,potential,goal,premiumCount,first_chance=false,certificate=null,card=null,
 currentSignature=null,coordinator=null,authorizationBinding=null,financiallySettled=false,sharedUsd=null,remainingMs=null,
 technicalError=false,goalKnown=true}){
 const ref=p?.candidate_ref;
 const reasons=[];
 function add(reason){if(!reasons.includes(reason))reasons.push(reason);}
 if(typeof ref!=='string'||!ref||!Number.isSafeInteger(index)||index<0)throw Error('Invalid replacement candidate binding');
 if(!potential||potential.policy!=='LUNA_RESEARCH_POTENTIAL_V1'||potential.candidate_ref!==ref) add('missing_current_research_potential');
 if(row&&row.place_ref!==ref||checked?.place_ref&&checked.place_ref!==ref) add('foreign_candidate_evidence');
 if(!goalKnown||!Number.isSafeInteger(goal)||goal<=0||!Number.isSafeInteger(premiumCount)||premiumCount<0)add('goal_state_unverified');
 else if(premiumCount>=goal)add('premium_goal_already_met');
 if(checked?.automatic_card_ready||potential?.machine_ready||potential?.editorial_approved)add('preserve_machine_ready_or_premium_card');
 if(!row||row.not_started||!first_chance)add('first_chance_not_proved');
 if(!potential?.exhaustion_established||potential.execution_state!=='exhausted_current_scope'||
    potential.exhaustion_basis!=='validated_current_terminal_resource_release')add('current_exhaustion_not_proved');
 if(potential?.has_concrete_work||arr(potential?.actions).length||potential?.pending_checkpoint||potential?.optional_gallery_pending||
    potential?.channels?.images?.distinct_angle||potential?.channels?.information?.distinct_strategy)add('remaining_work_or_checkpoint');
 if(potential?.channels?.billing?.blocked||potential?.execution_state==='billing_reconciliation'||!financiallySettled)add('financial_state_not_confirmed_settled');
 if(technicalError||potential?.technical_blocker_present||potential?.channels?.images?.technical_pause||potential?.channels?.information?.technical_pause)add('technical_pause_or_error');
 if(potential?.resource_deferral_present||potential?.channels?.images?.budget_pause||potential?.channels?.information?.budget_pause||potential?.channels?.quality?.budget_pause||
    potential?.execution_state==='deferred_budget')add('resource_deferral_not_exhaustion');
 if(potential?.deadline_expired||!Number.isFinite(remainingMs)||remainingMs<=require('./route-luna-time-budget.cjs').MIN_SAFE_PAID_REQUEST_WINDOW_MS)add('original_paid_window_unavailable');
 if(!require('./route-luna-completion-budget.cjs').mayBeginNewCard(sharedUsd))add('shared_new_card_reserve_unavailable');
 if(!isHash(currentSignature)||potential?.evidence_signature!==currentSignature||
    certificate?.candidate_ref!==ref||certificate?.reason!=='terminal_incomplete'||certificate?.evidence_signature!==currentSignature||
    card?.candidate_ref!==ref||card?.index!==index+1||card?.released!=='terminal_incomplete')add('current_terminal_certificate_not_validated');
 if(!isHash(authorizationBinding)||coordinator?.eligible!==true||!isHash(coordinator.material_fingerprint)||
    !['no_specific_planning_problem','current_plan_completed_without_further_work'].includes(coordinator.reason))add('current_coordinator_terminal_verdict_missing');
 const recommend=reasons.length===0;
 return {schema:1,policy:VERSION,candidate_ref:ref,original_index:index+1,
   decision:recommend?'consider_reserve_candidate':'preserve_existing_candidate',
   reasons:recommend?['current_mandatory_research_exhausted_after_first_chance']:reasons,
   evidence_signature:potential?.evidence_signature||null,material_fingerprint:coordinator?.material_fingerprint||null,
   authorization_binding:authorizationBinding,first_chance_proved:first_chance,
   terminal_resource_certificate_current:!reasons.includes('current_terminal_certificate_not_validated'),
   coordinator_terminal_reason:coordinator?.reason||null,
   original_goal:goal,premium_count:premiumCount,shared_available_usd:sharedUsd,remaining_ms:remainingMs,
   requires_fresh_admission_validation:true,requires_suitable_unique_reserve:true,
   preserves_original_dossier:true,authorizes_replacement:false,authorizes_resource_release:false,
   authorizes_paid_request:false,publication_allowed:false};
}
function fromCampaign(root,p,index,row,checked,potential,options={}){
 const {goal,premiumCount}=options;
 try{return inspectCampaign(root,p,index,row,checked,potential,{goal,premiumCount});}
 catch(error){
   // Preserve the existing package-wide financial fail-closed behavior.
   if(/FINANCIAL_STATE_UNSAFE|frozen candidate mismatch|immutable|checkpoint order mismatch/iu.test(String(error?.message||error)))throw error;
   require('./route-luna-safe-continuation.cjs').ensureFinanciallySettled(root);
   return evaluate({p,index,row,checked,potential,goal,premiumCount,technicalError:true});
 }
}
// Recompute the same evidence proof used by the queue. Existing sourceReport
// may refresh local evidence caches; this never performs provider requests.
function currentDossier(root,p,index){
 const dir=path.join(root,'places',String(index+1).padStart(3,'0'));
 const row=optional(dir,'place-result.json'),state=optional(dir,'luna-completion-state.json',{}),
   sourceBatch=optional(dir,'source-batch-01.json'),mediaBatch=optional(dir,'media-batch-01.json');
 if(!row)return {row:null,dir,state,sourceBatch,mediaBatch,proof:null};
 if(row.place_ref!==p.candidate_ref||row.publication_allowed!==false||
    !require('./route-luna-site-policy.cjs').visitorProfileEnabled(row))throw Error('FINANCIAL_STATE_UNSAFE: foreign candidate dossier or row policy');
 for(const batch of [sourceBatch,mediaBatch])if(batch&&
   (batch.schema!==1||batch.publication_allowed!==false||batch.reports?.length!==1||batch.reports[0]?.place_ref!==p.candidate_ref))
   throw Error('FINANCIAL_STATE_UNSAFE: foreign candidate evidence batch');
 if(row.not_started)return {row,dir,state,sourceBatch,mediaBatch,proof:null};
 const report=require('./route-luna-complete-place.cjs').sourceReport(dir,p),extra=optional(dir,'luna-extra-sources.json',{rounds:[]});
 const proof=require('./route-luna-evidence-proof.cjs').inspect(row,mediaBatch?.reports?.[0]||null,{site:p,sources:report.sources,
   evidence:require('./route-area-ai.cjs').collectEvidence(report),
   sourceSearch:{rounds:new Set(arr(extra.rounds).filter(x=>x.search_response_id).map(x=>x.round)).size}});
 return {row,dir,state,sourceBatch,mediaBatch,proof};
}
// Fresh advisory, not a payment or replacement permission. The caller in
// 10d computes goal progress from current persisted dossiers, never a report.
function freshFromCampaign(root,p,index,{goal,premiumCount}={}){
 try{return inspectCampaign(root,p,index,null,null,null,{goal,premiumCount,freshOnly:true});}
 catch(error){
  if(/FINANCIAL_STATE_UNSAFE|frozen candidate mismatch|immutable|checkpoint order mismatch/iu.test(String(error?.message||error)))throw error;
  require('./route-luna-safe-continuation.cjs').ensureFinanciallySettled(root);
  return evaluate({p,index,goal,premiumCount,technicalError:true});
 }
}
function inspectCampaign(root,p,index,row,checked,potential,{goal,premiumCount,freshOnly=false}={}){
 const policy=require('./route-luna-site-policy.cjs'),budget=require('./route-luna-budget-policy.cjs');
 const manifest=budget.readCampaignBudget(root);
 if(!policy.visitorProfileEnabled(manifest))return null;
 const inputs={p,index,row,checked,potential,goal,premiumCount};
 // No speculative coordinator work for paused/unfinished or ready cards.
 // Actual admission will have to re-run this check against current state.
 if(!freshOnly&&(potential?.candidate_ref!==p.candidate_ref||!potential?.exhaustion_established||checked?.automatic_card_ready||premiumCount>=goal)){
   const state=potential?.execution_state;
   return {schema:1,policy:VERSION,candidate_ref:p.candidate_ref,original_index:index+1,
     decision:'preserve_existing_candidate',reasons:[potential?.candidate_ref!==p.candidate_ref?'missing_current_research_potential':premiumCount>=goal?'premium_goal_already_met':
       checked?.automatic_card_ready||potential?.machine_ready?'preserve_machine_ready_or_premium_card':
       state==='billing_reconciliation'?'financial_state_not_confirmed_settled':state==='deferred_budget'?'resource_deferral_not_exhaustion':
       state==='deferred_time'?'original_paid_window_unavailable':state==='technical_retryable'?'technical_pause_or_error':
       row?.not_started||!row?'first_chance_not_proved':potential?.pending_checkpoint||potential?.has_concrete_work?'remaining_work_or_checkpoint':'current_exhaustion_not_proved'],
     evidence_signature:potential?.evidence_signature||null,material_fingerprint:null,
     requires_fresh_admission_validation:true,requires_suitable_unique_reserve:true,preserves_original_dossier:true,
     authorizes_replacement:false,authorizes_resource_release:false,authorizes_paid_request:false,publication_allowed:false};
 }
 const finance=require('./route-luna-coordinator-finance.cjs'),safe=require('./route-luna-safe-continuation.cjs'),
   pool=require('./route-luna-resource-pool.cjs'),clock=require('./route-luna-time-budget.cjs'),
   execution=require('./route-luna-coordinator-execution.cjs'),
   plan=require('./route-luna-continuation-plan.cjs');
 // scope validates original fixed cohort and exclusive owner. Re-read the
 // resource pool; a supplied snapshot can never substitute for this check.
 const bound=finance.scope(root,index,p);
 safe.ensureFinanciallySettled(root);
 const resources=pool.snapshot(root),card=resources.cards.find(x=>x.package_id===resources.package_id&&x.index===index+1&&x.candidate_ref===p.candidate_ref);
 const dossier=currentDossier(root,p,index),{row:current,state,sourceBatch,mediaBatch,proof}=dossier,
   certificate=optional(bound.dir,pool.FILE);
 if(!current||!proof)return evaluate({...inputs,row:current,technicalError:true});
 const started=firstChance(p,current,sourceBatch,mediaBatch);
 const actual=finance.resources(bound);
 const inventory=plan.inspect(root,bound.dir,p,current,proof,state,actual.remaining_usd);
 const currentSignature=inventory.evidence_signature||null;
 const fresh=plan.researchPotential(p,current,proof,inventory,state,{remainingUsd:actual.remaining_usd,
   timeExpired:actual.remaining_ms<=clock.MIN_SAFE_PAID_REQUEST_WINDOW_MS,
   terminalEvidence:card?.released==='terminal_incomplete'&&certificate?{...certificate,validated_resource_release:true}:null,
   unreadable:fs.existsSync(path.join(bound.dir,'luna-isolated-place-error.json'))});
 // Don't let a previous report or changed signature authorize the new
 // contract; only the current re-inspected candidate can be recommended.
 const coordinator=fresh.exhaustion_established&&(freshOnly||currentSignature===potential.evidence_signature)?
   execution.terminalAssessment(bound,current,proof):null;
 return evaluate({...inputs,row:current,checked:proof,potential:fresh,first_chance:started,certificate,card,currentSignature,coordinator,
   authorizationBinding:bound.binding,financiallySettled:true,sharedUsd:resources.shared_available_usd,remainingMs:actual.remaining_ms,
   technicalError:fs.existsSync(path.join(bound.dir,'luna-isolated-place-error.json'))});
}
module.exports={VERSION,firstChance,evaluate,fromCampaign,freshFromCampaign,currentDossier};

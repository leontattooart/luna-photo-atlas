'use strict';
// K3: deterministic decision support, never permission to execute a request.
// Host supplies current evidence and E1 inventory. No IO, calls or state mutation.
// Later K8-K10 must bind these decisions to actual charged() / owner / clock.
const crypto=require('node:crypto'),mode=require('./route-luna-coordinator-mode.cjs'),clock=require('./route-luna-time-budget.cjs');
const context=require('./route-luna-coordinator-context.cjs');
const arr=x=>Array.isArray(x)?x:[];
const hash=x=>crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex');
const isHash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/u.test(x);
function result(decision,reason,extra={}){
 return {decision,reason,authorizes_paid_request:false,publication_allowed:false,...extra};
}
function classify({manifest,seed,env={},built,financiallySettled,planState={},observation=null,plannerReservationUsd=null,deadlineMs=null,nowMs=Date.now()}){
 const enabled=mode.assertMode(manifest,seed,{env});
 if(!enabled)return result('legacy','coordinator_disabled');
 const d=built?.dossier,diag=built?.diagnosis||d?.diagnosis;
 if(d?.schema!==context.SCHEMA||!isHash(d.planning_fingerprint)||!diag||!d.place?.candidate_ref)throw Error('Missing valid host dossier');
 if(!Array.isArray(seed?.candidates)||!seed.candidates.some(x=>x.candidate_ref===d.place.candidate_ref))throw Error('Coordinator place is not in frozen cohort');
 if(!Number.isFinite(nowMs)||deadlineMs!==null&&!Number.isSafeInteger(deadlineMs))throw Error('Invalid coordinator decision clock');
 const left=d.resources?.remaining_usd,ms=d.resources?.remaining_ms;
 if(!Number.isFinite(left)||left<0||!Number.isFinite(ms)||ms<0)throw Error('Invalid resource snapshot');
 // Existing receipt consumption is not a new paid request. Ambiguous
 // charge is NEVER delegated to a planner; the existing financial worker
 // remains responsible for reconciliation across the entire campaign.
 if(diag.billing_blocked||financiallySettled!==true)
  return result('billing_reconciliation','unresolved_or_unverified_campaign_billing');
 const profiled=require('./route-luna-site-policy.cjs').visitorProfileEnabled(manifest);
 const typed=profiled?diag.host_research_potential:null;
 if(typed?.candidate_ref&&typed.candidate_ref!==d.place.candidate_ref)throw Error('Foreign host research potential');
 if(profiled?arr(typed?.actions).some(a=>a.availability==='receipt_pending'):arr(diag.receipt_work).length)return result('ordinary_work','existing_receipt_or_checkpoint_first');
 // An already-approved card may have ordinary optional image work, but
 // never needs a paid planning call solely for a soft gallery deficit.
 if(diag.premium_approved)return result('no_planning','premium_already_approved');
 if(ms===0||deadlineMs!==null&&nowMs>=deadlineMs||profiled&&(ms<=clock.MIN_SAFE_PAID_REQUEST_WINDOW_MS||deadlineMs!==null&&nowMs+clock.MIN_SAFE_PAID_REQUEST_WINDOW_MS>=deadlineMs))return result('deferred','authorized_time_expired');
 // A fresh concrete local task always wins. Only an observed unchanged
 // attempt at that exact E1 action can be diagnosed as stagnant. Do not
 // let a stale generic flag keep an otherwise exhausted place looping.
 const stagnant=observation?.candidate_ref===d.place.candidate_ref&&observation.before_material===d.planning_fingerprint&&observation.after_material===d.planning_fingerprint&&
   observation.outcome==='no_distinct_progress'&&observation.normal_action_tried===true;
 const completedWithoutGain=new Set(stagnant?(profiled?(observation.observation_policy==='LUNA_ORDINARY_EXECUTION_V2'?arr(observation.attempted_action_keys):[]):arr(observation.attempted_actions)):[]);
 if(profiled&&typed){
  const available=arr(typed.actions).filter(a=>['checkpoint_pending','local_work_available','resource_check_required','receipt_pending'].includes(a.availability)&&a.channel!=='undetermined'&&a.kind!=='coordinator_plan'&&!completedWithoutGain.has(a.action_key));
  if(available.length)return result('ordinary_work','concrete_unattempted_host_action');
  if(typed.execution_state==='deferred_budget'||typed.execution_state==='checkpoint_pending'&&arr(typed.actions).some(a=>a.availability==='deferred_budget'))return result('deferred','ordinary_work_resource_deferred');
  if(typed.execution_state==='technical_retryable'&&!diag.blockers.some(x=>/identity|geographic|safety/i.test(x))&&!diag.premium_question)return result('ordinary_work','technical_recovery_not_model_planning');
 }
 if(!profiled&&arr(diag.free_work).some(x=>!completedWithoutGain.has(x)))return result('ordinary_work','existing_free_work_first');
 const pending=arr(diag.open_actions);
 // The optional target alone never justifies purchasing a new plan.
 if(!profiled&&diag.gallery&&['quality','information'].includes(diag.preferred_channel)&&!stagnant)return result('ordinary_work','independent_prioritized_'+diag.preferred_channel);
 if(!profiled&&diag.gallery?.gallery_minimum_met&&pending.includes('optional_gallery_research')&&(!diag.preferred_channel||['gallery_local','gallery_optional'].includes(diag.preferred_channel)))return result('ordinary_work','concrete_optional_gallery_work');
 if(!profiled&&(pending.includes('start_frozen_place')||pending.includes('initial_research_retry')))
  return result('ordinary_work','initial_or_technical_recovery_first');
 // A saved plan is a host-validated checkpoint, not a model instruction.
 // It must remain tied to this candidate and material input. K9 supplies
 // actual durable validation/replay. Do not infer success from its label.
 if(planState.candidate_ref&&planState.candidate_ref!==d.place.candidate_ref)throw Error('Foreign coordinator plan state');
 if(planState.pending_plan===true&&planState.input_fingerprint===d.planning_fingerprint)
  return result('resume_plan','reuse_validated_plan_before_replanning');
 const images=arr(built.inventory?.images),attempts=arr(built.inventory?.attempts);
 const blockers=arr(diag.blockers),imageGap=blockers.some(x=>/gallery|distinct_.*photo|cover_photo|image_count|image/i.test(x));
 const identityGap=blockers.some(x=>/identity|geographic|location|safety/i.test(x))||arr(diag.audit_objections).some(x=>x.geographic||x.topic==='place_identity_or_safety');
 const premiumGap=!!diag.premium_question||arr(diag.premium_missing_topics).length>0;
 const early=require('./route-luna-r7-improvements.cjs').enabled(manifest);
 const technicalImageOnly=Boolean(diag.gallery&&diag.technical_image_blocker&&!identityGap&&!premiumGap&&!blockers.some(x=>/source|fact|german_copy|geographic|safety/i.test(x)&&!/distinct_.*photo|cover_photo/i.test(x)));
 const earlyImageGap=early&&imageGap&&!diag.early_image_provider_unavailable&&!(diag.gallery&&diag.technical_image_blocker)&&!arr(diag.unreviewed_image_ids).length&&(diag.early_image_stalled||!images.some(x=>x.prior_visual_result?.identity_likely&&x.prior_visual_result?.current_context));
 const earlySourceGap=early&&diag.early_source_stalled&&(identityGap||premiumGap||blockers.some(x=>/source|fact|evidence/i.test(x)));
 // When a concrete host-checked new angle already exists, let the same
 // ordinary worker execute it; another paid planner adds no value. Do
 // not turn a nice-to-have target into a new paid planning requirement.
 if(!profiled&&diag.gallery?.distinct_ordinary_angle&&imageGap&&!diag.early_image_provider_unavailable&&!stagnant&&pending.includes('existing_completion_strategy')&&!identityGap&&!premiumGap)
  return result('ordinary_work','distinct_grounded_gallery_angle_available');
 const knownPaidReview=pending.includes('review_existing_images')||pending.includes('review_unused_original_evidence')||pending.includes('resolve_missing_geographic_evidence')||
  pending.includes('premium_copy_information_or_audit')&&!!diag.source_strategy;
 // Positive existing evidence and a concrete normal action beat buying a
 // planner. Generic "existing_completion_strategy" is not such evidence.
 if(!profiled&&knownPaidReview&&!earlyImageGap&&!earlySourceGap&&pending.some(x=>['review_existing_images','review_unused_original_evidence','resolve_missing_geographic_evidence','premium_copy_information_or_audit'].includes(x)&&!completedWithoutGain.has(x)))return result('ordinary_work','concrete_existing_review_or_research');
 const distinctNoGain=new Set(attempts.filter(x=>['settled','settled_unusable_citations_salvaged','unusable_paid','image_strategies_exhausted'].includes(x.status)&&
   (x.channel==='image'?x.new_candidates===0&&(!x.search_angle||x.search_angle.outcome==='no_new_usable_evidence'):x.channel==='information'&&x.new_evidence===0))
   .filter(x=>typeof x.strategy==='string'&&x.strategy.length>0).map(x=>JSON.stringify([x.channel,x.strategy,x.question||'',x.targeted_fields||[]])));
 // A normal search is not ruled out merely by failure count. Escalate
 // when the diagnosis points to a different kind of work: existing
 // licensable but ambiguous imagery, exhausted target, or observed
 // stagnation. Count is a diagnostic hint only, not a budget or stop cap.
 const ambiguous=imageGap&&images.some(x=>x.license_record_plausible&&/weak|ambiguous|stale|unconfirmed/i.test(x.metadata_identity)&&!x.local_unusable);
 const exhausted=/strategies_exhausted|terminal_incomplete|no_specific_gap|no_new_permitted_action/i.test(diag.completion_status)||
   /unresolved_exact_question_not_answered|premium_information_still_insufficient/i.test(diag.premium_phase);
 const stagnated=stagnant&&(!profiled||completedWithoutGain.size>0);
 const signals=[];
 if(earlyImageGap)signals.push('early_no_usable_gallery_plan_before_repeated_paid_search');
 if(earlySourceGap)signals.push('early_unchanged_source_gap_plan_before_repeated_paid_search');
 if(ambiguous)signals.push('licensed_metadata_identity_gap');
 if(exhausted&&!technicalImageOnly&&(blockers.length||premiumGap||!diag.machine_ready))signals.push('normal_paths_exhausted_with_gap');
 if(identityGap&&!diag.source_strategy)signals.push('identity_gap_without_targeted_path');
 if(premiumGap&&!diag.source_strategy&&!pending.includes('premium_copy_information_or_audit'))signals.push('premium_gap_without_targeted_path');
 if(stagnated&&(!diag.technical_image_blocker&&!diag.technical_source_blocker||ambiguous||identityGap||premiumGap))signals.push('ordinary_worker_stagnated');
 // Do not pay a planner merely to fix a technical error; independent
 // substantive gaps may still justify planning, so no blanket place ban.
 if(!signals.length){
  if(diag.technical_image_blocker||diag.technical_source_blocker)return result('ordinary_work','technical_recovery_not_model_planning');
  if(pending.length&&(!profiled||!typed||arr(typed.actions).some(a=>a.availability==='specific_gap_unresolved')))return result('ordinary_work','normal_action_available');
  return result('no_planning','no_specific_planning_problem');
 }
 // The same material planning problem is never made new by a price change,
 // round number, elapsed time or a different phrasing of an attempted plan.
 const planningKey=hash([context.SCHEMA,d.place.candidate_ref,d.planning_fingerprint]);
 if(planState.unchanged_precharge_deferral===true)return result('deferred','unchanged_precharge_deferral',{planning_key:planningKey,signals});
 const previous=arr(planState.attempted_planning_keys);
 if(previous.some(x=>!isHash(x)))throw Error('Invalid prior planning key');
 if(previous.includes(planningKey)&&!(d.window>0&&planState.allowed_context_window===d.window))return result('no_new_plan','unchanged_planning_input',{planning_key:planningKey,signals});
 if(ms<=clock.MIN_SAFE_PAID_REQUEST_WINDOW_MS||deadlineMs!==null&&nowMs+clock.MIN_SAFE_PAID_REQUEST_WINDOW_MS>=deadlineMs)
  return result('deferred','insufficient_authorized_paid_window',{planning_key:planningKey,signals});
 // K4 supplies the actual conservative reservation; not a projected ROI
 // threshold or a new quota. Unknown estimate means prepare, not execute.
 if(plannerReservationUsd===null)return result('prepare_plan_request','calculate_exact_reservation',{planning_key:planningKey,signals,distinct_no_gain_angles:distinctNoGain.size});
 if(!Number.isFinite(plannerReservationUsd)||plannerReservationUsd<=0)throw Error('Invalid planner reservation');
 if(plannerReservationUsd>left+1e-9)return result('deferred','planner_reservation_does_not_fit',{planning_key:planningKey,signals});
 return result('propose_planning','specific_unresolved_research_problem',{planning_key:planningKey,signals,distinct_no_gain_angles:distinctNoGain.size});
}
module.exports={classify};

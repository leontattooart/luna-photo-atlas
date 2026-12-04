'use strict';
// B8: final outcome is a diagnosis of a frozen cohort, not another search
// gate. Paid ledgers, evidence, and individual allowances remain authoritative.
const firewall=require('./route-luna-web-search-firewall.cjs');
const quality=require('./route-luna-quality-pass.cjs');
const next=require('./route-luna-next-safe-action.cjs');
const TERMINAL=new Set(['image_strategies_exhausted','coordinator_scope_exhausted_without_gain','image_rescue_not_justified_or_exhausted',
 'source_strategies_exhausted_after_no_new_relevant_evidence','source_strategies_exhausted_or_no_specific_gap']);
const BUDGET=new Set(['budget_unavailable','deferred_budget','image_search_deferred_budget']);
const errorText=x=>x?String(x).slice(0,250):null;
function describe(place,row,proof,state={},{
 approved=false,remainingUsd=0,timeExpired=false,canContinue=false,signature=null,isolatedError=null,
 globalQualityError=null,readError=null,coordinatedDecision=null}={}){
 const q=row?.quality_enrichment||{},phase=q.information_followup_state?.phase;
 const completionError=errorText(row?.completion_last_error||row?.error||row?.rescue_error);
 const premiumError=errorText(row?.quality_pass_error);
 const premiumStatus=q.status||null;
 const action=row?next.decide(place,row,proof,{completion:state,fixedFive:true,budgetUsd:remainingUsd,potential:coordinatedDecision?.research_potential||null}):'start_frozen_place';
 let outcome,reason=null;
 const budgetBlocked=remainingUsd<=.001||(BUDGET.has(state.status)&&!canContinue)||
   phase==='deferred_budget'||firewall.isPrechargeRefusal(row?.quality_pass_status)&&row.quality_pass_status!=='time_budget_exhausted';
 const timeBlocked=timeExpired||state.status==='deferred_time'||phase==='deferred_time'||row?.quality_pass_status==='time_budget_exhausted';
 const potential=coordinatedDecision?.research_potential;
 if(potential?.policy==='LUNA_RESEARCH_POTENTIAL_V1'&&potential.candidate_ref===place.candidate_ref){
   const execution=potential.execution_state;
   if(execution==='billing_reconciliation'){outcome='manual_reconciliation_required';reason='manual_reconciliation';}
   else if(readError||isolatedError){outcome='technical_retryable';reason='technical_retryable';}
   else if(approved&&!potential.pending_checkpoint){outcome='premium_complete';}
   else if(timeExpired||execution==='deferred_time'){outcome='time_deferred';reason=outcome;}
   else if(execution==='technical_retryable'){outcome=proof?.automatic_card_ready?'premium_retryable':'technical_retryable';reason=outcome;}
   else if(execution==='deferred_budget'){outcome='budget_deferred';reason=outcome;}
   else if(potential.exhaustion_established===true&&!potential.pending_checkpoint){outcome='terminal_incomplete';}
   else if(!row&&!potential.has_concrete_work){outcome='unstarted';reason=outcome;}
   else {outcome=proof?.automatic_card_ready?'premium_pending':'research_pending';reason=execution==='specific_unresolved_gap'?'specific_unresolved_gap':outcome;}
 }else if(coordinatedDecision?.coordinator_pending?.phase==='billing_reconciliation'){outcome='manual_reconciliation_required';reason='manual_reconciliation';}
 else if(coordinatedDecision?.coordinator_pending){outcome=timeBlocked?'time_deferred':budgetBlocked?'budget_deferred':proof?.automatic_card_ready?'premium_pending':'research_pending';reason=outcome;}
 else if(approved)outcome='premium_complete';
 else if(coordinatedDecision?.reason==='manual_reconciliation_required'){outcome='manual_reconciliation_required';reason='manual_reconciliation';}
 else if(coordinatedDecision?.reason==='time_deferred'){outcome='time_deferred';reason=outcome;}
 else if(coordinatedDecision?.reason==='technical_retryable'){outcome='technical_retryable';reason=outcome;}
 else if(coordinatedDecision?.reason==='budget_deferred'){outcome='budget_deferred';reason=outcome;}
 else if(coordinatedDecision?.reason==='no_new_permitted_action'){outcome='terminal_incomplete';}
 else if(coordinatedDecision?.reason==='distinct_work_checkpoint_preserved'){outcome=proof?.automatic_card_ready?'premium_pending':'research_pending';reason=outcome;}
 else if(readError||isolatedError||row?.status==='technical_retryable_nonfinancial'||row?.status==='completion_error_recoverable'||row?.status==='technical_error'){
   outcome='technical_retryable';reason='technical_retryable';
 }else if(action==='billing_manual_only'||state.status==='blocked_charge_unknown'){
   outcome='manual_reconciliation_required';reason='manual_reconciliation';
 }else if(!row){
   outcome=timeBlocked?'time_deferred':budgetBlocked?'budget_deferred':'unstarted';
   reason=outcome;
 }else if(proof?.automatic_card_ready===true){
   // A terminal image/source checkpoint does not veto pending Premium work.
   const unresolved=action==='premium_revision_limit_review'||action==='premium_information_gap_requires_editor';
   if(unresolved&&!premiumError&&!globalQualityError){outcome='terminal_incomplete';}
   else if(timeBlocked){outcome='time_deferred';reason=outcome;}
   else if(budgetBlocked){outcome='budget_deferred';reason=outcome;}
   else if(premiumError||globalQualityError){outcome='premium_retryable';reason=outcome;}
   else if(unresolved){outcome='terminal_incomplete';}
   else {outcome='premium_pending';reason=outcome;}
 }else if(TERMINAL.has(state.status)&&!canContinue){
   outcome='terminal_incomplete';
 }else if(timeBlocked){outcome='time_deferred';reason=outcome;}
 else if(budgetBlocked){outcome='budget_deferred';reason=outcome;}
 else if(completionError||['image_led_deferred_for_safe_retry','image_search_charge_or_provider_unresolved'].includes(state.status)){
   outcome='technical_retryable';reason=outcome;
 }else if(canContinue){outcome='research_pending';reason=outcome;}
 else outcome='terminal_incomplete';
 return {place_ref:place.candidate_ref,name:place.name,outcome,
   completion_status:state.status||null,premium_status:premiumStatus,
   proof_diagnosis:require('./route-luna-proof-diagnosis.cjs').describe(proof),
   completion_error:completionError,premium_error:premiumError,
   error:errorText(readError||isolatedError||completionError||premiumError||globalQualityError),
   next_safe_action:outcome==='terminal_incomplete'?'preserve_incomplete_for_review':reason==='specific_unresolved_gap'?'preserve_unresolved_for_review':action,
   remaining_place_usd:remainingUsd,evidence_signature:signature,
   ...(proof?.pictures?.gallery_progress?{gallery_progress:proof.pictures.gallery_progress,optional_gallery_work_pending:coordinatedDecision?.optional_gallery_work===true}:{}),
   ...(coordinatedDecision?{continuation_diagnosis:coordinatedDecision}:{}),
   ...(potential?{research_potential:potential,editorial_premium_approved:approved===true,
     financial_or_research_checkpoint_pending:potential.pending_checkpoint===true||potential.execution_state==='billing_reconciliation'}:{}),
   ...(coordinatedDecision?.resource_status?{resource_status:coordinatedDecision.resource_status}:{}),
   ...(coordinatedDecision?.replacement_recommendation?{replacement_recommendation:coordinatedDecision.replacement_recommendation}:{}),
   resume_reason:reason,publication_allowed:false};
}
function summarize(rows,goal,{premiumApprovedCount=null}={}){
 const counts={};
 for(const row of rows)counts[row.outcome]=(counts[row.outcome]||0)+1;
 const premium=counts.premium_complete||0;
 const profiled=Number.isSafeInteger(premiumApprovedCount)&&premiumApprovedCount>=premium&&premiumApprovedCount<=rows.length;
 const audited=profiled?premiumApprovedCount:premium;
 const reason=!rows.length?'no_eligible_places':
   premium===rows.length?(premium===goal?'premium_goal_achieved':'eligible_partial_goal_achieved'):
   counts.manual_reconciliation_required?'financial_or_provider_reconciliation_required':
   counts.time_deferred?'five_place_time_budget_exhausted_research_saved':
   counts.technical_retryable||counts.premium_retryable?'cohort_technical_resume_required':
   counts.premium_pending||counts.research_pending||counts.unstarted?'cohort_research_pending':
   counts.budget_deferred?'cohort_budget_deferred_research_saved':
   'cohort_terminal_incomplete_research_saved';
 return {stop_reason:reason,eligible_goal:rows.length,requested_goal:goal,
   outcome_counts:counts,all_eligible_premium:rows.length>0&&premium===rows.length,
   requested_goal_met:audited>=goal,
   ...(profiled?{premium_approved_count:audited,premium_financially_complete_count:premium,
     all_eligible_editorially_approved:rows.length>0&&audited===rows.length,
     pending_financial_or_research_checkpoints_count:rows.filter(x=>x.financial_or_research_checkpoint_pending).length,
     campaign_fully_settled:!rows.some(x=>x.financial_or_research_checkpoint_pending||x.outcome==='manual_reconciliation_required')}:{ }),
   resume_actions:rows.filter(x=>x.resume_reason&&x.resume_reason!=='manual_reconciliation'&&x.resume_reason!=='budget_deferred')
     .map(x=>({place_ref:x.place_ref,reason:x.resume_reason,evidence_signature:x.evidence_signature,
       next_safe_action:x.next_safe_action,error:x.error,paid_action_not_authorized:true}))};
}
module.exports={describe,summarize,TERMINAL};

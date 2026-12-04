'use strict';
// L30.4: when a package ends WITHOUT reaching its premium goal, name the
// concrete reason in the result (deterministic, local files only, no AI, no
// network). New (open-evidence) campaigns only. Never changes any decision.
const fs=require('node:fs'),path=require('node:path');
const {read}=require('../route-area-review.cjs');
const VERSION='LUNA_L30_STOP_DIAGNOSIS_V1';
const optional=(f,d=null)=>{try{return fs.existsSync(f)?read(f):d;}catch{return d;}};
function remaining(root){
 try{
  const registry=require('./route-luna-admitted-candidates.cjs'),env=require('./route-luna-replacement-envelope.cjs');
  const head=registry.load(root).head_sha256,p=env.projection(root,{expectedHead:head});
  return {remaining_usd:p.remaining_usd,remaining_ms:p.remaining_ms};
 }catch{
  // Fallback from the immutable clock and the campaign audit (if written).
  const t=optional(path.join(root,'luna-fixed-cohort-time-budget.json')),a=optional(path.join(root,'luna-adaptive-campaign-audit.json'));
  const ms=Number.isFinite(a?.time?.remaining_ms)?a.time.remaining_ms:Number.isFinite(t?.original_deadline_ms)?Math.max(0,t.original_deadline_ms-Date.now()):null;
  const usd=Number.isFinite(a?.finance?.original_cap_usd)&&Number.isFinite(a?.finance?.held_usd)?Number((a.finance.original_cap_usd-a.finance.held_usd).toFixed(6)):null;
  return {remaining_usd:usd,remaining_ms:ms};
 }
}
function topReasons(entry){
 const counts={};
 for(const c of entry?.checks||[])for(const r of String(c.advice_reason||c.admit_reason||'').split('|').filter(Boolean))counts[r]=(counts[r]||0)+1;
 return Object.entries(counts).sort((a,b)=>b[1]-a[1]).slice(0,5).map(([reason,count])=>({reason,count}));
}
function diagnose(root,final){
 const clock=require('./route-luna-time-budget.cjs');
 const log=optional(path.join(root,'luna-adaptive-exchange-log.json'),{entries:[]}),last=(log.entries||[]).at(-1)||null;
 const exchanges=(log.entries||[]).filter(e=>e.status==='admitted').length;
 const refill=optional(path.join(root,'luna-ai-discovery-refill-checkpoint.json'));
 const refillPolicy=require('./route-luna-candidate-refill.cjs');
 const left=remaining(root),counts=final?.outcome_counts||{};
 const pending=(final?.cohort_outcomes||[]).filter(o=>['research_pending','premium_pending','unstarted','technical_retryable','premium_retryable'].includes(o.outcome))
  .map(o=>({name:o.name,outcome:o.outcome,next_safe_action:o.next_safe_action||null}));
 let primary;
 if(final?.requested_goal_met)primary='goal_met';
 else if(counts.manual_reconciliation_required)primary='financial_reconciliation_required';
 else if(Number.isFinite(left.remaining_ms)&&left.remaining_ms<=clock.MIN_SAFE_PAID_REQUEST_WINDOW_MS)primary='time_exhausted';
 else if(Number.isFinite(left.remaining_usd)&&left.remaining_usd<0.01)primary='budget_exhausted';
 else if(pending.length)primary='places_still_had_work_when_the_run_ended';
 else if(last?.status==='reserve_admission_bound_exhausted')primary='exchange_limit_reached';
 else if((refill?.attempts||[]).length>=refillPolicy.MAX_ATTEMPTS&&last?.status==='no_current_feasible_exchange')primary='refill_search_limit_reached_without_usable_new_place';
 else if(last?.status==='no_current_feasible_exchange')primary='no_exchange_possible';
 else if(last?.status)primary='exchange_state_'+last.status;
 else primary='no_remaining_action_recorded';
 return {schema:1,policy:VERSION,primary_reason:primary,goal_met:Boolean(final?.requested_goal_met),
  premium_count:final?.premium_approved_count??counts.premium_complete??0,requested_goal:final?.requested_goal??null,
  ...left,exchanges_committed:exchanges,last_exchange_status:last?.status||null,top_exchange_blockers:topReasons(last),
  refill_attempts:(refill?.attempts||[]).length,refill_attempt_limit:refillPolicy.MAX_ATTEMPTS,
  refill_new_places:(refill?.attempts||[]).reduce((n,a)=>n+(Number(a.new_cited_places)||0),0),
  places_with_work_left:pending,changes_no_decision:true,publication_allowed:false};
}
module.exports={VERSION,diagnose};

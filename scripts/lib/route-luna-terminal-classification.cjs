'use strict';
// L21.5b: state assessment. A place must not stay "research pending" when no
// meaningful research action exists any more. Luna distinguishes:
//   exhausted                 – the current scope is proven exhausted (terminal)
//   remaining_possibilities   – concrete work, a checkpoint or a distinct strategy exists
//   technical_problem         – a technical blocker (retryable, never "exhausted")
//   budget_or_time_pause      – money or time, never "exhausted"
//   billing_reconciliation    – a charge needs reconciliation
//   complete                  – editorially approved or still in premium quality work
//   undetermined              – named blockers, preserved for review
// Only visitor-profile coordinator campaigns (L20.2+). Diagnostics never pay,
// approve, publish or replace; finalize() only writes a terminal completion
// status that the UNCHANGED resource release then validates again. If that
// release refuses, the previous completion state is restored byte-identically.
const fs=require('node:fs'),path=require('node:path');
const {read,atomic}=require('../route-area-review.cjs');
const POLICY='LUNA_TERMINAL_CLASSIFICATION_V1';
const STATUS='coordinator_scope_exhausted_without_gain';
const TERMINAL_VERDICTS=new Set(['no_specific_planning_problem','current_plan_completed_without_further_work']);
const arr=x=>Array.isArray(x)?x:[];
const optional=(f,d)=>fs.existsSync(f)?read(f):d;
const dirFor=(root,index)=>path.join(root,'places',String(index+1).padStart(3,'0'));
function enabled(root){
 const manifest=require('./route-luna-budget-policy.cjs').readCampaignBudget(root);
 return require('./route-luna-site-policy.cjs').visitorProfileEnabled(manifest)&&manifest.coordinator_policy!==undefined;
}
// Free completion-side work that the release would also refuse on.
function completionBlockers(root,dir,p,row,checked,st){
 const completion=require('./route-luna-complete-place.cjs'),ai=require('./route-area-ai.cjs'),wall=require('./route-luna-web-search-firewall.cjs');
 const b=[];
 if(row.completion_last_error||row.error||row.rescue_error||row.initial_research_retry_required||st.image_crawler_failure||
    fs.existsSync(path.join(dir,'luna-isolated-place-error.json')))b.push('technical_problem');
 // L25.2: an unresolved temporary image-provider failure with retries left is
 // technical, never proof that no image exists.
 if(row.image_policy!==undefined&&!b.includes('technical_problem')&&require('./route-luna-image-screen-retry.cjs').transientPending(root,dir,p))b.push('technical_problem');
 if(row.initial_audit_window||row.completion_adaptive_window||row.completion_official_window||row.local_visual_pending||
    row.photo_search_pending||Number.isSafeInteger(st.image_pending_round)||wall.pendingSearch(dir))b.push('checkpoint_pending');
 const media=optional(path.join(dir,'media-batch-01.json'),null)?.reports?.[0]||{};
 if(completion.pendingVisuals(media,row).length||Object.values(completion.openImageWork(dir,p,row)).some(x=>Array.isArray(x)&&x.length))
  b.push('free_image_work_open');
 const sources=completion.sourceReport(dir,p),all=ai.collectEvidence(sources,{all:true});
 const seen=new Set(ai.reviewedLunaIds(all,row,optional(path.join(dir,'source-batch-01.json'),null)?.reports?.[0]||null));
 // L24.9: with only visual blockers left, unread text is not completion work.
 const visualOnly=row.resilience_policy!==undefined&&require('./route-luna-proof-diagnosis.cjs').onlyVisualBlockers(checked);
 if(!visualOnly&&all.some(e=>!seen.has(e.evidence_id)))b.push('unreviewed_evidence');
 if(optional(path.join(dir,'luna-extra-sources.json'),{}).pending_original_fetch)b.push('pending_original_fetch');
 const need=completion.missingSourceNeed(p,sources.sources,row,{checked});
 if(!visualOnly&&need.length&&wall.nextStrategy(wall.load(dir),need))b.push('distinct_source_strategy_available');
 if(!st.last_work_input_signature||completion.workInputSignature(dir,p,row)!==st.last_work_input_signature)b.push('evidence_changed_since_last_work');
 return b;
}
function potentialBlockers(potential){
 const b=[];
 if(!potential||potential.policy!=='LUNA_RESEARCH_POTENTIAL_V1')return ['research_potential_unavailable'];
 if(potential.editorial_approved)b.push('approved');
 else if(potential.machine_ready)b.push('premium_quality_open');
 if(potential.channels?.billing?.blocked||potential.execution_state==='billing_reconciliation')b.push('billing_reconciliation');
 if(potential.pending_checkpoint)b.push('checkpoint_pending');
 if(potential.has_concrete_work||arr(potential.actions).length)b.push('work_available');
 if(potential.technical_blocker_present||potential.channels?.images?.technical_pause||potential.channels?.information?.technical_pause)b.push('technical_problem');
 if(potential.resource_deferral_present||potential.channels?.images?.budget_pause||potential.channels?.information?.budget_pause||potential.channels?.quality?.budget_pause)b.push('budget_pause');
 if(potential.deadline_expired)b.push('time_expired');
 if(potential.channels?.images?.distinct_angle||potential.channels?.information?.distinct_strategy)b.push('distinct_strategy_available');
 return b;
}
function category(blockers,{exhausted=false}={}){
 const has=k=>blockers.includes(k);
 if(exhausted)return 'exhausted';
 if(has('approved'))return 'complete';
 if(has('billing_reconciliation'))return 'billing_reconciliation';
 if(has('technical_problem'))return 'technical_problem';
 if(has('budget_pause')||has('time_expired')||has('time_unavailable'))return 'budget_or_time_pause';
 if(['premium_quality_open','work_available','checkpoint_pending','distinct_strategy_available','free_image_work_open','unreviewed_evidence','pending_original_fetch','evidence_changed_since_last_work'].some(has))
  return 'remaining_possibilities';
 return blockers.length?'undetermined':'exhausted';
}
// Read-only assessment for reports. With `write`, also returns the exact
// prior completion state so finalize() can restore it.
function assess(root,p,index,row,checked,{potential=null,terminalEvidence=null}={}){
 const dir=dirFor(root,index),st=optional(path.join(dir,'luna-completion-state.json'),{});
 if(!row||row.not_started)return {policy:POLICY,category:'remaining_possibilities',blockers:['not_started'],publication_allowed:false};
 const ex=require('./route-luna-coordinator-execution.cjs'),bound=require('./route-luna-coordinator-finance.cjs').scope(root,index,p);
 const host=ex.currentHost(bound,row,checked);
 potential=potential||host.inspection.research_potential;
 if(potential?.exhaustion_established===true)return {policy:POLICY,category:'exhausted',blockers:[],basis:potential.exhaustion_basis,completion_status:st.status||null,publication_allowed:false};
 const blockers=[...new Set([...potentialBlockers(potential),...(potential?.editorial_approved||potential?.machine_ready?[]:completionBlockers(root,dir,p,row,checked,st))])];
 const clock=require('./route-luna-time-budget.cjs');
 if(!(host.resources?.remaining_ms>clock.MIN_SAFE_PAID_REQUEST_WINDOW_MS))blockers.push('time_unavailable');
 let verdict=null;
 if(!blockers.length){
  verdict=ex.terminalAssessment(bound,row,checked);
  if(!verdict.eligible||!TERMINAL_VERDICTS.has(verdict.reason))blockers.push('coordinator_verdict:'+(verdict.reason||'missing'));
 }
 const terminalStatus=require('./route-luna-cohort-outcome.cjs').TERMINAL.has(st.status);
 if(!blockers.length&&!terminalStatus&&st.status!=='active')blockers.push('completion_status:'+(st.status||'missing'));
 const fc=require('./route-luna-replacement-recommendation.cjs').firstChance(p,row,optional(path.join(dir,'source-batch-01.json'),null),optional(path.join(dir,'media-batch-01.json'),null));
 if(!blockers.length&&!fc)blockers.push('first_chance_not_completed');
 return {policy:POLICY,category:category(blockers),blockers,completion_status:st.status||null,
  terminal_ready:blockers.length===0,released_terminal:terminalEvidence?.reason==='terminal_incomplete',
  verdict:verdict?{eligible:verdict.eligible,reason:verdict.reason,material_fingerprint:verdict.material_fingerprint}:null,
  evidence_signature:potential?.evidence_signature||null,publication_allowed:false};
}
// Write the terminal completion status ONLY when every blocker is absent,
// then let the unchanged resource release validate it. Restore on refusal.
function finalize(root,p,index,row,checked,{release=require('./route-luna-resource-pool.cjs').release}={}){
 if(!enabled(root)||!row||row.not_started)return {status:'not_applicable'};
 const dir=dirFor(root,index),file=path.join(dir,'luna-completion-state.json');
 if(fs.existsSync(path.join(dir,require('./route-luna-resource-pool.cjs').FILE)))return {status:'already_released'};
 if(!fs.existsSync(file))return {status:'not_applicable',reason:'no_completion_state'};
 const raw=fs.readFileSync(file),st=JSON.parse(raw);
 if(st.status!=='active')return {status:'not_applicable',reason:'completion_status_'+(st.status||'missing')};
 const a=assess(root,p,index,row,checked);
 if(!a.terminal_ready)return {status:'not_terminal',assessment:a};
 atomic(file,{...st,status:STATUS,terminal_classification:{policy:POLICY,previous_status:st.status,
  verdict_reason:a.verdict.reason,material_fingerprint:a.verdict.material_fingerprint,
  evidence_signature:st.last_work_input_signature,classified_at:new Date().toISOString(),publication_allowed:false}});
 let released=false;
 try{released=release(root,p,index,row,checked)===true;}
 finally{if(!released){fs.writeFileSync(file+'.tmp-restore',raw);fs.renameSync(file+'.tmp-restore',file);}}
 return released?{status:'terminal_released',assessment:a}:{status:'release_refused_restored',assessment:a};
}
module.exports={POLICY,STATUS,TERMINAL_VERDICTS,assess,finalize,category,potentialBlockers,completionBlockers};

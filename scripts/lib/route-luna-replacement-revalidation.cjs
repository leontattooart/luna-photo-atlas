'use strict';
// L20.10d: revalidate a persisted advisory against fresh authoritative local
// evidence, original authorization and reserve. No scheduler or payment gate.
const fs=require('node:fs'),path=require('node:path'),{isDeepStrictEqual:eq}=require('node:util');
const {read}=require('../route-area-review.cjs'),registry=require('./route-luna-admitted-candidates.cjs'),reserve=require('./route-luna-lazy-reserve.cjs'),recommend=require('./route-luna-replacement-recommendation.cjs'),finance=require('./route-luna-coordinator-finance.cjs'),safe=require('./route-luna-safe-continuation.cjs'),resource=require('./route-luna-resource-pool.cjs'),clock=require('./route-luna-time-budget.cjs'),unique=require('./route-luna-unique-ready.cjs'),quality=require('./route-luna-quality-pass.cjs');
const VERSION='LUNA_REPLACEMENT_REVALIDATION_V1',hash=finance.hash;
const isHash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/u.test(x);
const unsafe=e=>/FINANCIAL_STATE_UNSAFE|immutable|frozen candidate mismatch|checkpoint order mismatch/iu.test(String(e?.message||e));
// Compare only stable identities/decisions: elapsed ms and shared allowance
// naturally change. Their actual current sufficiency is rechecked, not copied.
function adviceMatches(old,fresh){
 if(!old||!fresh||old.schema!==1||fresh.schema!==1||old.policy!==recommend.VERSION||fresh.policy!==recommend.VERSION||
    old.decision!=='consider_reserve_candidate'||fresh.decision!=='consider_reserve_candidate')return false;
 for(const k of ['evidence_signature','material_fingerprint','authorization_binding'])if(!isHash(old[k])||old[k]!==fresh[k])return false;
 for(const k of ['candidate_ref','original_index','original_goal','premium_count','coordinator_terminal_reason','reasons'])if(!eq(old[k],fresh[k]))return false;
 for(const k of ['first_chance_proved','terminal_resource_certificate_current','requires_fresh_admission_validation','requires_suitable_unique_reserve','preserves_original_dossier'])
  if(old[k]!==true||fresh[k]!==true)return false;
 for(const k of ['authorizes_replacement','authorizes_resource_release','authorizes_paid_request','publication_allowed'])
  if(old[k]!==false||fresh[k]!==false)return false;
 return true;
}
function result(reason,fields={}){
 return {schema:1,policy:VERSION,decision:'preserve_existing_candidate',reason,...fields,
   authorizes_replacement:false,authorizes_resource_release:false,authorizes_paid_request:false,publication_allowed:false};
}
// Count the same unique evidence-ready, editorial-approved cards as the
// existing profiled queue, but with freshly rebuilt proofs instead of stale
// progress JSON or a count supplied by a model/consumer.
function goalState(root,view){
 const queue=require('../route-luna-five-queue.cjs'),pending=require('./route-luna-coordinator-e1.cjs');
 const candidates=view.current.map(x=>x.candidate),rows=[],proofs=[],observations=[];
 for(const e of view.current){
  const d=recommend.currentDossier(root,e.candidate,e.index-1),row=d.row,proof=d.proof;
  if(!row||row.not_started)return {known:false,reason:'original_cohort_first_chance_pending'};
  if(row.unreadable_original_checkpoint_preserved||row.initial_research_retry_required||row.error||row.completion_last_error||
     fs.existsSync(path.join(d.dir,'luna-isolated-place-error.json'))||
     ['technical_error','technical_retryable_nonfinancial','completion_error_recoverable'].includes(row.status))return {known:false,reason:'cohort_technical_or_unreadable'};
  if(pending.fromCampaign(root,d.dir,e.candidate)||row.local_visual_pending||row.photo_search_pending||Number.isSafeInteger(d.state.image_pending_round)||
     row.initial_audit_window||row.completion_adaptive_window||row.completion_official_window||row.quality_enrichment?.repair_pending)
   return {known:false,reason:'cohort_pending_research_checkpoint'};
  // Unresolved ordinary work on a different candidate is not an exhaustion
  // verdict. 10e must protect its remaining-work reservation independently.
  rows.push(row);proofs.push(proof);
  observations.push([e.index,e.candidate.candidate_ref,hash(row),proof?.proof_digest||null]);
 }
 if(proofs.some(p=>!p))return {known:false,reason:'cohort_current_proof_unavailable'};
 const ids=unique.uniqueReady({candidates},rows,proofs,(row,checked)=>Boolean(checked&&queue.publicationReady(row,checked))).indices;
 const premium=ids.filter(i=>quality.editorialApproved(rows[i],proofs[i])).map(i=>candidates[i].candidate_ref);
 return {known:true,count:premium.length,refs:premium,digest:hash([view.binding,view.head_sha256,observations,premium])};
}
function reviewVacancy(root,view,token){
 const mode=require('./route-luna-coordinator-mode.cjs'),budget=require('./route-luna-budget-policy.cjs');
 if(!mode.scaleResilience(budget.readCampaignBudget(root)))return result('vacant_slot_not_authorized');
 const slot=Array.from({length:view.original_goal-view.original_count},(_,i)=>i+view.original_count+1)
  .find(n=>view.current.every(e=>e.slot!==n));
 if(!slot)return result('no_current_vacant_slot');
 const goal=goalState(root,view);
 if(!goal.known)return result(goal.reason);
 const inventory=reserve.load(root),lead=reserve.selectLead(inventory);
 if(!lead)return result('no_current_suitable_reserve');
 if(inventory.registry_head_sha256!==view.head_sha256||finance.owner(root)!==token)return result('changed_during_revalidation');
 const evidence={registry_binding:view.binding,registry_head_sha256:view.head_sha256,owner_sha256:hash(token),slot,
   previous_index:null,previous_ref:null,goal_sha256:goal.digest,original_goal:view.original_goal,premium_count:goal.count,
   reserve_inventory_sha256:inventory.inventory_sha256,reserve_ref:lead.candidate.candidate_ref,
   reserve_candidate_sha256:lead.candidate_sha256,reserve_preflight_sha256:lead.preflight_sha256};
 return result('vacant_slot_has_validated_reserve',{decision:'consider_validated_reserve',evidence,evidence_sha256:hash(evidence),
   reserve_candidate:lead.candidate,requires_remaining_work_financial_and_time_validation:true,
   requires_atomic_admission_and_fresh_revalidation:true});
}
function review(root,{advice,expectedHead,vacancy=false}={}){
 root=path.resolve(root);
 const token=finance.owner(root);
 // Invalid or absent immutable bindings never become an invitation to fill
 // slots. A fully rehashed fabricated advice still needs a real fresh verdict.
 if(!isHash(expectedHead))return result('missing_expected_registry_head');
 const view=registry.load(root,{expectedHead});
 safe.ensureFinanciallySettled(root);
 if(vacancy)return view.remaining_admissions>0?reviewVacancy(root,view,token):result('admission_bound_exhausted');
 const e=view.current.find(x=>x.index===advice?.original_index&&x.candidate.candidate_ref===advice?.candidate_ref);
 const fields={registry_head_sha256:view.head_sha256,candidate_ref:e?.candidate.candidate_ref||null};
 if(!e)return result('foreign_or_parked_candidate',fields);
 // L20.10e/g will extend the original resource and worker scopes. Never
 // pretend the existing fixed seed can price or count newly admitted rows.
 if(view.admissions!==0&&!fs.existsSync(path.join(root,require('./route-luna-replacement-transaction.cjs').FILE)))return result('admitted_resource_scope_not_integrated',fields);
 if(view.remaining_admissions<=0)return result('admission_bound_exhausted',fields);
 if(advice?.decision!=='consider_reserve_candidate'||advice?.policy!==recommend.VERSION)return result('no_current_positive_advice',fields);
 try{
  const pool=resource.snapshot(root),card=pool.cards.find(c=>c.index===e.index&&c.candidate_ref===e.candidate.candidate_ref);
  if(card?.released!=='terminal_incomplete')return result('current_terminal_certificate_not_validated',fields);
  const goal=goalState(root,view);
  if(!goal.known)return result(goal.reason,fields);
  if(goal.count>=view.original_goal)return result('premium_goal_already_met',{...fields,premium_count:goal.count});
  const fresh=recommend.freshFromCampaign(root,e.candidate,e.index-1,{goal:view.original_goal,premiumCount:goal.count});
  if(!adviceMatches(advice,fresh))return result(fresh?.decision==='consider_reserve_candidate'?'stale_or_mismatched_advice':'current_research_not_exhausted',{...fields,fresh_recommendation:fresh,premium_count:goal.count});
  const inventory=reserve.load(root);
  if(inventory.registry_head_sha256!==view.head_sha256)return result('reserve_registry_changed',fields);
  const lead=reserve.selectLead(inventory);
  if(!lead)return result(inventory.available.length?'no_checked_reserve_with_known_completion_path':'no_current_suitable_reserve',{...fields,premium_count:goal.count,checked_reserve_leads:inventory.available.length});
  const cert=read(path.join(root,'places',String(e.index).padStart(3,'0'),resource.FILE));
  const bound=finance.scope(root,e.index-1,e.candidate);
  if(bound.binding!==fresh.authorization_binding||finance.owner(root)!==token)return result('owner_or_authorization_changed',fields);
  safe.ensureFinanciallySettled(root);
  // One more check after evidence/cache maintenance: no different owner,
  // registry head, lead preflight, current goal or certificate may be used.
  const finalView=registry.load(root,{expectedHead}),finalGoal=goalState(root,finalView),
    finalReserve=reserve.load(root),finalFresh=recommend.freshFromCampaign(root,e.candidate,e.index-1,{goal:view.original_goal,premiumCount:finalGoal.count});
  const currentLead=reserve.selectLead(finalReserve),finalCert=read(path.join(bound.dir,resource.FILE));
  if(!finalGoal.known||finalGoal.digest!==goal.digest||!adviceMatches(fresh,finalFresh)||!eq(cert,finalCert)||
     finalReserve.inventory_sha256!==inventory.inventory_sha256||finalReserve.registry_head_sha256!==expectedHead||
     !eq(currentLead,lead)||finance.owner(root)!==token)return result('changed_during_revalidation',fields);
  if(finance.resources(bound).remaining_ms<=clock.MIN_SAFE_PAID_REQUEST_WINDOW_MS)return result('original_paid_window_unavailable',fields);
  const evidence={registry_binding:view.binding,registry_head_sha256:view.head_sha256,owner_sha256:hash(token),
    slot:e.slot,previous_index:e.index,previous_ref:e.candidate.candidate_ref,authorization_binding:bound.binding,
    terminal_certificate_sha256:hash(cert),evidence_signature:finalFresh.evidence_signature,material_fingerprint:finalFresh.material_fingerprint,
    goal_sha256:goal.digest,original_goal:view.original_goal,premium_count:goal.count,reserve_inventory_sha256:inventory.inventory_sha256,
    reserve_ref:lead.candidate.candidate_ref,reserve_candidate_sha256:lead.candidate_sha256,reserve_preflight_sha256:lead.preflight_sha256};
  return result('current_evidence_supports_consideration',{...fields,decision:'consider_validated_reserve',evidence,evidence_sha256:hash(evidence),
    reserve_candidate:lead.candidate,fresh_recommendation:finalFresh,requires_remaining_work_financial_and_time_validation:true,
    requires_atomic_admission_and_fresh_revalidation:true});
 }catch(error){
  if(unsafe(error))throw error;
  safe.ensureFinanciallySettled(root);
  return result('technical_revalidation_unavailable',fields);
 }
}
module.exports={VERSION,adviceMatches,goalState,review};

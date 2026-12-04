'use strict';
// Read-only diagnosis: no paid call, new state machine, status mutation or
// promotion of a draft to independently audited or human-licensed content.
const fs=require('node:fs'),path=require('node:path');
const geo=require('./route-luna-geographic-reconciliation.cjs');
const adaptiveImages=require('./route-luna-adaptive-images.cjs');
const quality=require('./route-luna-quality-pass.cjs');
const {read}=require('../route-area-review.cjs');
const MIN_PREMIUM_REPAIR_USD=0.008;
function decide(place,row,proof,{budgetUsd=null,chargeUncertain=false,completion=null,fixedFive=false,potential=null}={}){
  if(chargeUncertain)return 'billing_manual_only';
  if(potential?.policy==='LUNA_RESEARCH_POTENTIAL_V1'&&potential.candidate_ref&&potential.candidate_ref===place?.candidate_ref){
    const execution=potential.execution_state;
    if(execution==='billing_reconciliation')return 'billing_manual_only';
    const selected=require('./route-luna-continuation-plan.cjs').chooseAction(potential);
    if(selected)return selected.kind;
    if(execution==='deferred_budget'||execution==='deferred_time'||execution==='technical_retryable')return 'preserve_'+execution;
    if(potential.exhaustion_established)return 'preserve_incomplete_for_review';
    if(execution==='specific_unresolved_gap')return 'preserve_unresolved_for_review';
  }
  if(!row)return 'request_replacement';
  const q=row.quality_enrichment||{},revisions=Math.max(0,Number(q.revisions)||0);
  const originalGeo=row.geographic_reconciliation?.original_region?
    {...place,region:row.geographic_reconciliation.original_region}:place;
  const geoOutstanding=geo.geoConflict(row)&&
    !geo.validReview(row.geographic_reconciliation,originalGeo);
  if(geoOutstanding)return 'resolve_geo_identity';
  if(row.image_research_v2===true&&geo.locationProofGap(row))return 'resolve_missing_geographic_evidence';
  // A stale status label or model-created proof is not sufficient to
  // diagnose a card as ready for human publication review. Match the same
  // actual evidence minimum and proof digest enforced at export time.
  const realPhotoEvidence=proof?.automatic_card_ready===true&&
    Boolean(proof?.pictures?.cover_photo)&&
    Array.isArray(proof?.pictures?.candidates_with_proof)&&
    proof.pictures.candidates_with_proof.length>=
      adaptiveImages.requiredForProof(row,proof);
  const sameProof=!row.auto_release_gate?.proof_digest||
    row.auto_release_gate.proof_digest===proof?.proof_digest;
  // Historic paid Thailand archives have a known machine-ready proof but
  // some READ-ONLY recovery summaries contain counts, not full image lists.
  // They may still advise repairing a REJECTED old editorial audit. They
  // must NOT receive a human-publication-ready diagnosis without current
  // full evidence. The actual queue/export safety gates remain strict.
  if(row.status==='ready_for_import'&&
     proof?.automatic_card_ready===true&&!realPhotoEvidence&&
     q.audit&&q.approved!==true){
    if(q.audit.decision==='needs_more_information')
      return 'premium_information_gap_requires_editor';
    return quality.canRepairCopy(row,proof)?'repair_premium_copy':'premium_revision_limit_review';
  }
  if(row.status==='ready_for_import'&&realPhotoEvidence&&sameProof){
    if(q.approved===true&&quality.editorialApproved(row,proof))
      return 'human_rights_and_publication_review';
    if(q.audit?.decision==='needs_more_information'){
      const phase=q.information_followup_state?.phase;
      if(quality.canResumeInformationBudget(phase))return 'research_premium_information_gap';
      if(phase==='blocked_charge_unknown')return 'billing_manual_only';
      return phase==='done'||String(phase||'').startsWith('unresolved_')?
        'premium_information_gap_requires_editor':
        'research_premium_information_gap';
    }
    if(q.audit&&quality.canRepairCopy(row,proof))return 'repair_premium_copy';
    if(q.sections&&!q.audit)return 'audit_existing_copy';
    if(!q.sections&&quality.canRepairCopy(row,proof))return 'write_premium_copy';
    return 'premium_revision_limit_review';
  }
  const pictures=proof?.pictures?.visually_plausible_with_license_record||0;
  if(pictures<adaptiveImages.requiredForProof(row,proof)||
     !proof?.pictures?.cover_photo)return 'review_images';
  if(completion?.status==='image_led_editorial_rework_not_source_search')
    return 'repair_image_led_copy';
  if(row.continuation_v2===true){
    if(proof?.image_led_eligibility?.allowed&&!proof.automatic_card_ready)
      return 'repair_image_led_copy';
    if(proof?.blockers?.includes('no_single_grounded_source_claim_use_image_led_route'))
      return 'free_original_source';
    if(proof?.blockers?.includes('luna_fact_audit_missing_or_place_genuinely_unsuitable'))
      return 'review_existing_fact_audit';
    if(proof?.blockers?.includes('german_copy_incomplete'))return 'repair_existing_copy';
  }else if(proof?.visitor_information?.current_authoritative_fact_count===0||
     row.status==='needs_original_visit_facts')
    return 'free_original_source';
  return fixedFive?'fixed_five_research_checkpoint_preserved':'request_replacement';
}
function isBudgetedCopyAction(action,budgetUsd,chargeUncertain){
  return !chargeUncertain&&['repair_premium_copy','audit_existing_copy',
    'write_premium_copy'].includes(action)&&
    Number.isFinite(Number(budgetUsd))&&Number(budgetUsd)>=MIN_PREMIUM_REPAIR_USD;
}
function packageActions(folder,{budgetUsd=null,chargeUncertain=false}={}){
  const seedPath=path.join(folder,'luna-dynamic-candidate-queue.json');
  if(!fs.existsSync(seedPath))return [];
  let candidates,fixedFive=false;
  try{
    candidates=read(seedPath).candidates||[];
    const poolFile=path.join(folder,'luna-ai-candidate-pool.json');
    fixedFive=fs.existsSync(poolFile)&&
      read(poolFile).fixed_five_deep_research===true;
  }catch{return [];}
  return candidates.map((place,i)=>{
    const dir=path.join(folder,'places',String(i+1).padStart(3,'0'));
    let row=null,state=null;
    try{row=read(path.join(dir,'place-result.json'));}catch{}
    try{state=read(path.join(dir,'luna-completion-state.json'));}catch{}
    const action=decide(place,row,row?.auto_release_gate,
      {budgetUsd,chargeUncertain,completion:state,fixedFive});
    return {candidate_ref:place.candidate_ref,
      research_package_region:place.region||null,
      next_safe_action:action,
      paid_action_not_authorized:true,
      can_budget_existing_copy_repair:isBudgetedCopyAction(
        action,budgetUsd,chargeUncertain),
      requires_independent_quality_audit:true,
      publication_allowed:false};
  });
}
function canUseBudgetRepair({previous=null,actions=[],remainingUsd=0,
    goal=5,ready=0,chargeUncertain=false}={}){
  if(chargeUncertain||previous?.status!=='budget_exhausted_partial'||
     Number(previous?.no_progress_attempts||0)>0||
     previous?.intermediate_progress_limit_reached===true)return false;
  // Keep the existing last unfinished card reserve; do not divert its budget
  // into a stylistic rewrite simply because a prior package was partial.
  const reserve=Math.max(0,Number(goal)-Number(ready))*0.018;
  return Number(remainingUsd)>=reserve+MIN_PREMIUM_REPAIR_USD&&
    actions.some(a=>isBudgetedCopyAction(a.next_safe_action,
      Number(remainingUsd)-reserve,chargeUncertain));
}
module.exports={MIN_PREMIUM_REPAIR_USD,decide,isBudgetedCopyAction,packageActions,
  canUseBudgetRepair};

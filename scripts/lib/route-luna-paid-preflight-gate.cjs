'use strict';
// Precondition for a BRAND NEW paid Luna campaign. An old image-only free
// ranking must not authorize a new half-hour / 50-cent paid full run.
// This never performs network or AI requests; read-only artifact checks.
const fs=require('node:fs'),path=require('node:path');
const {read}=require('../route-area-review.cjs');
const policy=require('./route-luna-site-policy.cjs');
const continuity=require('./route-luna-safe-continuation.cjs');
const imageScreen=require('./route-luna-free-image-screen.cjs');
const originalSources=require('./route-luna-free-original-source-screen.cjs');
function verify(workdir,pool,{goal=pool.goal||5}={}){
  if(pool.discovery_mode==='luna_led'){
    const file=path.join(workdir,'luna-ai-discovery-summary.json');
    const checkpoint=path.join(workdir,'luna-ai-discovery-checkpoint.json');
    const imageFile=path.join(workdir,'luna-free-image-screen.json');
    const sourceFile=path.join(workdir,'luna-free-original-sources.json');
    if(![file,checkpoint,imageFile,sourceFile].every(x=>fs.existsSync(x)))
      throw Error('PAID_PREFLIGHT_BLOCK: missing Luna source/photo checkpoint');
    const evidence=read(file),checkpointData=read(checkpoint),
      images=read(imageFile),sources=read(sourceFile),
      candidates=pool.candidates||[];
    const known=new Map((checkpointData.found||[]).map(p=>[p.candidate_ref,p]));
    continuity.ensureFinanciallySettled(path.join(workdir,'places','_discovery'));
    if(evidence.financial_reconciliation_required===true||
       (Array.isArray(checkpointData.attempts)&&checkpointData.attempts.some(x=>!continuity.discoveryAttemptSettled(workdir,x))))
      throw Error('PAID_PREFLIGHT_BLOCK: unresolved discovery billing');
    // The EUR 1 experiment freezes FIVE identity-checked venues even if
    // their free image/source scouting is incomplete. It does NOT waive
    // downstream factual, visual, copyright, or publication checks.
    if(pool.fixed_five_deep_research===true){
      // Up to TEN independent discovery leads may now compete for exactly
      // FIVE frozen cards. Compare the checkpoint with the SELECTED cohort,
      // not the count of all discovered prospects (round-two regression).
      const discovered=checkpointData.found||[];
      const frozenSelection=evidence.selection||[];
      const partial=pool.independent_place_budget===true;
      if(goal!==5||candidates.length<1||candidates.length>goal||
         (!partial&&candidates.length!==5)||pool.free_image_screen_required!==false||
         evidence.fixed_five_deep_research!==true||
         evidence.replacement_discovery_allowed!==false||
         !['route-luna-led-discovery-v3','route-luna-led-discovery-v4']
           .includes(evidence.engine)||
         (!partial&&evidence.selection_ready!==true)||
         !Array.isArray(frozenSelection)||frozenSelection.length!==candidates.length||
         !Number.isSafeInteger(evidence.accepted_prospects)||
         evidence.accepted_prospects!==discovered.length||
         discovered.length<candidates.length||discovered.length>10||
         new Set(discovered.map(p=>p.candidate_ref)).size!==discovered.length||
         images.engine!==imageScreen.VERSION||
         sources.engine!==originalSources.VERSION||
         !Number.isInteger(evidence.discovery_calls)||evidence.discovery_calls<1||
         evidence.discovery_calls!==checkpointData.attempts?.length||
         checkpointData.attempts.some(x=>!continuity.discoveryAttemptSettled(workdir,x))||
         new Set(candidates.map(p=>p.candidate_ref)).size!==candidates.length||
         candidates.some((p,i)=>frozenSelection[i]?.ref!==p.candidate_ref||
           frozenSelection[i]?.name!==p.name||
           frozenSelection[i]?.source_url!==p.source_url))
        throw Error('PAID_PREFLIGHT_BLOCK: fixed-five selection/checkpoint mismatch');
      for(const p of candidates){
        const prior=known.get(p.candidate_ref),photo=images.entries?.[p.candidate_ref],
          source=sources.entries?.[p.candidate_ref];
        if(!prior||prior.name!==p.name||prior.source_url!==p.source_url||
           !photo||photo.candidate_ref!==p.candidate_ref||photo.source_url!==p.source_url||
           !source||source.candidate_ref!==p.candidate_ref||source.source_url!==p.source_url)
          throw Error('PAID_PREFLIGHT_BLOCK: fixed cohort missing honest free scout for '+p.name);
      }
      return {status:'fixed_five_locked_partial_preflights_retained',
        discovered_prospects:discovered.length,
        selected_card_cohort:candidates.length,
        category_diversity:new Set(candidates.map(p=>p.primary_category)).size,
        candidates:candidates.length,requested_goal:goal,no_replacements:true,
        images_and_sources_still_need_independent_proof:true,
        fee_eur_for_check:0,publication_allowed:false};
    }
    // Check every *selected* venue independently. The country's requested
    // count is a target, not an all-or-nothing precondition for card creation.
    const minFound=candidates.length;
    const partialNational=pool.national_proportional_cohort===true&&pool.continuation_v2===true;
    if(pool.free_image_screen_required!==true||
      !['route-luna-led-discovery-v3','route-luna-led-discovery-v4'].includes(evidence.engine)||
      evidence.accepted_prospects<minFound||
      !Number.isInteger(evidence.discovery_calls)||
      (evidence.discovery_calls<1&&evidence.archived_recovery_count<minFound)||
      images.engine!==imageScreen.VERSION||
      sources.engine!==originalSources.VERSION||
      !Number.isInteger(goal)||goal<1||goal>5||
      candidates.length<1||candidates.length>10)
      throw Error('PAID_PREFLIGHT_BLOCK: invalid new Luna campaign proof');
    for(const p of candidates){
      const prior=known.get(p.candidate_ref),photo=images.entries?.[p.candidate_ref],
        source=sources.entries?.[p.candidate_ref];
      if(!prior||prior.name!==p.name||prior.source_url!==p.source_url||
        !photo||photo.candidate_ref!==p.candidate_ref||photo.source_url!==p.source_url||
        !source||source.candidate_ref!==p.candidate_ref||source.source_url!==p.source_url||
        (partialNational?(photo.schema!==1||source.schema!==1||photo.publication_allowed!==false||source.publication_allowed!==false||photo.paid_eur!==0||source.paid_eur!==0||source.explicit_temporary_public_closure===true||source.status==='named_original_temporarily_closed'):
          (!imageScreen.good(photo)||!originalSources.verified(source))))
        throw Error('PAID_PREFLIGHT_BLOCK: missing real venue-specific source/photo for '+p.name);
    }
    // Category quotas are only search hints. Keep even a batch containing
    // five genuine temples; identity, images and source provenance remain mandatory.
    if(new Set(candidates.map(p=>p.candidate_ref)).size!==candidates.length)
      throw Error('PAID_PREFLIGHT_BLOCK: duplicate place references');
    return {status:partialNational?'national_cited_partial_preflight_retained':'luna_cited_source_and_free_image_preflight_passed',
      candidates:candidates.length,requested_goal:goal,
      partial_batch_allowed:candidates.length<goal,minimum_original_pages:partialNational?0:1,
      free_images_per_selected_min:partialNational?0:3,
      licenses_and_visual_identity_approved:false,
      fee_eur_for_check:0,publication_allowed:false};
  }
  if(pool.require_free_preflight_v2!==true)
    return {status:'legacy_seed_not_opted_in',paid_permission_not_derived:true};
  const file=path.join(workdir,'luna-free-candidate-scoring.json');
  if(!fs.existsSync(file))
    throw Error('PAID_PREFLIGHT_BLOCK: no free v2 source/image scoring checkpoint');
  const report=read(file);
  if(report.schema!==1||!report.entries||
     !['route-free-success-likelihood-v2','route-free-success-likelihood-v1'].includes(report.engine))
    throw Error('PAID_PREFLIGHT_BLOCK: invalid free scoring checkpoint');
  const ordered=pool.candidates||[];
  if(!Number.isInteger(goal)||goal<1||goal>500||ordered.length<goal)
    throw Error('PAID_PREFLIGHT_BLOCK: insufficient unique candidates for requested goal');
  const checked=ordered.slice(0,Math.min(ordered.length,10)).map(p=>{
    const entry=report.entries[p.candidate_ref];
    if(!entry||entry.free_source_scan_version!==2||
       !Number.isFinite(entry.source_pages_probed)||
       !Number.isFinite(entry.commons_license_candidates)||
       !Number.isFinite(entry.readable_named_source_pages)||
       !Number.isFinite(entry.plausible_visitor_fact_types))
      throw Error('PAID_PREFLIGHT_BLOCK: stale or unverified v1 preflight for '+p.candidate_ref);
    const named=entry.readable_named_source_pages>0;
    const taggedNature=policy.classify(p).type==='nature'&&
      /^osm:(?:node|way|relation)\/\d+$/.test(p.candidate_ref||'')&&
      Boolean(p.source_tags?.natural||p.source_tags?.tourism==='viewpoint');
    return {name:p.name,image_leads:entry.commons_license_candidates,
      identified_source:named,operational_leads:entry.plausible_visitor_fact_types,
      plausible:entry.commons_license_candidates>=3&&(named||taggedNature)};
  });
  const plausible=checked.filter(x=>x.plausible);
  if(plausible.length<Math.min(goal,5))
    throw Error('PAID_PREFLIGHT_BLOCK: fewer than five convincingly source/photo-scouted prospects. Enlarge free scouting or choose another region.');
  return {status:'v2_source_and_image_scoring_passed',
    source_checked:checked.length,plausible_first_batch:plausible.length,
    goal,fee_eur_for_check:0,
    paid_permission_derived_from_actual_no_cost_research:true};
}
module.exports={verify};

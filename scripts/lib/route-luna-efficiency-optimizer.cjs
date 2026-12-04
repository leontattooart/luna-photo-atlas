'use strict';
// Evidence-first optimisation for priorities 2–6. Pure planning plus an
// optional pair of independently checkpointed FREE preflight operations.
// Scores are relative ordering aids, NEVER publication/rights assertions.
const imageScreen=require('./route-luna-free-image-screen.cjs');
const sourcesScreen=require('./route-luna-free-original-source-screen.cjs');
const rescue=require('./route-luna-outcome-priority.cjs');
const budget=require('./route-luna-completion-budget.cjs');
const BALANCED_SELECTION_POLICY='LUNA_L24_BALANCED_CANDIDATE_SELECTION_V1',IMAGE_AWARE_SELECTION_POLICY='LUNA_L25_IMAGE_AWARE_SELECTION_V1';

function bounded(n,max=1){return Math.max(0,Math.min(max,Number.isFinite(Number(n))?Number(n):0));}
function rate(n,d){return (bounded(n,1e9)+1)/(Math.max(0,Number(d)||0)+2);}
function selectionComponents(place,photo,src,{imageAware=false}={}){
  const image=photo?.candidate_ref===place.candidate_ref&&photo.source_url===place.source_url?photo:null;
  const source=src?.candidate_ref===place.candidate_ref&&src.source_url===place.source_url?src:null;
  const rejected=new Set((image?.metadata_contradictions_dropped_before_paid_review||[]).map(x=>x.id));
  const leadList=imageScreen.checkedPhotos([...(image?.photos||[]),...(image?.alternatives||[])]
    .filter(x=>!rejected.has(x.id)));
  // L26.1: geotag/partial-name anchors are real leads for the visual review,
  // but weaker than name-matched files: two anchors weigh like one named file.
  const anchorLeads=leadList.filter(x=>x.identity_status===imageScreen.ANCHOR).length;
  const imageLeads=leadList.length-anchorLeads+Math.ceil(anchorLeads/2);
  const appeal=bounded((Number(place.appeal_score)-1)/4);
  const image_chance=imageLeads?[0,0.55,0.8,1][Math.min(3,imageLeads)]:
    !image||image.status==='temporarily_unavailable_or_incomplete'?0.25:0;
  const research_potential=sourcesScreen.verified(source)?
    0.65+0.2*bounded((Number(source.name_matched_pages)-1)/2)+0.15*bounded((source.visitor_fact_hints?.length||0)/2):
    !source||['temporary_source_provider_failure','unresolved_source_access_or_identity'].includes(source.status)?0.25:0;
  return {appeal,image_chance,research_potential,viable_image_leads:imageLeads,
    high_appeal_research_challenge:appeal===1&&(image_chance<0.5||research_potential<0.5),
    // L25.3: a completed free image screen without a single viable lead.
    // A temporary provider gap is NOT this case (it keeps its retry).
    ...(imageAware?{no_viable_image_lead:Boolean(image)&&imageLeads===0&&image.status!=='temporarily_unavailable_or_incomplete'}:{})};
}
function evidenceForecast(candidates,{images={},sources={},board={entries:{}},learning={},balancedSelection=false,imageAware=false}={}){
  if(!Array.isArray(candidates))throw Error('Forecast candidates must be an array');
  const entries=board.entries||{};
  const result=candidates.map(place=>{
    const photo=images[place.candidate_ref],src=sources[place.candidate_ref],
      row=entries[place.candidate_ref]||{};
    const imageEvidence=photo?.source_url===place.source_url&&imageScreen.good(photo),
      originalEvidence=src?.source_url===place.source_url&&sourcesScreen.verified(src);
    const photoLeads=Math.max(0,Number(photo?.name_matched_license_records||0)),
      originalPages=Math.max(0,Number(src?.name_matched_pages||0)),
      unverifiedPublisherLeads=src?.source_url===place.source_url?
        (src.unverified_original_image_leads?.length||0):0;
    const history=learning.by_category?.[place.primary_category]||null;
    const smoothedPreparation=history?rate(history.prepared,history.discovered):0.5;
    const smoothedConversion=history?rate(history.machine_ready,history.prepared):0.5;
    const eligibility=imageEvidence&&originalEvidence;
    const components=balancedSelection?selectionComponents(place,photo,src,{imageAware}):null;
    const relativeScore=Number((components?
      0.62*components.appeal+0.18*components.image_chance+0.20*components.research_potential:
      (eligibility?0.58:0)+
      0.09*bounded(photoLeads/5)+0.09*bounded(originalPages/2)+
      0.12*smoothedPreparation+0.12*smoothedConversion).toFixed(4));
    const gaps=[];
    if(!imageEvidence)gaps.push('at_least_three_place_matched_license_metadata_leads');
    if(!originalEvidence)gaps.push('readable_named_original_source');
    const transient=['temporarily_unavailable_or_incomplete',
      'temporary_source_provider_failure','unresolved_source_access_or_identity']
      .includes(photo?.status)||['temporary_source_provider_failure',
        'unresolved_source_access_or_identity'].includes(src?.status);
    const next=eligibility?'eligible_for_paid_card_budget_review':
      !imageEvidence&&unverifiedPublisherLeads>0?
        'review_unverified_publisher_photos_for_individual_license_and_venue_identity':
      !imageEvidence?'expand_free_place_specific_image_evidence':
      'find_a_readable_named_original_source_for_free';
    return {candidate_ref:place.candidate_ref,name:place.name,
      category:place.primary_category,preflight_ready:eligibility,
      free_image_leads:components?.viable_image_leads??photoLeads,readable_original_pages:originalPages,
      publisher_photo_research_leads_not_licensed:unverifiedPublisherLeads,
      publisher_photo_leads_counted_toward_three:0,
      relative_priority_score:relativeScore,...(components?{selection_components:components}:{}),missing_free_evidence:gaps,
      next_action:next,transient_provider_gap:transient,
      sample_size:history?.discovered||0,
      predicted_premium_card:false,license_approval:false,
      visual_identity_approval:false,human_approval:false,published:false};
  });
  result.sort((a,b)=>(balancedSelection?0:Number(b.preflight_ready)-Number(a.preflight_ready))||
    b.relative_priority_score-a.relative_priority_score||
    a.candidate_ref.localeCompare(b.candidate_ref));
  return {schema:1,engine:'route-luna-evidence-first-forecast-v1',
    ...(balancedSelection?{selection_policy:BALANCED_SELECTION_POLICY}:{}),
    ...(balancedSelection&&imageAware?{image_selection_policy:IMAGE_AWARE_SELECTION_POLICY}:{}),
    mode:'FREE_OFFLINE_RELATIVE_PRIORITISATION',candidates:result,
    ready_for_paid_budget_review:result.filter(x=>x.preflight_ready).length,
    still_need_free_work:result.filter(x=>!x.preflight_ready).length,
    statistics_are_not_a_success_probability:true,
    three_real_visual_images_still_require_review:true,
    no_extra_paid_calls:true,publication_allowed:false};
}
function rescuePlan(rows,proofs,{remainingUsd=0,unstartedCandidates=0,
  skip=new Set()}={}){
  if(!Array.isArray(rows)||!Array.isArray(proofs)||!Number.isInteger(unstartedCandidates)||
    unstartedCandidates<0)throw Error('Invalid rescue inputs');
  const reserve=unstartedCandidates>0?budget.MIN_NEW_CARD_RESERVE_USD:0;
  const spendable=Number(Math.max(0,Number(remainingUsd||0)-reserve).toFixed(6));
  const allowance=Number(rescue.maxRescueUsd(spendable).toFixed(6));
  const ranked=rescue.promisingIncomplete(rows,proofs,{skip});
  const work=ranked.map(item=>{
    const p=item.proof||{};
    const visuals=Number(p.pictures?.visually_plausible_with_license_record||0);
    const facts=Number(p.visitor_information?.current_authoritative_fact_count||0);
    const steps=[];
    if(visuals<3)steps.push('review_only_missing_distinct_visual_images');
    if(!p.pictures?.cover_photo)steps.push('verify_hero_image_identity');
    if(facts<2)steps.push('reuse_existing_original_source_facts_first');
    if(!p.german_copy_complete)steps.push('complete_or_revise_card_copy');
    return {index:item.i,candidate_ref:item.row?.place_ref||null,
      rescue_score:item.score,next_actions:steps,paid_requests_not_preapproved:true};
  });
  return {schema:1,engine:'route-luna-safe-last-mile-plan-v1',
    remaining_usd:Number(remainingUsd||0),new_card_reserve_usd:reserve,
    maximum_extra_rescue_usd:allowance,
    decision:work.length&&allowance>=0.006?'bounded_rescue_possible':
      'preserve_new_card_reserve_or_insufficient_evidence',
    candidates:work,publication_allowed:false};
}
async function independentlyScreenFree({root,candidates,imageScreenFn,sourceScreenFn,recoverIncomplete=false}){
  if(!root||!Array.isArray(candidates)||
    typeof imageScreenFn!=='function'||typeof sourceScreenFn!=='function')
    throw Error('Invalid independent free preflight inputs');
  // Exactly two independent FREE jobs. Each owns its own checkpoint file.
  // Wait for BOTH to finish, even on failure, before any selection or spend.
  // A cost-led campaign can find more than the former 72 candidates.
  // Complete the free checkpoint for ALL already-paid-discovered prospects
  // instead of aborting or buying names that cannot be screened.
  const maxChecks=Math.max(72,candidates.length);
  const outcomes=await Promise.allSettled([
    Promise.resolve().then(()=>imageScreenFn({root,candidates,maxChecks,...(recoverIncomplete?{continuationV2:true}:{})})),
    Promise.resolve().then(()=>sourceScreenFn({root,candidates,maxChecks,...(recoverIncomplete?{continuationV2:true}:{})}))
  ]);
  if(!recoverIncomplete&&(outcomes[0].status==='rejected'||outcomes[1].status==='rejected'))
    throw Error('Free preflight incomplete: '+outcomes.map((x,i)=>
      x.status==='rejected'?(i===0?'images':'sources')+':'+
        String(x.reason?.message||x.reason).slice(0,130):'ok').join('; '));
  const [images,sources]=outcomes.map((x,i)=>{
    if(!recoverIncomplete)return x.value;
    if(x.status==='fulfilled'&&x.value?.entries&&x.value?.summary&&candidates.every(p=>x.value.entries[p.candidate_ref]?.source_url===p.source_url&&x.value.entries[p.candidate_ref]?.candidate_ref===p.candidate_ref))return x.value;
    const fs=require('node:fs'),path=require('node:path'),{atomic,read}=require('../route-area-review.cjs');
    const screen=i===0?imageScreen:sourcesScreen;
    const file=path.join(root,i===0?'luna-free-image-screen.json':'luna-free-original-sources.json');
    const error=String(x.reason?.message||x.reason||'Free scout returned no checkpoint');
    // Identity and malformed durable files are not ordinary provider outages.
    if(/identity|another venue|different venue|wrong .*checkpoint|invalid .*checkpoint|schema|FINANCIAL_STATE_UNSAFE/i.test(error))throw Error(error);
    const old=fs.existsSync(file)?read(file):null;
    if(old&&(old.engine!==screen.VERSION||!old.entries||Array.isArray(old.entries)))throw Error('Invalid free scout checkpoint');
    const entries=x.status==='fulfilled'&&x.value?.entries?{...(old?.entries||{}),...x.value.entries}:old?.entries||{};
    for(const p of candidates){
      const prior=entries[p.candidate_ref];
      if(prior&&(prior.candidate_ref!==p.candidate_ref||prior.source_url!==p.source_url))throw Error('Free scout checkpoint identity mismatch');
      if(!prior)entries[p.candidate_ref]={...(i===0?screen.stateFor(p,[],[],[error.slice(0,180)],0):screen.stateFor(p,[],[error.slice(0,180)])),
        scout_interrupted_before_result:true,publication_allowed:false};
    }
    atomic(file,{schema:1,engine:screen.VERSION,entries,publication_allowed:false});
    const summary=i===0?screen.report(root,candidates,entries):screen.report(candidates,entries);
    return {entries,summary,scout_warning:error.slice(0,180)};
  });
  if(!images?.entries||!images.summary||!sources?.entries||!sources.summary)
    throw Error('Free preflight incomplete: checkpoint result missing');
  // The optional targeted photo follow-up runs only AFTER both original
  // scouts have saved their checkpoints, so it reuses rather than refetches.
  try{await require('./route-luna-image-webcrawler.cjs').enrichBatch({root,candidates,images,sources});}
  catch(error){if(!recoverIncomplete)throw error;images.optional_crawler_warning=String(error.message||error).slice(0,180);}
  return {images,sources,paid_api_calls:0};
}
module.exports={IMAGE_AWARE_SELECTION_POLICY,BALANCED_SELECTION_POLICY,evidenceForecast,rescuePlan,independentlyScreenFree};

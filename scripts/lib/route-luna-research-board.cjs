'use strict';
// Durable, auditable progress for a candidate across discovery, FREE evidence
// scans, incomplete drafts, and eventual machine QA. Not a publication gate.
// All input must be real API metadata or records from original fetched pages.
const fs=require('node:fs'),path=require('node:path');
const {atomic,read}=require('../route-area-review.cjs');
const identity=require('./route-luna-unique-ready.cjs');
const imageScreen=require('./route-luna-free-image-screen.cjs');
const sourceScreen=require('./route-luna-free-original-source-screen.cjs');
const editorialQuality=require('./route-luna-quality-pass.cjs');
const FILE='luna-research-board.json',VERSION='route-luna-research-board-v1';
const PRIORITY={published:0,discovered:1,needs_original_source:2,
  needs_photo_evidence:2,unresolved_external_provider:2,
  evidence_prepared:3,partial_card_draft:4,machine_ready_unpublished:5};
function safeRecord(item){
  return Boolean(item&&typeof item.candidate_ref==='string'&&item.candidate_ref.length>=6&&
    typeof item.name==='string'&&item.name.length>=3&&
    typeof item.region==='string'&&item.region.length>=3);
}
function entryFor(p,photo,source,prior=null,card=null){
  if(!safeRecord(p))throw Error('Invalid research board candidate');
  const photos=Number(photo?.name_matched_license_records||0);
  const imageOK=imageScreen.good(photo)&&photo.source_url===p.source_url;
  const sourceOK=sourceScreen.verified(source)&&source.source_url===p.source_url;
  const modelReady=card?.status==='ready_for_import'&&
    card.auto_release_gate?.automatic_card_ready===true;
  // Reuse the exact text-structure and independent audit gate; a mere
  // approved:true flag without usable sections must never inflate yield.
  const auditedReady=Boolean(modelReady&&editorialQuality.editorialApproved(card));
  const partial=card&&!modelReady;
  const missing=[];
  if(!imageOK)missing.push('original_file_image_evidence');
  if(!sourceOK)missing.push('readable_named_original_page');
  const transient=['temporarily_unavailable_or_incomplete','unresolved_source_access_or_identity']
    .includes(photo?.status)||source?.status==='unresolved_source_access_or_identity';
  const phase=modelReady?'machine_ready_unpublished':
    partial?'partial_card_draft':
    imageOK&&sourceOK?'evidence_prepared':
    transient?'unresolved_external_provider':
    imageOK?'needs_original_source':
    sourceOK?'needs_photo_evidence':'discovered';
  const old=prior?.card_stage==='partial_card_draft'||
    prior?.card_stage==='machine_ready_unpublished';
  // No fresh scan can erase already persisted draft content. A stale
  // source-photo screen must NOT auto-upgrade it to publishable.
  return {schema:1,candidate_ref:p.candidate_ref,name:p.name,
    original_name:p.original_name||p.name,region:p.region,
    primary_category:p.primary_category,
    subcategory:p.experience?.sub||p.subcategory||null,
    source_url:p.source_url||null,latitude:p.latitude,longitude:p.longitude,
    identity_status:'cited_discovery_not_human_verified',
    photo_metadata_records:photos,
    photo_screen_status:photo?.status||'unscanned',
    photo_search_methods:photo?.discovery_methods||[],
    photo_search_queries:photo?.queries||[],
    openverse_unverified_leads:photo?.unverified_openverse_leads?.length||0,
    publisher_images_unverified:source?.unverified_original_image_leads?.length||0,
    publisher_image_lead_sources:source?.publisher_image_lead_counts||{},
    original_pages:source?.name_matched_pages||0,
    original_source_screen_status:source?.status||'unscanned',
    original_source_publisher_observation:source?.publisher_provenance||null,
    editorial_information_coverage_observation:source?.information_plan||null,
    original_source_urls:(source?.original_source_records||[])
      .map(r=>r.source_url).filter(Boolean).slice(0,5),
    visit_fact_hints:source?.visitor_fact_hints||[],
    evidence_prepared:imageOK&&sourceOK,
    card_stage:modelReady?'machine_ready_unpublished':partial?
      'partial_card_draft':old?prior.card_stage:null,
    status:phase,
    missing_evidence:missing,
    retrieval_gap_not_bad_place:transient||
      (photos<3&&!imageOK)||!sourceOK,
    attempted_paid_card:Boolean(card||prior?.attempted_paid_card),
    independently_audited_machine_ready:auditedReady,
    premium_audit_was_attempted:Boolean(card?.quality_enrichment?.audit),
    premium_audit_was_accepted:auditedReady,
    human_approved:false,published:false,
    future_action:phase==='machine_ready_unpublished'?'human_editorial_review':
      !imageOK?'broaden_free_photo_methods':
      !sourceOK?'find_alternative_original_source':'eligible_for_quality_research'};
}
function validate(board){
  if(board?.schema!==1||board.engine!==VERSION||!board.entries||
    Array.isArray(board.entries))throw Error('Invalid research board checkpoint');
  for(const [id,x] of Object.entries(board.entries)){
    if(id!==x.candidate_ref||!safeRecord(x))throw Error('Research board identity mismatch');
  }
  return board;
}
function load(root){
  const file=path.join(root,FILE);
  if(!fs.existsSync(file))return {schema:1,engine:VERSION,entries:{},
    published:0,human_approved:0};
  return validate(read(file));
}
function snapshot(root,candidates,{images={},sources={},cards={}}={}){
  const board=load(root),now=new Date().toISOString();
  for(const p of candidates||[]){
    const prior=board.entries[p.candidate_ref],card=cards[p.candidate_ref]||null;
    board.entries[p.candidate_ref]=entryFor(p,
      images[p.candidate_ref],sources[p.candidate_ref],prior,card);
  }
  board.updated_at=now;
  const all=Object.values(board.entries);
  board.counts={
    unique_discovered:all.length,
    with_three_plausible_images:all.filter(x=>x.photo_metadata_records>=3).length,
    with_readable_original_source:all.filter(x=>x.original_pages>0).length,
    evidence_prepared:all.filter(x=>x.evidence_prepared).length,
    publisher_images_unverified:all.reduce((n,x)=>n+
      (x.publisher_images_unverified||0),0),
    partial_card_drafts:all.filter(x=>x.card_stage==='partial_card_draft').length,
    machine_ready_unpublished:all.filter(x=>x.card_stage==='machine_ready_unpublished').length,
    independently_audited_machine_ready:all.filter(x=>x.independently_audited_machine_ready).length,
    human_approved:0,published:0};
  atomic(path.join(root,FILE),board);
  return board;
}
function metric(board,{spentEur=0}={}){
  validate(board);
  const rows=Object.values(board.entries);
  const byCategory={};
  const byImageMethod={},byPublisherLeadSource={};
  for(const x of rows){
    const key=x.primary_category||'other';
    const v=byCategory[key]||{discovered:0,image_leads:0,source_leads:0,
      prepared:0,partial_drafts:0,machine_ready:0,independently_audited:0,observed_premium_audits:0,
      observed_premium_acceptances:0};
    v.discovered++;
    if(x.photo_metadata_records>=3)v.image_leads++;
    if(x.original_pages>0)v.source_leads++;
    if(x.evidence_prepared)v.prepared++;
    if(x.card_stage==='partial_card_draft')v.partial_drafts++;
    if(x.card_stage==='machine_ready_unpublished')v.machine_ready++;
    if(x.independently_audited_machine_ready)v.independently_audited++;
    if(x.premium_audit_was_attempted)v.observed_premium_audits++;
    if(x.premium_audit_was_accepted)v.observed_premium_acceptances++;
    byCategory[key]=v;
    for(const [kind,count] of Object.entries(x.publisher_image_lead_sources||{})){
      byPublisherLeadSource[kind]=(byPublisherLeadSource[kind]||0)+
        Math.max(0,Number(count)||0);
    }
    for(const method of x.photo_search_methods||[]){
      const m=byImageMethod[method]||{candidate_venues:0,photo_preflight_passes:0,
        machine_evidence_ready:0};
      m.candidate_venues++;
      if(x.photo_metadata_records>=3)m.photo_preflight_passes++;
      if(x.card_stage==='machine_ready_unpublished')m.machine_evidence_ready++;
      byImageMethod[method]=m;
    }
  }
  const total=board.counts||{};
  const progressValue=rows.reduce((v,x)=>v+
    (x.photo_metadata_records>=3?1:0)+
    (x.original_pages>0?1:0)+
    (x.evidence_prepared?2:0)+
    (x.card_stage==='partial_card_draft'?2:0)+
    (x.card_stage==='machine_ready_unpublished'?5:0),0);
  const spend=Number(spentEur)||0;
  const ready=total.machine_ready_unpublished||0;
  const audited=total.independently_audited_machine_ready||0;
  const observedPremium=rows.filter(x=>x.premium_audit_was_attempted);
  const passedPremium=observedPremium.filter(x=>x.premium_audit_was_accepted);
  return {schema:1,engine:'route-luna-learning-metrics-v1',
    observed_premium_outcomes:{
      review_count:observedPremium.length,accepted_count:passedPremium.length,
      rejected_count:observedPremium.length-passedPremium.length,
      sample_insufficient_for_selection_learning:observedPremium.length<30,
      observational_only_not_adjusting_candidate_or_region_ranking:true,
      historical_costs_are_not_new_spend:true},
    unique_discovered:total.unique_discovered||rows.length,
    image_preflight_passes:total.with_three_plausible_images||0,
    original_source_passes:total.with_readable_original_source||0,
    research_prepared:total.evidence_prepared||0,
    incomplete_drafts_saved:total.partial_card_drafts||0,
    machine_ready:ready,
    independently_audited_machine_ready:audited,
    eur_per_machine_ready:ready>0?Number((spend/ready).toFixed(6)):null,
    eur_per_independently_audited_machine_ready:audited>0?
      Number((spend/audited).toFixed(6)):null,
    cost_denominator:'machine_evidence_or_independent_machine_audit_only_not_human_legal_signoff',
    by_category:byCategory,by_image_method:byImageMethod,
    by_unverified_publisher_image_source:byPublisherLeadSource,
    unverified_publisher_image_leads:total.publisher_images_unverified||0,
    publisher_image_leads_qualifying_as_a_photo:0,
    progress_points:progressValue,
    spent_or_reserved_eur:Number(Number(spentEur).toFixed(6)),
    learning_mode:'transparent_evidence_rates_not_trained_model',
    publication_allowed:false};
}
function likelihood(row,learned){
  // A plentiful list of image metadata alone is not a good yield metric.
  // Prioritize actual machine-ready completions, smoothed to prevent a
  // category with one lucky sample from absorbing a whole country budget.
  // Geography remains a separate, stronger national balancing constraint.
  const v=learned?.by_category?.[row.primary_category];
  const preparation=v?(v.prepared+1)/(v.discovered+2):0.5;
  const completion=v?(v.machine_ready+1)/(v.prepared+2):0.5;
  return Number((0.2*preparation+0.2*completion+
    0.35*Math.min(1,(row.photo_metadata_records||0)/5)+
    0.25*Math.min(1,(row.original_pages||0)/2)).toFixed(4));
}
function saveMetrics(root,board,spentOrReservedEur=0){
  const m=metric(board,{spentEur:spentOrReservedEur});
  atomic(path.join(root,'luna-research-metrics.json'),m);
  return m;
}
module.exports={FILE,VERSION,PRIORITY,safeRecord,entryFor,validate,load,
  snapshot,metric,likelihood,saveMetrics};

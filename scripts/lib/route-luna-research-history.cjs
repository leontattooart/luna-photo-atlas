'use strict';
// A separate, auditable cross-campaign history. Prior drafts and unsuccessful
// paid attempts are NOT category occupancy and are NEVER publication consent.
const fs=require('node:fs'),path=require('node:path');
const identity=require('./route-luna-unique-ready.cjs');
const {atomic,read}=require('../route-area-review.cjs');
const STATUSES=new Set(['draft_created_unpublished','needs_original_visit_facts',
  'weak_photo_metadata','image_identity_failed','source_unavailable',
  'discovery_only','blocked_photo_source','blocked_duplicate',
  'unknown','ready_for_import','needs_verified_gallery',
  'needs_more_research']);
function verify(data){
  if(data?.schema!==1||!/^[A-Z]{2}$/.test(data.country_code||'')||
     !Array.isArray(data.history)||
     typeof data.complete!=='boolean')throw Error('Invalid ROUTE research history');
  const refs=new Set();
  for(const x of data.history){
    if(!x||typeof x.name!=='string'||x.name.trim().length<3||
       typeof x.region!=='string'||x.region.trim().length<3||
       typeof x.candidate_ref!=='string'||x.candidate_ref.length<6||
       !STATUSES.has(x.outcome)||refs.has(x.candidate_ref)||
       !['exclude_until_human_review','approved_revisit'].includes(x.reuse_rule))
      throw Error('Invalid or duplicate historical candidate '+String(x?.candidate_ref));
    refs.add(x.candidate_ref);
  }
  return data;
}
const FREE_REVISIT=new Set(['weak_photo_metadata','source_unavailable',
  'discovery_only','needs_original_visit_facts','needs_verified_gallery',
  'blocked_photo_source','needs_more_research']);
function freeRecheckAllowed(x){
  return Boolean(x&&FREE_REVISIT.has(x.outcome)&&x.source_url&&
    /^https:\/\//u.test(x.source_url)&&x.name&&x.region);
}
function recoveryCandidates(history,area,plan){
  verify(history);
  const taxonomy=require('./route-luna-curation-plan.cjs');
  const list=[];
  for(const x of history.history){
    // An explicitly NEW campaign must not silently revive one of the five
    // already paid Bangkok venues, including Erawan's unfinished dossier.
    // Its original paid checkpoint remains available for explicit resume.
    if(x.never_auto_recover_in_new_campaign===true)continue;
    if(!freeRecheckAllowed(x)||history.country_code!==area.country_code)continue;
    const experience=taxonomy.subPair(plan,x.primary_category,x.subcategory);
    if(!experience||!Number.isFinite(x.latitude)||!Number.isFinite(x.longitude))continue;
    const p={name:x.name,original_name:x.original_name||x.name,
      aliases:x.aliases||[],candidate_ref:x.candidate_ref,
      source_url:x.source_url,lead_source_urls:[...new Set([x.source_url,...(x.original_source_urls||[])])],
      experience,primary_category:x.primary_category,region:area.region,
      city:area.city,country_code:area.country_code,
      latitude:x.latitude,longitude:x.longitude,
      source_provenance:x.source_provenance||
        'archived_provider_cited_discovery_unverified',
      appeal_score:4,publication_allowed:false,
      approximate_coordinates:true,free_recheck_of_history:true};
    if(taxonomy.inArea(p,area))list.push(p);
  }
  return list;
}
function excluded(history,candidate){
  const entries=verify(history).history.filter(x=>x.reuse_rule!=='approved_revisit');
  for(const prev of entries){
    const result=identity.duplicateAssessment(candidate,prev);
    if(result.kind==='duplicate'||result.kind==='review')
      return {excluded:true,reason:result.kind==='duplicate'?
        'previously_researched_or_discovered':'possible_previous_experience_needs_review',
        prior_name:prev.name,prior_ref:prev.candidate_ref,
        identity_reason:result.reason,previous_outcome:prev.outcome};
  }
  return {excluded:false};
}
function listed(history,region){
  return verify(history).history.filter(x=>x.reuse_rule!=='approved_revisit'&&
    (!region||identity.norm(x.region)===identity.norm(region)));
}
function merge(history,additions){
  verify(history);
  const next={...history,history:history.history.map(x=>({...x}))};
  for(const row of additions||[]){
    if(!row?.candidate_ref||!row?.name||!row?.region)continue;
    const index=next.history.findIndex(x=>x.candidate_ref===row.candidate_ref);
    const previous=index>=0?next.history[index]:null;
    const item={name:String(row.name).slice(0,140),
      original_name:String(row.original_name||'').slice(0,140),
      region:String(row.region).slice(0,100),
      ...(history.regional_scope==='BODENSEE_DE_AT_CH_V1'?{country_code:row.country_code||previous?.country_code}:{}),
      primary_category:row.primary_category||previous?.primary_category||null,
      latitude:Number.isFinite(row.latitude)?row.latitude:previous?.latitude??null,
      longitude:Number.isFinite(row.longitude)?row.longitude:previous?.longitude??null,
      source_url:row.source_url||previous?.source_url||null,
      subcategory:row.experience?.sub||row.subcategory||previous?.subcategory||null,
      source_provenance:row.source_provenance||previous?.source_provenance||null,
      aliases:Array.isArray(row.aliases)?row.aliases.slice(0,10):
        previous?.aliases||[],
      approximate_coordinates:row.approximate_coordinates??
        previous?.approximate_coordinates??true,
      research_stage:row.research_stage||previous?.research_stage||null,
      photo_metadata_records:Number.isInteger(row.photo_metadata_records)?
        row.photo_metadata_records:previous?.photo_metadata_records??null,
      original_source_urls:Array.isArray(row.original_source_urls)?
        row.original_source_urls.slice(0,6):previous?.original_source_urls||[],
      photo_search_methods:Array.isArray(row.photo_search_methods)?
        row.photo_search_methods.slice(0,10):previous?.photo_search_methods||[],
      visit_fact_hints:Array.isArray(row.visit_fact_hints)?
        row.visit_fact_hints.slice(0,12):previous?.visit_fact_hints||[],
      image_preflight_status:row.image_preflight_status||
        previous?.image_preflight_status||null,
      original_source_status:row.original_source_status||
        previous?.original_source_status||null,
      free_recheck_summary:row.free_recheck_summary||
        previous?.free_recheck_summary||null,
      candidate_ref:row.candidate_ref,
      prior_campaign:row.prior_campaign||previous?.prior_campaign||'unknown',
      outcome:STATUSES.has(row.outcome)?row.outcome:previous?.outcome||'unknown',
      attempted:Boolean(row.attempted??previous?.attempted),
      reuse_rule:previous?.reuse_rule||'exclude_until_human_review',
      // An unfinished paid lead may be rediscovered as evidence later, but
      // must never silently return to a NEW card-selection campaign.
      never_auto_recover_in_new_campaign:
        row.never_auto_recover_in_new_campaign===true||
        previous?.never_auto_recover_in_new_campaign===true,
      original_paid_checkpoint_preserved:
        previous?.original_paid_checkpoint_preserved||
        row.original_paid_checkpoint_preserved||null,
      last_seen:row.last_seen||previous?.last_seen||new Date().toISOString().slice(0,10)};
    if(index>=0)next.history[index]=item;
    else next.history.push(item);
  }
  verify(next);
  return next;
}
function recordCampaign(root,area,history,{now=()=>new Date().toISOString()}={}){
  verify(history);
  const seedFile=path.join(root,'luna-ai-discovery-checkpoint.json');
  const existing=fs.existsSync(seedFile)?read(seedFile):{found:[]};
  const selectedFile=path.join(root,'luna-ai-candidate-pool.json');
  const pool=fs.existsSync(selectedFile)?read(selectedFile):{candidates:[]};
  const adaptive=require('./route-luna-coordinator-mode.cjs').replacementEnabled(pool);
  const view=adaptive?require('./route-luna-replacement-transaction.cjs').inspect(root):null;
  if(view&&view.phase!=='idle')throw Error('FINANCIAL_STATE_UNSAFE: history requires committed admission checkpoint');
  const registered=view?new Map(view.view.entries.map(e=>[e.candidate.candidate_ref,e])):null;
  const selectedIndex=new Map((view?view.view.entries.map(e=>e.candidate):pool.candidates||[]).map((x,i)=>[x.candidate_ref,i]));
  const researchFile=path.join(root,'luna-research-board.json');
  const research=fs.existsSync(researchFile)?read(researchFile).entries||{}:{};
  const attempts=(existing.found||[]).map(p=>{
    const index=selectedIndex.get(p.candidate_ref);
    const row=index!==undefined?path.join(root,'places',
      String(index+1).padStart(3,'0'),'place-result.json'):null;
    const outcome=row&&fs.existsSync(row)?read(row):null;
    if(outcome&&outcome.place_ref!==p.candidate_ref)throw Error('FINANCIAL_STATE_UNSAFE: history row belongs to another candidate');
    const entry=registered?.get(p.candidate_ref),attempted=Boolean(outcome||entry&&require('../route-luna-five-sequential.cjs').heldForPlace(path.dirname(row))>0);
    const rawStatus=String(outcome?.status||'');
    const derived=rawStatus==='ready_for_import'?'draft_created_unpublished':
      rawStatus==='needs_original_visit_facts'?'needs_original_visit_facts':
      rawStatus==='needs_verified_gallery'||rawStatus==='blocked_no_gallery'?
        'weak_photo_metadata':
      rawStatus?'needs_more_research':'discovery_only';
    const dossier=research[p.candidate_ref]||{};
    return {...p,outcome:derived,attempted:adaptive?attempted:Boolean(outcome),
      ...(adaptive&&entry?.state==='parked'?{never_auto_recover_in_new_campaign:true,original_paid_checkpoint_preserved:true}:{}),
      research_stage:dossier.card_stage||dossier.status||null,
      photo_metadata_records:dossier.photo_metadata_records??null,
      photo_search_methods:dossier.photo_search_methods||[],
      original_source_urls:dossier.original_source_urls||[],
      visit_fact_hints:dossier.visit_fact_hints||[],
      image_preflight_status:dossier.photo_screen_status||null,
      original_source_status:dossier.original_source_screen_status||null,
      prior_campaign:area.area_id,last_seen:now().slice(0,10)};
  });
  const next=merge(history,attempts);
  const file=path.join(root,'luna-research-history-update.json');
  atomic(file,{...next,
    generated_from_area:area.area_id,auto_published:false,
    added_or_updated:attempts.length,
    generated_at:now(),
    note:'Human-reviewed repository history update; never a published-card export'});
  return {file,entries:next.history.length,additions:attempts.length};
}
module.exports={STATUSES,FREE_REVISIT,freeRecheckAllowed,recoveryCandidates,
  verify,excluded,listed,merge,recordCampaign};

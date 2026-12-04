'use strict';
// ROUTE Luna 80/20: preserve useful partial research; no optional-fact chase.
// This module does NO network or model calls. It never authorizes publication.
const OPTIONAL_VISITOR_FACTS=Object.freeze([
  'opening_hours','admission_price','price','booking','visit_duration',
  'performance_schedule','event_schedule','contact_phone'
]);
function distinct(items){return [...new Set((items||[]).filter(Boolean))];}
function score(e={},profiled=false){
  const p=Number(e.photo_metadata_records||0),s=Number(e.original_pages||0);
  return (profiled?Math.min(3,Math.max(0,p)):(p>=3?3:p>0?1:0))+(s>0?3:0)+(e.card_stage==='partial_card_draft'?2:0);
}
function createWorkItem(candidate,entry={},context={}){
  const sitePolicy=require('./route-luna-site-policy.cjs'),profiled=sitePolicy.visitorProfileEnabled(context);
  const p=Number(entry.photo_metadata_records||0),
    s=Number(entry.original_pages||0);
  const hasImages=profiled?p>0:p>=3,hasSource=s>0;
  const next=profiled&&hasImages?'review_existing_photo_metadata_leads_not_verified_gallery':hasImages&&hasSource?'draft_distinctive_story_from_existing_evidence':
    hasImages?'find_one_suitable_original_identity_source_for_free':
    hasSource?'find_real_location_matched_photos_for_free':
    'lightweight_free_evidence_scout';
  return {candidate_ref:candidate.candidate_ref,name:candidate.name,
    original_name:candidate.original_name||candidate.name,
    region:candidate.region,primary_category:candidate.primary_category,
    source_lead_url:candidate.source_url||entry.source_url||null,
    original_source_urls:distinct(entry.original_source_urls).slice(0,6),
    photo_metadata_leads:p,readable_original_pages:s,
    prior_card_stage:entry.card_stage||null,
    next_high_value_action:next,
    ...(profiled?{visitor_information_profile:sitePolicy.visitorInformationProfile(candidate),photo_metadata_is_not_verified_gallery:true}:{}),
    optional_facts_not_required:[...OPTIONAL_VISITOR_FACTS],
    policy:'seek_visit_details_once_reuse_plausible_cautiously_attributed_evidence',
    plausible_attributed_noncritical_details_allowed:true,
    card_copy_must_not_invent_critical_details:true,
    photo_identity_rights_and_attribution_still_require_review:true,
    concrete_place_identity_still_requires_review:true,
    may_write_unpublished_brief:true,
    machine_ready:false,human_approved:false,published:false};
}
function buildWorkQueue({candidates,board={},cohort={},goal=5,context={}}={}){
  const profiled=require('./route-luna-site-policy.cjs').visitorProfileEnabled(context);
  if(!Array.isArray(candidates)||!Number.isInteger(goal)||goal<1||goal>10)
    throw Error('Invalid 80/20 research work queue arguments');
  const entries=board?.entries||board;
  const byRef=new Map();
  for(const p of candidates){
    if(!p||typeof p.candidate_ref!=='string'||!p.name||!p.region||
       !p.primary_category||byRef.has(p.candidate_ref))continue;
    byRef.set(p.candidate_ref,p);
  }
  const preferred=distinct(cohort.preferred_refs||[]);
  const reserve=distinct(cohort.reserve_refs||[]);
  function eligible(p){return p.primary_category!=='temples_spiritual'||temples()<1;}
  const chosen=[],chosenRefs=new Set();
  function temples(){return chosen.filter(p=>p.primary_category==='temples_spiritual').length;}
  function take(p){if(!p||chosenRefs.has(p.candidate_ref)||chosen.length>=goal||!eligible(p))return;
    chosen.push(p);chosenRefs.add(p.candidate_ref);}
  if(preferred.length){
    preferred.forEach(ref=>take(byRef.get(ref)));
  }else{
    const ranked=[...byRef.values()].sort((a,b)=>
      score(entries[b.candidate_ref],profiled)-score(entries[a.candidate_ref],profiled)||
      a.name.localeCompare(b.name));
    // Diversity affects ordering, but absence of one optional fact never rejects a place.
    while(chosen.length<goal){
      const next=ranked.filter(p=>!chosenRefs.has(p.candidate_ref)&&eligible(p))
        .sort((a,b)=>{
          const cats=new Set(chosen.map(x=>x.primary_category));
          const bonus=p=>cats.has(p.primary_category)?0:4;
          return (score(entries[b.candidate_ref],profiled)+bonus(b))-
            (score(entries[a.candidate_ref],profiled)+bonus(a))||a.name.localeCompare(b.name);
        })[0];
      if(!next)break;
      take(next);
    }
  }
  const categories=distinct(chosen.map(x=>x.primary_category));
  const remaining=reserve.map(x=>byRef.get(x)).filter(p=>p&&!chosenRefs.has(p.candidate_ref));
  const all=[...chosen,...remaining];
  return {schema:1,engine:'route-luna-effort-smart-8020-v1',
    mode:'OFFLINE_EDITORIAL_WORK_QUEUE_NO_PAID_API',
    goal,available_known_candidates:byRef.size,
    selected_count:chosen.length,category_count:categories.length,
    selection_satisfies_diversity:chosen.length===goal&&categories.length>=Math.min(3,goal)&&temples()<=1,
    selection_requires_editorial_review:true,
    selected:chosen.map(p=>createWorkItem(p,entries[p.candidate_ref],context)),
    reserves:remaining.map(p=>createWorkItem(p,entries[p.candidate_ref],context)),
    optional_fact_policy:{facts_that_may_be_omitted:[...OPTIONAL_VISITOR_FACTS],
      paid_optional_fact_lookups_planned:0,
      initial_source_pass:'actively_extract_hours_prices_booking_access_schedules_when_present',
      rule:'Use plausible named original-source details with careful attribution; omit unsupported optional facts without extra paid search.'},
    minimum_non_negotiables:['distinct_real_place_identity',
      'truthful_claims_and_essential_safety',
      'location_matched_photos_with_usage_rights',
      'distinctive_editorial_text','human_release_approval'],
    total_paid_eur:0,model_calls:0,publication_allowed:false,
    human_approval:false,public_release_performed:false};
}
module.exports={OPTIONAL_VISITOR_FACTS,createWorkItem,buildWorkQueue};

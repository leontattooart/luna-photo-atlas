'use strict';
// Display-only diagnosis: no new gate or search rule.
function describe(proof){
 if(!proof||typeof proof.automatic_card_ready!=='boolean')return null;
 const blockers=proof.automatic_card_ready?[]:[...new Set(proof.blockers||[])];
 const groups=blockers.map(code=>({code,group:
  /distinct_luna_matched_commons_photos/.test(code)?'image_count':
  /characteristic_venue_cover_photo/.test(code)?'cover':
  /critical_place_identity_or_safety|missing_geographic_identity_evidence/.test(code)?'identity_safety':
  /no_single_grounded_source_claim/.test(code)?'source_context':
  /luna_fact_audit/.test(code)?'fact_audit':
  /german_copy/.test(code)?'german_copy':'other'}));
 const has=x=>groups.some(g=>g.group===x);
 const visitor=require('./route-luna-site-policy.cjs').visitorFieldSummary(proof);
 const primary=has('identity_safety')?'identity_safety':has('image_count')?'image_count':
  has('cover')?'cover':has('source_context')?'source_context':has('fact_audit')?'fact_audit':
  has('german_copy')?'german_copy':groups[0]?.group||null;
 return {card_status:proof.automatic_card_ready?'ready_for_import':
  has('image_count')||has('cover')?'needs_verified_gallery':
  has('source_context')?'needs_original_visit_facts':'needs_more_research',
  primary_blocker:primary,blockers:groups,
  ...(proof.pictures?.gallery_progress?{gallery_progress:proof.pictures.gallery_progress}:{}),
  current_visitor_fact_count:proof.visitor_information?.current_visitor_fact_count??null,
  ...(visitor?{visitor_fields:visitor}:{}),
  visitor_facts_optional:true,diagnosis_only:true};
}
// L24.9: the current completion hindrance is purely visual (gallery size or
// characteristic cover); no fact, source, identity or copy blocker remains.
const VISUAL=new Set(['image_count','cover']);
function onlyVisualBlockers(proof){
 const d=describe(proof);
 return Boolean(d&&!proof.automatic_card_ready&&d.blockers.length&&d.blockers.every(b=>VISUAL.has(b.group)));
}
// Paid fact receipts that must still be settled/replayed whatever the focus.
function factReceiptOpen(row){
 return Boolean(row?.completion_adaptive_window||row?.completion_official_window||row?.initial_audit_window||row?.extraction&&!row?.ai_audit&&!row?.image_led_copy_approved);
}
const BLOCKER_FOCUS='LUNA_L24_9_BLOCKER_FOCUS_V1';
module.exports={describe,onlyVisualBlockers,factReceiptOpen,BLOCKER_FOCUS};

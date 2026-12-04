'use strict';
// Rights-first editorial queue for ORIGINAL publisher image leads.
// Each lead remains a RESEARCH POINTER (never one of 3 qualifying photos).
// Only per-file licensed/visually audited image objects in existing secure
// pipelines can contribute to automatic-card evidence.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {atomic}=require('../route-area-review.cjs');
const licensed=require('./route-luna-licensed-media-import.cjs');
const imageScreen=require('./route-luna-free-image-screen.cjs');
const sourceScreen=require('./route-luna-free-original-source-screen.cjs');
const FILE='luna-publisher-image-rights-review.json';
const REVIEW_STEPS=Object.freeze([
  'open_original_file_and_identify_copyright_holder',
  'verify_exact_file_level_commercial_reuse_license_or_permission',
  'record_creator_credit_license_url_and_attribution',
  'independently_match_real_venue_and_view_in_image',
  'inspect_resolution_different_view_and_premium_cover_quality'
]);
function candidatesFromSource(source,place,photo=null){
  if(!source||source.source_url!==place.source_url||
    !sourceScreen.verified(source))return [];
  const indexed=new Set((source.original_source_records||[])
    .filter(x=>x?.source_url&&/^[0-9a-f]{64}$/iu.test(x.page_sha256||''))
    .map(x=>x.page_sha256+'|'+x.source_url));
  const crawl=photo?.source_url===place.source_url&&photo?.image_webcrawler?.candidate_ref===place.candidate_ref?
    photo.image_webcrawler:null;
  // Independently named crawler pages were checked by the same original
  // preflight. Keep the source URL/hash pair tied to each research pointer.
  for(const x of crawl?.original_page_proofs||[])if(x?.source_url&&/^[a-f0-9]{64}$/iu.test(x.page_sha256||''))
    indexed.add(x.page_sha256+'|'+x.source_url);
  const unique=new Set(),out=[];
  for(const lead of [...(source.unverified_original_image_leads||[]),...(crawl?.unverified_external_images||[])]){
    if(!lead||!indexed.has(lead.original_page_sha256+'|'+lead.original_page_url)||
      !licensed.safeHttps(lead.asset_url)||unique.has(lead.asset_url)||
      lead.commercial_use_cleared!==false||lead.publication_allowed!==false||
      lead.human_license_review_required!==true||
      lead.human_visual_identity_review_required!==true)continue;
    unique.add(lead.asset_url);
    out.push(lead);
  }
  return out.sort((a,b)=>
    Number(b.review_priority_score||0)-Number(a.review_priority_score||0)||
    a.asset_url.localeCompare(b.asset_url)).slice(0,12);
}
function build({root,candidates,images={},sources={}}={}){
  if(!root||!Array.isArray(candidates)||
    !images||typeof images!=='object'||!sources||typeof sources!=='object')
    throw Error('Require publisher media research inputs');
  const approved=candidates.length?
    licensed.load(root,candidates[0].country_code):{};
  const entries=[];
  for(const place of candidates){
    if(!place?.candidate_ref||!place.source_url)continue;
    const source=sources[place.candidate_ref],photo=images[place.candidate_ref],
      boundPhoto=photo?.source_url===place.source_url?photo:null;
    const publishers=candidatesFromSource(source,place,boundPhoto);
    const humanMatched=(approved[place.candidate_ref]||[])
      .filter(licensed.eligible);
    const photoCount=boundPhoto&&imageScreen.good(boundPhoto)?
      boundPhoto.name_matched_license_records:0;
    const imageShortfall=Math.max(0,3-Math.min(3,photoCount));
    const nextAction=publishers.length?
      'review_real_publisher_files_rights_and_venue_identity_without_publishing':
      imageShortfall?'search_more_named_original_media_sources_for_free':
      'continue_strict_commons_visual_and_original_license_review';
    entries.push({
      candidate_ref:place.candidate_ref,name:place.name,
      country_code:place.country_code||null,
      original_source_evidence_verified_for_page:Boolean(
        source&&source.source_url===place.source_url&&sourceScreen.verified(source)),
      commons_or_human_file_metadata_leads:photoCount,
      additional_unverified_publisher_leads:publishers.length,
      externally_human_reviewed_files:humanMatched.length,
      still_missing_image_metadata_preflight:imageShortfall,
      editorial_review_priority:imageShortfall*20+
        Math.min(20,publishers.length*3)+
        Math.min(10,Math.max(0,Number(publishers[0]?.review_priority_score||0))/10),
      publisher_leads:publishers.map(lead=>({
        id:'publisher:'+crypto.createHash('sha256').update(
          lead.asset_url+'|'+lead.original_page_sha256).digest('hex').slice(0,20),
        asset_url:lead.asset_url,source_type:lead.source_type||'publisher_social_preview',
        metadata_field:lead.metadata_field||null,
        original_page_url:lead.original_page_url,
        original_page_sha256:lead.original_page_sha256,
        reported_width:lead.reported_width||null,
        reported_height:lead.reported_height||null,
        caption_hint:lead.caption_hint||'',
        priority_score:Number(lead.review_priority_score||0),
        claimed_license_url:lead.claimed_license_url||null,
        creator_hint:lead.creator_hint||null,
        rights_status:'UNVERIFIED_FILE_LEVEL_RIGHTS',
        image_identity_status:'UNVERIFIED_IMAGE_CONTENT',
        promotion_to_approved_automatic:false,
        counted_toward_three_images:false,
        legal_use_authorized:false,
        publication_allowed:false,
        human_review_steps:[...REVIEW_STEPS]
      })),
      next_action:nextAction,premium_image_count_from_publisher_leads:0,
      human_approval:false,publication_allowed:false
    });
  }
  entries.sort((a,b)=>b.editorial_review_priority-a.editorial_review_priority||
    a.candidate_ref.localeCompare(b.candidate_ref));
  return {schema:1,engine:'route-luna-publisher-media-rights-review-v1',
    mode:'OFFLINE_READONLY_EDITORIAL_RESEARCH',checked:entries.length,
    leads_found:entries.reduce((sum,x)=>sum+x.additional_unverified_publisher_leads,0),
    venues_with_external_leads:entries.filter(x=>x.additional_unverified_publisher_leads>0).length,
    file_level_rights_auto_approved:0,visual_identity_auto_approved:0,
    extra_cost_eur:0,paid_api_calls:0,
    entries,publication_allowed:false};
}
function save(root,options){
  if(!root||!fs.existsSync(root))throw Error('Publisher review workdir missing');
  const result=build({root,...options});
  atomic(path.join(root,FILE),result);
  return result;
}
module.exports={FILE,REVIEW_STEPS,candidatesFromSource,build,save};

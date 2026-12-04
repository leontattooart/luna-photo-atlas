'use strict';
// A useful one-photo candidate brief is NOT a publishable three-photo card.
// Explicit tier separation prevents an attractive venue being discarded early.
const fs=require('node:fs'),path=require('node:path');
const {atomic}=require('../route-area-review.cjs');
const photoScreen=require('./route-luna-free-image-screen.cjs');
const sourceScreen=require('./route-luna-free-original-source-screen.cjs');
const VERSION='route-luna-provisional-card-briefs-v1';
function build(candidates,images={},sources={}){
 if(!Array.isArray(candidates))throw Error('Expected candidate list');
 const entries=[];
 for(const p of candidates){
   if(!p?.candidate_ref||!p.name)continue;
   const image=images[p.candidate_ref],source=sources[p.candidate_ref];
   const photoRecords=photoScreen.checkedPhotos([...(image?.photos||[]),
     ...(image?.alternatives||[])]);
   const hasOriginal=sourceScreen.verified(source);
   const progress=photoRecords.length>=3&&hasOriginal?
     'evidence_prepared_for_full_card':
     photoRecords.length>=1&&hasOriginal?
     'one_photo_and_original_page_candidate':
     hasOriginal?'original_page_without_sufficient_images':
     photoRecords.length>=1?'one_or_more_photo_leads_without_original_page':
     'research_leads_only';
   entries.push({candidate_ref:p.candidate_ref,name:p.name,
     country_code:p.country_code||null,region:p.region||null,
     primary_category:p.primary_category||null,
     visitor_position_unverified:{latitude:p.latitude,longitude:p.longitude},
     model_suggested_relevance:p.why_visit_de||null,
     cited_discovery_url:p.source_url||null,
     original_pages:(source?.original_source_records||[]).map(x=>x.source_url).slice(0,3),
     original_page_preflight_passed:hasOriginal,
     preliminary_matching_commons_leads:photoRecords.length,
     licensed_file_metadata_not_final_rights_approval:true,
     first_image_file_page:photoRecords[0]?.source_url||null,
     progress,full_card_ready:false,
     human_editorial_signoff:false,publication_allowed:false});
 }
 return {schema:1,engine:VERSION,generated_at:new Date().toISOString(),
   candidate_count:entries.length,one_image_and_original_page:
   entries.filter(x=>x.progress==='one_photo_and_original_page_candidate').length,
   full_evidence_prepared_count:entries.filter(x=>x.progress==='evidence_prepared_for_full_card').length,
   note:'These are research briefs, not exportable cards; publication and legal image rights remain blocked.',
   publication_allowed:false,entries};
}
function save(root,candidates,images={},sources={}){
 const data=build(candidates,images,sources);
 fs.mkdirSync(root,{recursive:true});
 atomic(path.join(root,'luna-provisional-card-briefs.json'),data);
 return data;
}
module.exports={VERSION,build,save};

'use strict';
// Soft scouting objectives only; existing provider and independent proof gates remain.
const adaptive=require('./route-luna-adaptive-images.cjs'),guidance=require('./route-luna-gallery-motifs.cjs');
const VERSION='LUNA_GALLERY_FREE_PLAN_V1';
function plan(p,{expand=false,pictures=null}={}){
 if(p?.gallery_requirements===undefined)return null;
 const req=adaptive.checkedRequirements(p),sources=pictures?.gallery_research_sources||[],progress=adaptive.galleryProgress(p,pictures||{},sources);
 const missing=Math.max(progress.missing_cover?1:0,progress.missing_target_images);
 // Allow enough independent candidates to survive visual review. Not a
 // mandatory amount or a new request allowance. A complete target needs
 // no extra metadata merely to fill the buffer.
 return {policy:VERSION,requirement_sha256:req.requirement_sha256,target_images:progress.target_images,
  minimum_verified_images:req.minimum_verified_images,missing_target_images:progress.missing_target_images,
  gallery_progress:progress,
  metadata_target:missing,scout_buffer_target:missing?missing+(expand?2:5):0,
  crawler_buffer_target:missing?missing+2:0,
  motif_queries:[...new Set([...adaptive.researchProfile(p,sources).documented_areas.map(x=>x.query),...guidance.searchHints(p)])].slice(0,8),publication_allowed:false};
}
function tokens(s){return String(s||'').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim().split(' ').filter(x=>x.length>=3);}
const generic=new Set('photo photos image images picture pictures foto fotos bild bilder gallery galerie media file jpg jpeg png und der die das the and von vom with of bei view ansicht'.split(' '));
function motifScore(p,text){
 if(!p?.gallery_requirements)return 0;
 const req=plan(p);
 const identity=new Set(tokens([p.name,p.original_name,p.city,p.region,p.country_code,...(p.aliases||[])].join(' ')));
 const actual=new Set(tokens(text));
 // Never treat a generic locality or venue name as a particular motif.
 // A score is a preference only, never identity or license clearance.
 let score=0;
 for(const m of p.gallery_profile.motifs||[]){
  if(m.context_only||!req.motif_queries.includes(m.search_term))continue;
  const distinctive=[...new Set(tokens(m.subject_de+' '+m.search_term))].filter(x=>!identity.has(x)&&!generic.has(x));
  if(!distinctive.length)continue;
  const n=distinctive.filter(x=>actual.has(x)).length;
  score=Math.max(score,n?Math.min(1,n/distinctive.length):0);
 }
 return score;
}
module.exports={VERSION,plan,motifScore};

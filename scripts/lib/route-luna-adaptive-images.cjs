'use strict';
// Fail open for useful research, NEVER for license, identity or publisher proof.
// Historical dossiers retain the 3/2/1 rule. Versioned new campaigns use
// one independently checked cover and a separate soft target of 3–5.
const DEFAULT=3;
const crypto=require('node:crypto'),gallery=require('./route-luna-gallery-profile.cjs');
// L20.1c: immutable new gallery contract. Legacy functions below deliberately
// remain active for old dossiers and until the worker/proof migration (1d–i).
const REQUIREMENTS_VERSION='LUNA_GALLERY_REQUIREMENTS_V1';
const MINIMUM=1,MAXIMUM=5;
const digest=x=>crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex');
function requirementsEnabled(context={}){
  if(context.gallery_requirements_policy===undefined)return false;
  if(context.gallery_requirements_policy!==REQUIREMENTS_VERSION||context.gallery_profile_policy!==gallery.CURRENT_VERSION||!gallery.enabled(context))
    throw Error('Invalid immutable gallery requirements policy');
  return true;
}
function requirementsFor(place){
  const p=place?.gallery_profile;
  if(!p||p.policy!==gallery.CURRENT_VERSION||p.candidate_ref!==place.candidate_ref||p.experience_scope!==(place.experience_scope||'unknown')||p.hypothesis_only!==true||p.publication_allowed!==false)
    throw Error('Missing or mismatched candidate-bound gallery profile');
  const {profile_sha256,...body}=p;
  if(profile_sha256!==digest(body))throw Error('Gallery profile digest mismatch');
  const target=p.extent==='multi_area'&&p.confidence==='well_supported_hint'&&Number.isInteger(p.target_images)&&p.target_images>=DEFAULT&&p.target_images<=MAXIMUM&&Array.isArray(p.motifs)&&p.motifs.some(m=>m.evidence_url)?p.target_images:DEFAULT;
  const result={schema:1,policy:REQUIREMENTS_VERSION,candidate_ref:place.candidate_ref,profile_sha256,
    minimum_verified_images:MINIMUM,standard_photo_goal:DEFAULT,target_images:target,maximum_gallery_images:MAXIMUM,
    require_verified_cover:true,search_rounds_do_not_change_minimum:true,goal_is_not_release_gate:true,publication_allowed:false};
  return {...result,requirement_sha256:digest(result)};
}
function bindRequirements(place){return {...place,gallery_requirements:requirementsFor(place)};}
function checkedRequirements(place){
  const expected=requirementsFor(place);
  if(JSON.stringify(place.gallery_requirements)!==JSON.stringify(expected))throw Error('Gallery requirements mismatch');
  return expected;
}
function assertPool(pool){
  if(!requirementsEnabled(pool))return false;
  if(!Array.isArray(pool.candidates))throw Error('Gallery requirements need candidate pool');
  for(const p of pool.candidates)checkedRequirements(p);
  return true;
}
// Diagnostic only. Inputs must be independent evidence-proof results, not raw
// search candidates. A fulfilled gallery never establishes card publication.
// H4: deterministic current research profile, separate from the immutable
// discovery requirement and round checkpoint. Recompute from current
// named originals; a stale source cannot silently retain an enlarged goal.
// Only soft search objectives change, never minimum, cover or release proof.
function researchProfile(place,sources=[]){
  const req=checkedRequirements(place),e=require('./route-luna-image-recovery.cjs').galleryAreas(place,sources);
  const n=e.areas.length,conflict=e.compact.length>0&&n>=2;
  const target=conflict?req.target_images:e.compact.length?DEFAULT:n>=2?Math.max(req.target_images,n>=3?5:4):req.target_images;
  const reason=conflict?'conflicting_current_scope_evidence':e.compact.length?'documented_compact_venue':n>=2?'documented_distinct_visitor_areas':'discovery_baseline';
  const subject=x=>String(x).normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();
  const revision=digest([req.requirement_sha256,target,reason,e.areas.map(x=>subject(x.name)).sort()]);
  return {policy:'LUNA_GALLERY_RESEARCH_PROFILE_V1',candidate_ref:place.candidate_ref,discovery_requirement_sha256:req.requirement_sha256,
    discovery_target_images:req.target_images,target_images:target,reason,revision,
    documented_areas:e.areas,compact_evidence:e.compact,goal_is_not_release_gate:true,publication_allowed:false};
}
function galleryProgress(place,pictures={},sources=[]){
  const req=checkedRequirements(place),profile=researchProfile(place,sources),supported=Array.isArray(pictures.candidates_with_proof)?pictures.candidates_with_proof:[];
  const unique=new Set();let cover=false;
  for(const p of supported){
    if(!p?.id||!p.source_url)continue;
    const identity=p.image_sha1||p.source_url;unique.add(identity);
    if(p.cover_suitable===true&&pictures.cover_photo?.id===p.id&&pictures.cover_photo?.source_url===p.source_url)cover=true;
  }
  const count=unique.size;
  // Candidate counts are diagnostic only. Never promote raw metadata to proof.
  const rawCount=Number.isSafeInteger(pictures.media_candidates)&&pictures.media_candidates>=0?pictures.media_candidates:
    Array.isArray(pictures.photo_candidates)?pictures.photo_candidates.length+(Array.isArray(pictures.alternatives)?pictures.alternatives.length:0):count;
  return {minimum_verified_images:req.minimum_verified_images,target_images:profile.target_images,
    discovery_target_images:req.target_images,research_profile_revision:profile.revision,research_profile_reason:profile.reason,
    found_image_candidates:Math.max(rawCount,count),accepted_images:count,verified_cover_present:cover,gallery_minimum_met:count>=MINIMUM&&cover,
    gallery_target_met:count>=profile.target_images&&cover,missing_target_images:Math.max(0,profile.target_images-count),
    missing_cover:!cover,publication_allowed:false};
}
// L20.1d: a settled search is an accounting observation, not a way to
// purchase a lower gallery threshold. The existing final proof is migrated
// separately in 1h/i, together with the continuation and export gates.
function researchPolicy(row={},place={},context={}){
  if(!requirementsEnabled(context))return {...policy(row),target_images:policy(row).minimum_verified_images,round_independent:false};
  const req=checkedRequirements(place),saved=row.gallery_search_progress;
  if(row.place_ref!==place.candidate_ref)throw Error('Gallery search row identity mismatch');
  if(row.photo_search_policy!==undefined)throw Error('Legacy photo fallback cannot enter new gallery research');
  if(saved&&(saved.schema!==1||saved.policy!==REQUIREMENTS_VERSION||saved.candidate_ref!==req.candidate_ref||saved.requirement_sha256!==req.requirement_sha256||!Number.isSafeInteger(saved.settled_search_rounds)||saved.settled_search_rounds<0))throw Error('Invalid gallery search progress binding');
  return {minimum_verified_images:MINIMUM,standard_photo_goal:DEFAULT,target_images:req.target_images,search_rounds:saved?.settled_search_rounds||0,round_independent:true};
}
function recordResearch(row,place,context,settledRound){
  const current=researchPolicy(row,place,context);
  if(!current.round_independent)return record(row,current.search_rounds+1);
  if(!Number.isSafeInteger(settledRound)||settledRound<1||settledRound<current.search_rounds||settledRound>current.search_rounds+1)throw Error('Invalid settled gallery search round');
  const req=checkedRequirements(place);
  row.gallery_search_progress={schema:1,policy:REQUIREMENTS_VERSION,candidate_ref:req.candidate_ref,requirement_sha256:req.requirement_sha256,settled_search_rounds:settledRound};
  return row.gallery_search_progress;
}
function minimumAfter(searchRounds=0){
  const n=Number.isInteger(searchRounds)&&searchRounds>0?searchRounds:0;
  return n>=6?1:n>=3?2:DEFAULT;
}
function policy(row={}){
  const n=Number(row.photo_search_policy?.search_rounds||0);
  const demanded=minimumAfter(n);
  const persisted=Number(row.photo_search_policy?.minimum_verified_images);
  // A saved policy cannot relax requirements before the threshold has
  // actually been reached. The only authority is the durable round count.
  const minimum=Number.isInteger(persisted)?
    Math.max(demanded,persisted):demanded;
  return {minimum_verified_images:minimum,
    search_rounds:n,adaptive:minimum<DEFAULT,
    signed_off_by_human:false,standard_photo_goal:DEFAULT};
}
function record(row,searchRounds){
  if(!row||!Number.isInteger(searchRounds)||searchRounds<0)
    throw Error('Invalid photo-search progress');
  const previous=Number(row.photo_search_policy?.search_rounds||0);
  if(searchRounds<previous)throw Error('Photo-search checkpoint cannot decrease');
  const min=minimumAfter(searchRounds);
  row.photo_search_policy={schema:1,search_rounds:searchRounds,
    minimum_verified_images:min,standard_photo_goal:DEFAULT,
    relaxed_for_documented_research_attempts:min<DEFAULT,
    no_license_or_identity_waiver:true};
  return row.photo_search_policy;
}
// Export, queue and next-step diagnostics must NEVER silently restore the
// historical 3-photo requirement or trust an unlinked 1-photo proof. The
// immutable inspected proof can demand MORE photos than the recorded search
// fallback, but can never demand fewer than the documented search history.
function validRequirement(r,ref){
  if(!r||r.schema!==1||r.policy!==REQUIREMENTS_VERSION||r.candidate_ref!==ref||!ref||! /^[a-f0-9]{64}$/u.test(r.profile_sha256||'')||r.minimum_verified_images!==MINIMUM||r.standard_photo_goal!==DEFAULT||!Number.isInteger(r.target_images)||r.target_images<DEFAULT||r.target_images>MAXIMUM||r.maximum_gallery_images!==MAXIMUM||r.require_verified_cover!==true||r.search_rounds_do_not_change_minimum!==true||r.goal_is_not_release_gate!==true||r.publication_allowed!==false)return false;
  const {requirement_sha256,...body}=r;return requirement_sha256===digest(body);
}
function proofRequirement(row,proof,site=null){
  if(!requirementsEnabled(row))return null;
  const req=proof?.pictures?.gallery_requirement;
  if(!validRequirement(req,row.place_ref)||proof.place_ref!==row.place_ref||proof.pictures.minimum_required_verified_images!==MINIMUM||row.photo_search_policy!==undefined||site&&JSON.stringify(checkedRequirements(site))!==JSON.stringify(req))return null;
  return req;
}
function hasProofGallery(row,proof,site=null){
  const req=proofRequirement(row,proof,site);
  if(!req)return false;
  const pics=proof.pictures.candidates_with_proof,cover=proof.pictures.cover_photo;
  return Array.isArray(pics)&&!!cover&&cover.cover_suitable===true&&pics.some(x=>x.id===cover.id&&x.source_url===cover.source_url&&x.image_sha1===cover.image_sha1&&x.cover_suitable===true);
}
function requiredForProof(row={},proof=null){
  if(requirementsEnabled(row))return proofRequirement(row,proof)?MINIMUM:DEFAULT;
  const recorded=policy(row).minimum_verified_images;
  const claimed=Number(proof?.pictures?.minimum_required_verified_images);
  const inspected=Number.isInteger(claimed)&&claimed>=1&&claimed<=DEFAULT?
    claimed:DEFAULT;
  return Math.max(recorded,inspected);
}
// The export carries the same requirement that the evidence gate enforced.
// Legacy exports without a fallback certificate retain their original goal.
function exportRequirement(row,proof){
  if(requirementsEnabled(row)){
    const req=proofRequirement(row,proof);if(!req||!hasProofGallery(row,proof))throw Error('Missing bound gallery proof');
    const cover=proof.pictures.cover_photo,ordered=[cover,...proof.pictures.candidates_with_proof.filter(x=>x.id!==cover.id)].slice(0,MAXIMUM);
    return {schema:2,policy:REQUIREMENTS_VERSION,requirement:req,proof_digest:proof.proof_digest,
      files:ordered.map(x=>({file_page:x.source_url,file_sha1:x.image_sha1||null,license_url:x.license_url,cover:x.id===cover.id}))};
  }
  return {schema:1,search_rounds:policy(row).search_rounds,
    minimum_verified_images:requiredForProof(row,proof)};
}
function requiredForExport(card){
  const p=card?.evidence?.photo_requirement;
  if(p?.schema===2)return validExportRequirement(card)?MINIMUM:DEFAULT;
  if(p?.schema!==1||!Number.isInteger(p.search_rounds)||p.search_rounds<0||
     !Number.isInteger(p.minimum_verified_images)||
     p.minimum_verified_images<minimumAfter(p.search_rounds)||
     p.minimum_verified_images>DEFAULT)return DEFAULT;
  return p.minimum_verified_images;
}
function validExportRequirement(card){
  const r=card?.evidence?.photo_requirement,images=card?.images;
  if(r?.schema!==2||r.policy!==REQUIREMENTS_VERSION||!validRequirement(r.requirement,card.place_ref)||! /^[a-f0-9]{64}$/u.test(r.proof_digest||'')||r.proof_digest!==card.evidence.proof_digest||!Array.isArray(images)||images.length<MINIMUM||images.length>MAXIMUM||!Array.isArray(r.files)||r.files.length!==images.length)return false;
  const files=new Set(),hashes=new Set();let covers=0;
  for(let i=0;i<images.length;i++){
    const x=images[i],w=r.files[i];if(!x?.file_page||!x.license_url||files.has(x.file_page)||x.file_sha1&&hashes.has(x.file_sha1)||!w||w.file_page!==x.file_page||w.file_sha1!==(x.file_sha1||null)||w.license_url!==x.license_url||w.cover!==x.cover)return false;
    files.add(x.file_page);if(x.file_sha1)hashes.add(x.file_sha1);if(x.cover===true)covers++;
  }
  return covers===1&&images[0].cover===true;
}
function hasExportGallery(card,{requireCover=false}={}){
  if(card?.evidence?.photo_requirement?.schema===2)return validExportRequirement(card);
  const n=requiredForExport(card),gallery=card?.images;
  if(!Array.isArray(gallery)||gallery.length<n||
     new Set(gallery.map(x=>x?.file_page).filter(Boolean)).size<n)return false;
  // Adaptive galleries must actually contain their verified cover.
  return !(requireCover||n<DEFAULT)||gallery.some(x=>x?.cover===true&&x.file_page);
}
module.exports={DEFAULT,minimumAfter,policy,record,requiredForProof,
  exportRequirement,requiredForExport,hasExportGallery,REQUIREMENTS_VERSION,MINIMUM,MAXIMUM,
  requirementsEnabled,requirementsFor,bindRequirements,checkedRequirements,assertPool,galleryProgress,researchProfile,researchPolicy,recordResearch,validRequirement,proofRequirement,hasProofGallery,validExportRequirement};

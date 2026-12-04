'use strict';
// Evidence-backed automated catalog readiness. This is not a legal opinion,
// copyright warranty, human signoff or an instruction to publish automatically.
const crypto=require('node:crypto');
const {ACCEPTED_LICENSE_URLS}=require('./route-commons-media.cjs');
const sitePolicy=require('./route-luna-site-policy.cjs');
const imageCopy=require('./route-luna-image-led-copy.cjs');
const outside=require('./route-luna-licensed-media-import.cjs');
const flickr=require('./route-luna-openverse-flickr.cjs');
const geography=require('./route-luna-geographic-reconciliation.cjs');
const conflicts=require('./route-luna-conflict-policy.cjs');
const images=require('./route-luna-adaptive-images.cjs');
const VIEWS=new Set(['overview','interior','entrance','courtyard','detail','trail']);
const REPRESENTATIVE_COVER='LUNA_L25_REPRESENTATIVE_IDENTITY_VERIFIED_COVER_V1';
const provenance=require('./route-luna-source-provenance.cjs');
const {sourceEvidence}=require('./route-fact-review.cjs');
const VISIT_KINDS=new Set(['access','opening_hours','booking','price','admission_price','visit_duration']);
const AUTHORITY_DOMAINS=['tourismthailand.org','unesco.org','thailand.go.th'];
function nonempty(x){return typeof x==='string'&&x.trim().length>0;}
function commonsFile(x){
  try {const u=new URL(x);return u.protocol==='https:'&&
    u.hostname==='commons.wikimedia.org'&&u.pathname.startsWith('/wiki/File:');}
  catch {return false;}
}
function authoritativeSource(url){
  try{
    const u=new URL(url);
    if(u.protocol!=='https:'||u.username||u.password)return false;
    const host=u.hostname.toLowerCase();
    return host.endsWith('.go.th')||
    /(?:^|\.)(?:gov|gob|go|government)\.[a-z]{2,6}(?:\.[a-z]{2})?$/.test(host)||
    AUTHORITY_DOMAINS.some(x=>host===x||host.endsWith('.'+x));
  }catch{return false;}
}
function licenseClaim(photo){
  // L28.1: Flickr photos from the Openverse index record (new campaigns).
  // L29: Pixabay photos with the stored API licence record (new campaigns).
  if(photo&&photo.provider==='pixabay')
    return require('./route-luna-pixabay.cjs').eligible(photo)&&nonempty(photo.file_title)&&!photo.has_rights_warning&&
      photo.license_metadata_status==='plausible_license_metadata_needs_human_check'&&photo.width>=1000&&photo.height>=650;
  if(photo&&photo.provider===flickr.PROVIDER)
    return flickr.eligible(photo)&&nonempty(photo.file_title)&&!photo.has_rights_warning&&
      photo.license_metadata_status==='plausible_license_metadata_needs_human_check'&&
      photo.width>=1000&&photo.height>=650;
  if(!photo||!(commonsFile(photo.source_url)||outside.eligible(photo))||
     !nonempty(photo.file_title)||
     !nonempty(photo.license_url)||!nonempty(photo.license)||
     photo.has_rights_warning||
     photo.license_metadata_status!=='plausible_license_metadata_needs_human_check')
    return false;
  if(!ACCEPTED_LICENSE_URLS.has(photo.license_url))return false;
  if(!(outside.eligible(photo)?
      outside.safeHttps(photo.asset_url)&&outside.safeHttps(photo.preview_url):
      /^https:\/\/upload\.wikimedia\.org\//.test(photo.asset_url||'')&&
      /^https:\/\/(?:upload|thumb)\.wikimedia\.org\//.test(photo.preview_url||''))||
     !Number.isFinite(photo.width)||photo.width<1000||
     !Number.isFinite(photo.height)||photo.height<650)return false;
  const pd=/^https:\/\/creativecommons.org\/publicdomain\//.test(photo.license_url);
  return pd||nonempty(photo.author);
}
function completeView(photo,review){
  const view=review?.view;
  return review?.identity_likely===true&&review?.different_view===true&&
    VIEWS.has(view)&&licenseClaim(photo);
}
function distinctiveFeature(rev){return typeof rev?.cover_distinctive_feature==='string'&&rev.cover_distinctive_feature.trim().length>=3;}
function picturesWithEvidence(place,mediaReport,{site=null,sources=[]}={}){
  const pictures=[...(mediaReport?.photo_candidates||[]),
    ...(mediaReport?.alternatives||[])];
  const byId=new Map();
  for(const p of pictures)if(p?.id&&!byId.has(p.id))byId.set(p.id,p);
  const machineReviews=new Map();
  for(const v of place?.visual_recommendations||[])if(v?.id)machineReviews.set(v.id,v);
  const licenses=[],visualChecks=[],supported=[],unique=new Set(),views=new Set(),fileUrls=new Set();
  const newGallery=images.requirementsEnabled(place||{});
  for(const p of byId.values()){
    const lic=licenseClaim(p),rev=machineReviews.get(p.id);
    if(lic)licenses.push(p.id);
    if(rev&&typeof rev.identity_likely==='boolean')visualChecks.push(p.id);
    // A category label is not an image identity. Distinct angles of the same
    // courtyard are valid when Luna explicitly says the photos differ. Use the
    // Commons file identity/asset SHA, not the broad 'courtyard' label.
    const sourceIdentity=p.file_sha1||p.source_url;
    if(!completeView(p,rev)||unique.has(sourceIdentity)||newGallery&&fileUrls.has(p.source_url))continue;
    if(p.identity_status==='source_context_stale_pending_original'||p.context_review_key&&p.identity_status!=='source_context_requires_independent_visual_review')continue;
    if(p.identity_status==='source_context_requires_independent_visual_review'&&(!site||!require('./route-luna-image-recovery.cjs').bound(p,site,sources)||
       p.context_review_key&&rev.context_review_key!==p.context_review_key))continue;
    unique.add(sourceIdentity);fileUrls.add(p.source_url);views.add(rev.view);
    supported.push({id:p.id,source_url:p.source_url,asset_url:p.asset_url,
      preview_url:p.preview_url,file_title:p.file_title,
      author:p.author||null,attribution:p.attribution||p.author||null,
      license:p.license,license_url:p.license_url,
      checked_at:p.checked_at||null,image_sha1:p.file_sha1||null,
      view:rev.view,
      // L26.5: in open-evidence campaigns a cover needs a named visible distinctive feature.
      cover_suitable:rev.cover_suitable===true&&(place?.open_policy===undefined||distinctiveFeature(rev)),
      ...(place?.open_policy!==undefined&&distinctiveFeature(rev)?{cover_distinctive_feature:String(rev.cover_distinctive_feature).trim().slice(0,160)}:{}),
      model_explanation:rev.explanation||'',
      ...(p.provider===flickr.PROVIDER||p.provider==='pixabay'?{provider:p.provider,license_record:p.license_record}:{}),
      license_source:p.provider===flickr.PROVIDER?'openverse_index_record_of_flickr_licence':p.provider==='pixabay'?'pixabay_api_record_of_content_licence':outside.eligible(p)?
        'human_checked_original_file_and_license':'live_or_cached_commons_imageinfo_extmetadata',
      legal_rights_guaranteed:false});
  }
  // The visual reviewer assesses venue provenance and characteristic cover
  // value separately. An aquarium interior can beat an uninformative facade;
  // view labels are documentary metadata, not a reason to reject a hero.
  let hero=supported.find(p=>p.cover_suitable);
  // L25.4 (user decision): when no compelling cover exists, an identity-
  // verified, representative view of the place may be the cover. A detail,
  // sign or "other" crop never qualifies. Identity, license and rights gates
  // are unchanged; only the cover label is set, with its basis recorded.
  if(!hero&&place?.image_policy!==undefined){
    const order=['overview','courtyard','entrance','trail','interior'];
    const pick=supported.filter(p=>order.includes(p.view)&&(place?.open_policy===undefined||p.cover_distinctive_feature)).sort((a,b)=>order.indexOf(a.view)-order.indexOf(b.view))[0];
    if(pick){pick.cover_suitable=true;pick.cover_basis=REPRESENTATIVE_COVER;hero=pick;}
  }
  return {raw_candidate_count:pictures.length,licenses,visualChecks,
    supported,hero,distinct_views:[...views]};
}
const DATED_KINDS=new Set([...VISIT_KINDS,'seasonality','restrictions','booking','event_date','performance_schedule']);
function datedFuture(value,now=Date.now()){
  const year=new Date(now).getUTCFullYear();
  return (String(value||'').match(/\b(?:19|20)\d{2}\b/gu)||[]).some(y=>Number(y)>=year);
}
// L24.6 (new campaigns): temporal validity of a practical fact instead of a
// blanket "any current or future year" exclusion. The current published
// season or tariff ("Saison 2026", "Preisliste 2026") is the current fact;
// a period lying only in coming years is an announcement (unchanged L22
// rule); a period lying only in past years is outdated unless it states a
// continuing validity ("seit 2019", "ab 2024"). One-off event dates keep the
// L22 rule unchanged.
const EVENT_KINDS=new Set(['event_date','performance_schedule']);
function temporalValidity(value,kind,now=Date.now()){
  const year=new Date(now).getUTCFullYear(),text=String(value||'');
  const years=(text.match(/\b(?:19|20)\d{2}\b/gu)||[]).map(Number);
  if(!years.length)return 'timeless';
  if(EVENT_KINDS.has(kind))return datedFuture(text,now)?'dated_announcement':'event_reference';
  if(years.every(y=>y>year))return 'future_announcement';
  if(years.some(y=>y===year)||Math.min(...years)<year&&Math.max(...years)>year)return 'current_period';
  const since=new Set([...text.matchAll(/\b(?:seit|since|ab|from)\s+(?:\S+\s+){0,2}?((?:19|20)\d{2})\b/giu)].map(m=>Number(m[1])));
  return years.every(y=>since.has(y))?'continuing_since':'past_period';
}
const TEMPORALLY_VALID=new Set(['timeless','current_period','continuing_since','event_reference']);
const ABSENCE=/(?:nicht\s+(?:angegeben|genannt|ersichtlich|enthalten|aufgeführt|beschrieben)|keine\s+(?:angabe|angaben|information|informationen)\s+(?:zu|über|vorhanden)|not\s+(?:stated|specified|given|mentioned|listed)|no\s+information\s+(?:on|about|is))/iu;
// L21.9 (new campaigns): near-identical repeats of one practical fact from
// several extraction passes are shown once (first, i.e. earliest, kept).
function dedupeVisit(facts){
  const words=v=>new Set(String(v||'').toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu,' ').split(' ').filter(w=>w.length>=3&&!['laut','stadt','stadtseite','website','seite','gemäß','angegeben'].includes(w)));
  const kept=[];
  for(const f of facts){
    if(VISIT_KINDS.has(f.kind)){
      const a=words(f.value);
      const nums=v=>(String(v||'').match(/\d+(?:[.,:]\d+)?/gu)||[]).sort().join('|');
      if(kept.some(k=>{if(k.kind!==f.kind||nums(k.value)!==nums(f.value))return false;const b=words(k.value);let n=0;for(const w of a)if(b.has(w))n++;return a.size&&b.size&&n/Math.min(a.size,b.size)>=0.75;}))continue;
    }
    kept.push(f);
  }
  return kept;
}
function validFact(f,{now=Date.now(),namedOriginalSources=[],site=null,generic=false,resilient=false}={}){
  if(!f||f.review_status==='skeptic_rejected'||!nonempty(f.fact_id)||
     !nonempty(f.kind)||!nonempty(f.value)||!nonempty(f.source_url)||
     !nonempty(f.evidence_id)||!nonempty(f.supporting_quote)||
     !/^[a-f0-9]{64}$/i.test(f.page_sha256||''))return false;
  // Official publishers are preferred for changing operations (fees/hours).
  // Static identity, background and descriptive claims may use other real,
  // retrieved HTTPS sources, never a generated or uncited assertion.
  const matchingOriginals=namedOriginalSources.filter(r=>
    r.source_url===f.source_url&&sitePolicy.titleRelevant(r,site||{})&&
    /^[a-f0-9]{64}$/i.test(r.page_sha256||''));
  // A title-matched travel article is NOT evidence of an operator's current
  // price, hours, entrance or bookings. Publisher provenance is separate.
  // L21.9 (new campaigns): a statement that information is MISSING is not
  // a visitor fact ("Ticketpreis ist nicht angegeben").
  if(generic&&VISIT_KINDS.has(f.kind)&&ABSENCE.test(String(f.value)))return false;
  // L22 (new campaigns): practical facts tied to a coming year ("ab Mai 2027")
  // age quickly; they stay in the evidence archive but never on the card.
  if(generic&&DATED_KINDS.has(f.kind)&&(resilient?!TEMPORALLY_VALID.has(temporalValidity(f.value,f.kind,now)):datedFuture(f.value,now)))return false;
  if(VISIT_KINDS.has(f.kind)&&
    !(site?provenance.operationalEligible(f.source_url,site,namedOriginalSources,{pageSha256:f.page_sha256,generic}):
      authoritativeSource(f.source_url)))return false;
  try{
    const u=new URL(f.source_url);
    if(u.protocol!=='https:'||u.username||u.password||!u.hostname.includes('.'))
      return false;
  }catch{return false;}
  const date=Date.parse(f.checked_at||'');
  if(!Number.isFinite(date)||date>now)return false;
  // A real repeat fetch of the identical page hash confirms the unchanged
  // text, not a new human/AI audit. Keep the fact's original date intact.
  const latest=Math.max(date,...matchingOriginals
    .filter(r=>r.page_sha256===f.page_sha256&&
      (r.evidence||[]).some(e=>e.id===f.evidence_id&&e.snippet?.includes(f.supporting_quote)))
    .map(r=>Date.parse(r.last_checked_at||''))
    .filter(t=>Number.isFinite(t)&&t<=now));
  const age=now-latest;
  return age>=0&&age<=(VISIT_KINDS.has(f.kind)?21:90)*86400000;
}
function inspect(place,mediaReport=null,{now=Date.now(),evidence=[],site=null,sources=[],sourceSearch={}}={}){
  const pictures=picturesWithEvidence(place,mediaReport,{site:site||place,sources});
  const facts=place?.ai_audit?.facts_after_skeptic||[];
  // The bounded model input is not the evidence archive. A previously
  // audited fact may still refer to a valid original excerpt that is no
  // longer among the first 24 model-input items. Recover only its exact
  // source URL + content hash + validated excerpt ID, without another call.
  const key=(id,url,hash)=>JSON.stringify([id,url,hash]);
  const verifiedEvidence=new Map(evidence.map(e=>[key(e.evidence_id,e.source_url,e.page_sha256),e]));
  const placeRef=site?.candidate_ref||place?.place_ref;
  const needed=new Set(facts.map(x=>key(x.evidence_id,x.source_url,x.page_sha256)));
  if(placeRef)for(const record of sources){
    for(const e of sourceEvidence(record,placeRef)){
      const k=key(e.id,e.source_url,record.page_sha256);
      if(needed.has(k)&&!verifiedEvidence.has(k))
        verifiedEvidence.set(k,{evidence_id:e.id,source_url:e.source_url,
          page_sha256:record.page_sha256,checked_at:e.checked_at,snippet:e.snippet,
          historical_event_reference:record.historical_event_risk===true});
    }
  }
  const sourceFacts=facts.filter(f=>{
    if(!validFact(f,{now,namedOriginalSources:sources,site:site||place,generic:provenance.genericEnabled(place),resilient:place?.resilience_policy!==undefined}))return false;
    // Once a newer version of the same page is present, the old quotation
    // is only archival; it must not assert a current fact.
    if(sources.some(s=>s.source_url===f.source_url)&&
       !sources.some(s=>s.source_url===f.source_url&&s.page_sha256===f.page_sha256))return false;
    const original=verifiedEvidence.get(key(f.evidence_id,f.source_url,f.page_sha256));
    if(original?.historical_event_reference&&VISIT_KINDS.has(f.kind))return false;
    return original?.source_url===f.source_url&&
      original?.page_sha256===f.page_sha256&&
      typeof original?.snippet==='string'&&
      original.snippet.includes(f.supporting_quote)&&
      Number.isFinite(Date.parse(original.checked_at||''));
  });
  const original=place?.extraction?.facts||[];
  const proposalIds=new Set(original.map(x=>x.fact_id));
  const proposed0=sourceFacts.filter(f=>proposalIds.has(f.fact_id)),proposed=provenance.genericEnabled(place)?dedupeVisit(proposed0):proposed0;
  const audit=place?.ai_audit;
  // A dispute of ONE claim may not invalidate unrelated evidence or a
  // genuinely useful guide. Facts already rejected by the skeptic stay out.
  const resolved=conflicts.resolve({audit,facts:proposed,
    copy:place?.extraction?.proposed_copy});
  const accepted=resolved.facts;
  const criticalConflict=resolved.critical||geography.geoConflict(place);
  // Reject only true identity/safety contradictions or an actually unsuitable
  // destination. Other disputes are contained within their evidence field.
  const auditClear=Boolean(audit&&Array.isArray(audit.contradictions)&&
    Array.isArray(audit.rejected_fact_ids)&&
    !criticalConflict&&audit.recommendation!=='reject_candidate');
  const copy=resolved.cleaned_copy;
  // A disputed optional tip must not veto an otherwise meaningful guide.
  const copyComplete=nonempty(copy?.summary_de)&&
    nonempty(copy?.description_de)&&typeof copy?.tip_de==='string';
  const sourcePages=Number(place?.sources?.fetched_pages||0)+
    Number(place?.source_augmentation?.fetched_pages||0);
  const validVisitor=accepted.some(f=>VISIT_KINDS.has(f.kind));
  const cover=Boolean(pictures.hero);
  const newGallery=images.requirementsEnabled(place);
  const galleryRequirement=newGallery?images.checkedRequirements(site):null;
  if(galleryRequirement&&galleryRequirement.candidate_ref!==place.place_ref)throw Error('Gallery proof candidate mismatch');
  const requiredImages=galleryRequirement?galleryRequirement.minimum_verified_images:images.policy(place).minimum_verified_images;
  const blockers=[];
  if(pictures.supported.length<requiredImages)blockers.push('need_'+requiredImages+'_distinct_luna_matched_commons_photos_with_original_license_metadata');
  if(!cover)blockers.push('need_luna_confirmed_characteristic_venue_cover_photo');
  // ONE individually supported fact is enough for source-backed copy.
  // A visitor fact is OPTIONAL. Zero sourced facts is also allowed through
  // the separate image-led route with a second Luna editorial audit.
  if(accepted.length<1&&!resolved.price_guidance&&!resolved.opening_hours_guidance)
    blockers.push('no_single_grounded_source_claim_use_image_led_route');
  if(!auditClear)blockers.push(criticalConflict?
    (place?.image_research_v2===true&&geography.locationProofGap(place)&&!geography.geoConflict(place)?'missing_geographic_identity_evidence_needs_review':'critical_place_identity_or_safety_contradiction_needs_review'):
    'luna_fact_audit_missing_or_place_genuinely_unsuitable');
  if(!copyComplete)blockers.push('german_copy_incomplete');
  const fullSourceReady=blockers.length===0;
  const photoBased=sitePolicy.eligibleForImageLed(site,place,sources,{
    pictures:{visually_plausible_with_license_record:pictures.supported.length,
      cover_photo:pictures.hero,
      required_images:requiredImages}},{rounds:sourceSearch.rounds||0});
  const sourceQuality=sitePolicy.sourceAssessment(sources,site||place);
  const editedPhotoCopy=place?.editorial_content_tier==='image_led'&&
    place?.image_led_copy_approved===true&&Boolean(place?.image_led_audit)&&
    imageCopy.safeCopy(copy);
  const imageLedReady=Boolean(photoBased.allowed&&editedPhotoCopy&&
    !criticalConflict&&copyComplete&&imageCopy.safeCopy(copy)&&
    audit?.recommendation!=='reject_candidate');
  const ready=fullSourceReady||imageLedReady;
  const readinessTier=fullSourceReady?'source_verified':
    imageLedReady?'image_led':'not_ready';
  const geographicOriginal=place?.geographic_reconciliation?.original_region?
    {...(site||{}),region:place.geographic_reconciliation.original_region}:site;
  const citedGeography=geography.validReview(
    place?.geographic_reconciliation,geographicOriginal)?
    place.geographic_reconciliation:null;
  const digest=crypto.createHash('sha256').update(JSON.stringify({
    site:place?.place_ref,readinessTier,
    cited_geo:citedGeography?[citedGeography.corrected_region,
      citedGeography.original_pages.map(p=>[p.url,p.page_sha256])]:null,
    site_profile:site?sitePolicy.classify(site).type:null,
    identity_sources:sources.filter(x=>site&&sitePolicy.titleRelevant(x,site))
      .map(x=>[x.source_url,x.page_sha256]),
    images:pictures.supported.map(p=>[p.source_url,p.license_url,p.view,p.image_sha1]),
    ...(galleryRequirement?{gallery_requirement:galleryRequirement,cover: pictures.hero?[pictures.hero.id,pictures.hero.source_url,pictures.hero.image_sha1]:null}:{}),
    sources:accepted.map(f=>[f.fact_id,f.page_sha256,f.checked_at]),
    copy,conflict_resolution:{issues:resolved.field_conflicts,
      ...(resolved.editorial_choices.length?{editorial_choices:resolved.editorial_choices}:{}),
      excluded:resolved.excluded_fact_count,range:resolved.price_guidance,
      opening_window:resolved.opening_hours_guidance},
    audit: {contradictions:audit?.contradictions,rejected:audit?.rejected_fact_ids}
  })).digest('hex');
  // H8: a separate context identity for the exact non-image inputs that
  // can support editorial text. Do not change the existing full proof or
  // human bundle digest. Any changed original, factual choice or venue
  // identity conservatively invalidates editorial reuse.
  const editorialStable=x=>Array.isArray(x)?x.map(editorialStable):x&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().filter(k=>!['checked_at','last_checked_at','content_changed_at'].includes(k)).map(k=>[k,editorialStable(x[k])])):x;
  const editorial_context_digest=galleryRequirement&&ready?crypto.createHash('sha256').update(JSON.stringify(editorialStable({
    policy:'LUNA_EDITORIAL_CONTEXT_V1',place_ref:place.place_ref,tier:readinessTier,
    site:site?{ref:site.candidate_ref,name:site.name,original_name:site.original_name,aliases:site.aliases,city:site.city,region:site.region,country:site.country_code,latitude:site.latitude,longitude:site.longitude,category:site.primary_category,experience:site.experience,scope:site.experience_scope}:null,
    original_versions:sources.map(x=>[x.source_url,x.page_sha256]).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b))),
    geography:citedGeography,criticalConflict,copy,accepted:accepted.map(editorialStable).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b))),
    resolved:{issues:resolved.field_conflicts,choices:resolved.editorial_choices,unresolved:resolved.unresolved_fields,excluded:resolved.excluded_fact_count,price:resolved.price_guidance,hours:resolved.opening_hours_guidance},
    audit,image_led_audit:place?.image_led_audit,image_led_copy_approved:place?.image_led_copy_approved,
    gallery_requirement:galleryRequirement
  }))).digest('hex'):null;
  // Diagnostic profile deliberately outside both evidence digests. A
  // relevance hint cannot approve, invalidate or rewrite actual evidence.
  const visitorProfile=sitePolicy.visitorProfileEnabled(place)?(()=>{
    if(site?.candidate_ref!==place.place_ref)throw Error('Visitor profile proof candidate mismatch');
    return sitePolicy.visitorInformationProfile(site,sources);
  })():null;
  // L22 (new campaigns): card-level rules and the place's own website, both
  // outside every evidence digest (presentation only, never approval).
  const cardRules=provenance.genericEnabled(place);
  const officialSite=cardRules&&site?provenance.officialWebsite(site,sources):null;
  return {schema:2,place_ref:place?.place_ref||null,
    ...(cardRules?{card_content_rules:true,...(officialSite?{official_website:officialSite}:{})}:{}),
    ...(visitorProfile?{visitor_information_profile:visitorProfile,visitor_field_assessment:sitePolicy.visitorFieldAssessment(site,visitorProfile,resolved,sources,{now,proposed,generic:provenance.genericEnabled(place)})}:{}),
    ...(editorial_context_digest?{editorial_context_digest}:{}),
    pictures:{minimum_required_verified_images:requiredImages,
      adaptive_photo_goal:requiredImages<images.DEFAULT,
      ...(galleryRequirement?{gallery_requirement:galleryRequirement,gallery_progress:images.galleryProgress(site,{media_candidates:pictures.raw_candidate_count,candidates_with_proof:pictures.supported,cover_photo:pictures.hero},sources)}:{}),
      media_candidates:pictures.raw_candidate_count,
      commons_license_declarations:pictures.licenses.length,
      inspected_by_luna:pictures.visualChecks.length,
      visually_plausible_with_license_record:pictures.supported.length,
      distinct_views:pictures.distinct_views,
      cover_photo:pictures.hero||null,
      candidates_with_proof:pictures.supported},
    visitor_safe_copy:copy,
    conflict_resolution:{field_conflicts:resolved.field_conflicts,
      editorial_choices:resolved.editorial_choices,
      unresolved_fields:resolved.unresolved_fields,
      excluded_fact_count:resolved.excluded_fact_count,
      critical_identity_or_safety_conflict:criticalConflict,
      other_evidence_preserved:true},
    visitor_information:{original_pages_fetched:sourcePages,
      price_guidance:resolved.price_guidance,
      opening_hours_guidance:resolved.opening_hours_guidance,
      opening_hours_unresolved:resolved.opening_hours_unresolved,
      source_evidence_present:accepted.length>0||
        Boolean(resolved.price_guidance||resolved.opening_hours_guidance),
      facts_proposed:original.length,
      facts_retained_by_luna_audit:accepted.length,
      facts_independently_verified:0,
      current_authoritative_fact_count:accepted.length,
      current_visitor_fact_count:accepted.filter(f=>VISIT_KINDS.has(f.kind)).length,
      accepted_fact_proofs:accepted.map(f=>({fact_id:f.fact_id,kind:f.kind,value:f.value,scope:f.scope,
        source_url:f.source_url,checked_at:f.checked_at,page_sha256:f.page_sha256,
        supporting_quote:f.supporting_quote}))},
    german_copy_complete:copyComplete,
    automated_evidence_gate_ready:ready,
    automatic_card_ready:ready,
    card_tier:readinessTier,
    visitor_operations_status:imageLedReady?
      'UNKNOWN_NOT_CLAIMED_OR_ASSUMED_FREE':'evidence_dependent',
    image_led_eligibility:photoBased,
    location_assessment:citedGeography?{
      province_from_primary_source:citedGeography.corrected_region,
      original_region_correction_preserved:true,
      map_pin_coordinates_independently_verified:false,
      original_pages:citedGeography.original_pages.map(x=>({
        url:x.url,page_sha256:x.page_sha256,checked_at:x.checked_at})),
      human_review_required:true
    }:null,
    source_quality:{named_original_pages:sourceQuality.name_matched_pages,
      pages_downloaded:sourceQuality.readable_pages,
      operational_excerpt_hints_not_verified:sourceQuality.visit_excerpt_hints,
      current_explicitly_supported_operational_facts:accepted.filter(f=>VISIT_KINDS.has(f.kind)).length,
      source_search_rounds:sourceSearch.rounds||0,
      unknown_operating_conditions_are_not_free_or_unrestricted:true},
    full_source_blockers:blockers,
    machine_release_policy:'documentary_evidence_checked_v4_optional_visitor_facts_not_legal_warranty',
    human_editorial_signoff:false,
    published:false,proof_digest:digest,blockers:ready?[]:blockers};
}
module.exports={REPRESENTATIVE_COVER,datedFuture,temporalValidity,licenseClaim,commonsFile,authoritativeSource,validFact,picturesWithEvidence,inspect};

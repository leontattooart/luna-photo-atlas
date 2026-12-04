'use strict';
// Free, bounded geographic reconciliation from FRESH primary-source pages.
// Never changes an immutable paid candidate, map pin or publishes a location.
// Known source hints are leads only, not authority until downloaded & matched.
const fs=require('node:fs'),path=require('node:path');
const {atomic,read}=require('../route-area-review.cjs');
const {safeFetch,cleanUrl}=require('./route-source-research.cjs');
const {pinnedFetch}=require('./route-public-https.cjs');
const source=require('./route-area-source-fetch.cjs');
const sourceCache=require('./route-luna-source-cache.cjs');
const FILE='luna-geographic-reconciliation.json';
const VERIFIED_TH_LEADS=[
  {name:'Erawan Museum',country_code:'TH',lat:13.6229,lon:100.5877,
    province:'Samut Prakan',city:'Mueang Samut Prakan',
    thai_name:'พิพิธภัณฑ์ช้างเอราวัณ',
    verified_urls:[
      'https://www.tourismthailand.org/Attraction/erawan-museum',
      'https://erawanmuseum.com/'
    ]}
];
function geoConflict(row){
  const audit=row?.ai_audit;
  if(Array.isArray(audit?.structured_conflicts)&&audit.structured_conflicts.length===(audit.contradictions||[]).length)
    return audit.structured_conflicts.some(x=>x.geographic===true);
  const contradictions=audit?.contradictions||[];
  // A ticket-price disagreement that merely MENTIONS Bangkok is not
  // geographic evidence. Require actual location terms or two conflicting
  // province names; preserve the known Bangkok/Samut Prakan correction route.
  return contradictions.some(x=>{
    const message=String(x);
    return /(?:province|provinz|จังหวัด|region|geograph|location|map pin|coordinates|coordinates mismatch|wrong place|falscher ort|ortsverwechslung|lage falsch)/iu.test(message)||
      /(?:Bangkok.{0,100}Samut.?Prakan|Samut.?Prakan.{0,100}Bangkok)/iu.test(message);
  });
}
// An explicit missing location witness is different from a positive
// mismatch. Both retain the identity gate until independently reviewed.
function locationProofGap(row){
 const audit=row?.ai_audit;
 if(!Array.isArray(audit?.structured_conflicts)||audit.structured_conflicts.length!==(audit.contradictions||[]).length)return false;
 return audit.structured_conflicts.some((x,i)=>{
  if(x.topic!=='place_identity_or_safety'||x.geographic===true||x.description!==audit.contradictions[i])return false;
  const text=String(x.description||'');
  const absent=/(?:not (?:established|confirmed|supported|verified|documented|provided|supplied|proven)|cannot be (?:independently )?(?:confirmed|verified)|\b(?:no|missing|insufficient|lack of)\b|nicht (?:belegt|bestätigt|nachgewiesen)|fehlend|keine?)/iu.test(text);
  const geography=/(?:\b(?:region|province|address|location|geographic|coordinates|map.pin|postal code)\b|adresse|standort|lage|koordinaten|provinz|geograf)/iu.test(text);
  const mismatch=/(?:wrong (?:place|venue|province|address|location|coordinates)|different (?:place|venue|province|country)|location mismatch|falscher ort|falsche (?:adresse|provinz|koordinaten)|abweichend|stattdessen)/iu.test(text);
  return absent&&geography&&!mismatch;
 });
}
// An independent reviewer may clear a previous missing-location objection
// only after examining a current, venue-attributable exact original quote.
// This is NOT a map-pin or visitor-entrance confirmation. A location
// claim must have passed both existing extract and skeptic stages.
function locationWitness(p,audit,extraction,evidence,records){
 const policy=require('./route-luna-site-policy.cjs');
 const proposals=new Set((extraction?.facts||[]).map(x=>x.fact_id));
 const rejected=new Set(audit?.rejected_fact_ids||[]);
 const hasLocation=quote=>/(?:\b(?:located|situated|address|postal code|municipality|district|province|region|country|anschrift|adresse|gemeinde|landkreis|liegt|gelegen|standort|befindet sich|ortsteil)\b|\b\d{4,6}\s+\p{L}|จังหวัด|อำเภอ|ตำบล|所在地|住所|市区町村)/iu.test(quote);
 return (audit?.facts_after_skeptic||[]).some(f=>{
  if(f.kind!=='identity'||!proposals.has(f.fact_id)||rejected.has(f.fact_id)||f.review_status==='skeptic_rejected'||
     !f.supporting_quote||!hasLocation(f.supporting_quote))return false;
  const e=(evidence||[]).find(x=>x.evidence_id===f.evidence_id&&x.source_url===f.source_url&&x.page_sha256===f.page_sha256&&x.context_region!=='ancillary_page_text'&&
    !x.historical_event_reference&&typeof x.snippet==='string'&&x.snippet.includes(f.supporting_quote));
  return Boolean(e&&(records||[]).some(r=>r.source_url===e.source_url&&r.page_sha256===e.page_sha256&&sourceCache.supportedRecord(r)&&policy.titleRelevant(r,p)));
 });
}
function preserveLocationGap(p,previous,next,extraction,evidence,records){
 if(!locationProofGap({ai_audit:previous})||locationProofGap({ai_audit:next})||
    locationWitness(p,next,extraction,evidence,records))return next;
 // The old specific objection stays until actual new positive evidence has
 // passed an independent audit. A new copy or generic source is not proof.
 const old=(previous.structured_conflicts||[]).filter(x=>locationProofGap({ai_audit:{contradictions:[x.description],structured_conflicts:[x]}}));
 const descriptions=[...(next.contradictions||[])],typed=Array.isArray(next.structured_conflicts)&&next.structured_conflicts.length===descriptions.length?
   [...next.structured_conflicts]:null;
 // If legacy conflict classification is unavailable, preserve the original
 // audit rather than silently dropping a material objection.
 if(!typed||typed.some(x=>!x.topic))return previous;
 for(const x of old)if(!descriptions.includes(x.description)){descriptions.push(x.description);typed.push(x);}
 return {...next,contradictions:descriptions,structured_conflicts:typed,publication_allowed:false};
}
function locationQuestion(p){
 return 'Welche ausdrücklich genannte Gemeinde, Anschrift oder administrative Lage belegt die Identität und Lage von '+String(p.name||p.original_name||'diesem Ort')+' im vorgesehenen Zielgebiet und Land? Gesucht: offizielle Anreise-, Kontakt- oder Ortsseite, nicht allgemeine Öffnungszeiten.';
}
function trustedLead(place){
  return VERIFIED_TH_LEADS.find(x=>
    place?.name===x.name&&place?.country_code===x.country_code&&
    Math.abs(place.latitude-x.lat)<0.03&&
    Math.abs(place.longitude-x.lon)<0.03&&
    String(place.region||'').toLowerCase()!==x.province.toLowerCase())||null;
}
function officialHost(url,lead){
  const actual=cleanUrl(url);
  if(!actual)return false;
  const current=new URL(actual);
  const host=current.hostname.replace(/^www\./iu,'').toLowerCase();
  const pathNow=current.pathname.replace(/\/+$/u,'').toLowerCase()||'/';
  return lead.verified_urls.some(x=>{
    const expected=new URL(x);
    return expected.hostname.replace(/^www\./iu,'').toLowerCase()===host&&
      (expected.pathname.replace(/\/+$/u,'').toLowerCase()||'/')===pathNow;
  });
}
function locationAddressCandidate(text,provinceIndex){
  // Province in a senator biography or unrelated footer is not the venue address.
  const before=text.slice(Math.max(0,provinceIndex-230),provinceIndex);
  const tail=before.slice(-150);
  const street=/99\s*\/\s*9\b/u.test(tail);
  const label=/(?:\b(?:address|location)\s*[:：-]|ที่อยู่\s*[:：]?|ที่ตั้ง\s*[:：]?)/iu.test(tail);
  const venue=/erawan\s*(?:elephant\s*)?museum|พิพิธภัณฑ์ช้างเอราวัณ/iu.test(before);
  const locality=/\b(?:moo|district|mueang|bang\s*mueang)\b|หมู่|ตำบล|อำเภอ/iu.test(tail);
  return (street||label)&&(venue||street||label&&locality);
}
function inspectOfficialPage(page,place,lead){
  if(!page||!officialHost(page.url,lead)||
     !/^[a-f0-9]{64}$/iu.test(page.sha256||''))return null;
  const text=String(page.text||'');
  if(!/erawan\s*(?:elephant\s*)?museum|พิพิธภัณฑ์ช้างเอราวัณ/iu.test(text))return null;
  const selected=[...text.matchAll(/Samut\s*Prakan|สมุทรปราการ/giu)]
    .find(m=>locationAddressCandidate(text,m.index));
  if(!selected)return null;
  const start=Math.max(0,selected.index-190);
  const quote=text.slice(start,Math.min(text.length,selected.index+selected[0].length+95))
    .replace(/\s+/gu,' ').trim();
  return {url:page.url,page_sha256:page.sha256,
    location_quote:quote.slice(0,320),
    evidence_kind:'venue_address_not_other_province_mention',
    source_type:/tourismthailand\.org$/iu.test(new URL(page.url).hostname)?
      'national_tourism_authority':'named_venue_operator',
    checked_at:new Date().toISOString()};
}
function validReview(review,place){
  const lead=trustedLead(place);
  if(!lead||review?.schema!==1||
     review?.status!=='official_province_reconciled'||
     review.place_ref!==place.candidate_ref||
     review.country_code!==place.country_code||
     review.original_region!==place.region||
     review.corrected_region!==lead.province||
     review.corrected_city!==lead.city||
     review.lat!==place.latitude||review.lon!==place.longitude||
     !Array.isArray(review.original_pages)||!review.original_pages.length||
     !review.original_pages.some(x=>officialHost(x.url,lead)&&
       /^[a-f0-9]{64}$/iu.test(x.page_sha256||'')&&
       /Samut\s*Prakan|สมุทรปราการ/iu.test(x.location_quote||'')&&
       [...String(x.location_quote||'').matchAll(/Samut\s*Prakan|สมุทรปราการ/giu)]
         .some(m=>locationAddressCandidate(x.location_quote,m.index))))return false;
  return true;
}
// Location provenance is separate from operating facts. Only an exact, stored
// original-page hash may cross into the next independent skeptic request.
function identityEvidence(review,originalPlace,sourceRecords=[]){
  if(!validReview(review,originalPlace))return [];
  return review.original_pages.filter(page=>
    sourceRecords.some(record=>sourceCache.supportedRecord(record)&&
      record.source_url===page.url&&
      record?.page_sha256===page.page_sha256))
    .slice(0,2).map(page=>({
      type:'geographic_place_identity',schema:1,
      place_ref:originalPlace.candidate_ref,venue_name:originalPlace.name,
      source_url:page.url,page_sha256:page.page_sha256,
      checked_at:page.checked_at,
      exact_location_quote:page.location_quote,
      research_package_region:review.original_region,
      claimed_verified_province:review.corrected_region,
      disputed_field:'administrative_province',
      coordinates_independently_verified:false,
      independent_skeptic_confirmation_required:true,
      publication_allowed:false
    }));
}
function effectivePlace(place,row){
  return validReview(row?.geographic_reconciliation,place)?
    {...place,region:row.geographic_reconciliation.corrected_region,
      city:row.geographic_reconciliation.corrected_city}:place;
}
async function reconcile(root,dir,place,row,{fetchPage=safeFetch}={}){
  if(!geoConflict(row)||!trustedLead(place))
    return {status:'not_eligible_for_official_reconciliation'};
  const lead=trustedLead(place),file=path.join(dir,FILE);
  let prior=null;
  try{if(fs.existsSync(file))prior=read(file);}catch{/* Never trust damaged geographic evidence */}
  // Reuse a province correction only together with the original-page
  // dossier that was durably written beside it. A bare JSON review alone
  // is insufficient and must never silently replace a missing fetched page.
  let persisted=[];
  try{
    const extra=read(path.join(dir,'luna-extra-sources.json'));
    persisted=Array.isArray(extra.records)?extra.records:[];
  }catch{/* re-fetch if offline dossier is missing or damaged */}
  if(validReview(prior,place)&&identityEvidence(prior,place,persisted).length){
    row.geographic_reconciliation=prior;
    return {status:'official_province_reconciled',reused:true};
  }
  const seen=[],errors=[];
  for(const url of lead.verified_urls.slice(0,2)){
    try{
      const memory=require('./route-luna-place-search-memory.cjs');
      const saved=await require('./route-luna-source-preflight.cjs').original(root,place,url,async (beforeRedirect,robotCache)=>{
        const page=await fetchPage(url,{robotCache,
          fetchImpl:pinnedFetch,includeRawHtml:false,beforeRedirect});
        const geo_review=inspectOfficialPage(page,place,lead);
        const record=source.sourceRecord(page,{
          place_ref:place.candidate_ref,name:place.name,country_code:place.country_code},
          'official_geo_original_fetched',geo_review?.checked_at||new Date().toISOString(),{semantic:true});
        return {record,geo_review};
      });
      const fetched=memory.recordOf(saved);
      // If an earlier phase fetched this page, use exact retained passages
      // instead of downloading it again. Never stitch unrelated quotes or
      // pretend a cached read is a fresh check.
      let record=saved.geo_review;
      if(!record&&fetched)for(const text of [fetched.identity_excerpt,...(fetched.evidence||[]).map(x=>x.snippet)]){
        if(!text)continue;
        const found=inspectOfficialPage({url:fetched.source_url,sha256:fetched.page_sha256,text},place,lead);
        if(found){record={...found,checked_at:fetched.checked_at};break;}
      }
      if(!record||!fetched){errors.push('no_exact_place_and_province_match:'+url);continue;}
      // Source dossier is only a new fetched page. Do not replace historic
      // research, claims, original candidate identity or payment ledgers.
      const extraFile=path.join(dir,'luna-extra-sources.json');
      const extra=fs.existsSync(extraFile)?read(extraFile):{
        schema:1,records:[],attempted_urls:[],rounds:[]};
      if(!extra.records.some(x=>x.source_url===fetched.source_url&&
         x.page_sha256===fetched.page_sha256)){
        extra.records.push(fetched);atomic(extraFile,extra);
      }
      seen.push(record); // Accepted only after provenance is durably stored.
    }catch(error){
      errors.push(String(error?.message||error).slice(0,150));
    }
  }
  const result=seen.length?{
    schema:1,status:'official_province_reconciled',
    place_ref:place.candidate_ref,country_code:place.country_code,
    original_city:place.city||null,original_region:place.region,
    corrected_region:lead.province,corrected_city:lead.city,
    lat:place.latitude,lon:place.longitude,original_pages:seen,
    original_paid_candidate_unchanged:true,
    coordinates_not_reverified_by_page:true,
    legal_and_human_review_still_required:true,
    publication_allowed:false,checked_at:new Date().toISOString()
  }:{
    schema:1,status:'needs_bounded_official_location_search',
    place_ref:place.candidate_ref,country_code:place.country_code,
    original_region:place.region,
    errors:errors.slice(0,3),publication_allowed:false,
    paid_searches_automatically_authorized:0
  };
  atomic(file,result);
  if(validReview(result,place))row.geographic_reconciliation=result;
  return {status:result.status,original_pages:seen.length,
    error_count:errors.length};
}
module.exports={FILE,geoConflict,locationProofGap,locationWitness,preserveLocationGap,locationQuestion,trustedLead,inspectOfficialPage,
  validReview,identityEvidence,effectivePlace,reconcile};

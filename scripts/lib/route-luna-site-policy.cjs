'use strict';
// Venue-aware source policy: "unknown" is NOT "free", "always open" or
// "not published". Source gaps remain explicit. Creativity is allowed only
// for clearly editorial/atmospheric writing, never invented visitor facts.
const preferredSites=require('./route-luna-preferred-source-sites.cjs');
const VISITOR_FIELDS=new Set(['opening_hours','admission_price','access','booking',
  'price','visit_duration','restrictions']);
const OPERATED_KEYS=['operator','fee','charge','ticket','access:conditional',
  'opening_hours','website:ticket','booking','reservation'];
function hasOperatorMetadata(tags={}){
  return OPERATED_KEYS.some(k=>tags[k]!==undefined&&tags[k]!==null&&
    String(tags[k]).trim()!=='');
}
function classify(place={}){
  place=place||{};
  const t=place.source_tags||{};
  const override=place.editorial_content_profile;
  if(override&&['managed','cultural','nature','unknown'].includes(override))
    return {type:override,reason:'explicit_editorial_classification'};
  const operated=hasOperatorMetadata(t);
  const sub=place.experience?.sub||place.category_review?.sub;
  const main=place.experience?.main||place.category_review?.main;
  const primary=place.primary_category;
  // Exact schema/OSM values, not words from the attraction name.
  if(['museum','zoo','theme_park','aquarium','gallery'].includes(t.tourism)||
     ['museum','gallery','zoo','aquarium','theme_park','water_park'].includes(sub)||
     main==='museums_art'||primary==='arts_museums'||operated&&t.fee==='yes'||
     t.leisure==='nature_reserve'&&operated)
    return {type:'managed',reason:'structured_operator_style_venue'};
  if(['waterfall','viewpoint','peak','spring','beach'].includes(t.natural)||
     t.tourism==='viewpoint'||['waterfall','viewpoint','mountain','beach','forest','lake','cave'].includes(sub)||
     ['nature','viewpoints','coast'].includes(main)||primary==='nature_viewpoints')
    return {type:operated?'managed':'nature',reason:'structured_geographic_natural_place'};
  if(t.amenity==='place_of_worship'||t.historic==='ruins'||
     main==='culture'||primary==='temples_spiritual'||
     ['temple','religious','ruins','historic','heritage','monument'].includes(sub))
    return {type:'cultural',reason:'structured_cultural_heritage'};
  return {type:'unknown',reason:'no_reliable_structured_kind_detected'};
}
function normalizeSourceText(s){
  return String(s||'').toLowerCase().normalize('NFKC')
    .replace(/[^\p{L}\p{N}]+/gu,' ').trim();
}
function titleRelevant(source,place){
  if(require('./route-luna-source-identity-review.cjs').valid(source,place))return true;
  const title=normalizeSourceText(source?.title),
    name=normalizeSourceText(place?.name),
    local=normalizeSourceText(place?.original_name);
  const aliases=[name,local,...(Array.isArray(place?.aliases)?place.aliases.map(normalizeSourceText):[])]
    .filter(x=>x.length>=3);
  const short=x=>x.split(' ').filter(w=>w.length>2&&
    !['wat','the','chiang','mai','temple','museum','market','street','center','centre'].includes(w));
  if(aliases.some(x=>(x.length>=6?title.includes(x):title.split(' ').includes(x))||(short(x).length>=2&&
    short(x).every(w=>title.split(' ').includes(w)))))return true;
  // The old preflight treated an operator page titled "Information" as a
  // missing original source. Only accept a separately fetched original
  // page excerpt when both the venue name and URL specificity are grounded.
  const excerpt=normalizeSourceText(source?.identity_excerpt).slice(0,2400);
  const titleOrBody=aliases.some(x=>(x.length>=6?excerpt.includes(x):excerpt.split(' ').includes(x))||
    (short(x).length>=2&&short(x).every(w=>excerpt.split(' ').includes(w))));
  // Later original passages must not disappear merely because the first
  // 2,400 characters lack the name. Require an exact multiword alias in
  // a real excerpt; late mention alone never approves a generic index.
  const laterNamed=(source?.evidence||[]).some(e=>e?.source_url===source.source_url&&e.context_region!=='ancillary_page_text'&&
    typeof e.snippet==='string'&&aliases.some(x=>x.length>=6&&x.includes(' ')&&
      (' '+normalizeSourceText(e.snippet)+' ').includes(' '+x+' ')));
  if(!titleOrBody&&!laterNamed)return false;
  let url;
  try{url=new URL(source.source_url);}catch{return false;}
  if(url.protocol!=='https:')return false;
  const location=normalizeSourceText(decodeURIComponent(url.pathname));
  const domain=normalizeSourceText(url.hostname.replace(/^www\./,''));
  const siteSpecific=aliases.some(x=>{
    const important=short(x).filter(w=>w.length>=4);
    return important.length>=1&&(
      important.every(w=>location.includes(w))||
      important.every(w=>domain.includes(w)));
  });
  // Explicit attraction/venue pages with a locally named body can pass
  // even when the CMS emits a generic HTML title or a numeric slug.
  // Exact curated operator URL plus a name in retrieved text supports
  // generic visitor-page titles and slugs without inventing identity.
  if(preferredSites.isNamedOperatorUrl(source.source_url,place))return true;
  if(!titleOrBody&&!siteSpecific)return false;
  const venuePath=/\/(?:attraction|venue|museum|places|place|visit|what-to-do|experiences)\//iu
    .test(url.pathname);
  const genericIndex=/\/(?:articles|top-\d+|travel-guide|things-to-do|province|index\.php\/welcome\/tourism)\b/iu
    .test(url.pathname);
  return !genericIndex&&(siteSpecific||venuePath);
}
// Regex hints are not verified facts: count only context-rich operational
// snippets that a Luna fact audit could then inspect.
function plausibleVisitExcerpt(field,text){
  const s=String(text||'').replace(/\s+/gu,' ').trim();
  if(s.length<12)return false;
  if(/(?:จำนวนผู้เข้าชม|page views?|visitor count|number of views)/iu.test(s))return false;
  if(['admission_price','price'].includes(field))
    return /(?:ticket|fee|admission|entry|eintritt|ticketpreis|gebühr|besuchspreis|ค่าเข้า|ค่าเข้าชม|บัตรเข้าชม|เข้าชม)/iu.test(s)&&
      /(?:\b\d+(?:[.,]\d+)?\s*(?:baht|thb|บาท|eur|euro|usd|€|\$)\b|\d+(?:[.,]\d+)?\s*€|ฟรี|free\s+entry|no\s+admission\s+fee|eintritt\s+frei|kostenloser\s+eintritt)/iu.test(s);
  if(field==='opening_hours')
    return /(?:opening|hours|daily|open|öffnungszeit|geöffnet|öffnen|schließt|täglich|เวลาเปิด|เปิดทุกวัน|เวลาทำการ)/iu.test(s)&&
      /(?:\b\d{1,2}[:.]\d{2}\b|\b\d{1,2}\s*[-–]\s*\d{1,2}\s*uhr\b|24\s*hours|all\s*day|täglich|ทุกวัน)/iu.test(s);
  if(field==='access')
    return /(?:how\s+to\s+(?:reach|get)|public\s+entrance|visitor\s+entrance|accessible\s+via|besuchereingang|zugang|anreise|barrierefrei|eingang|ทางเข้า|การเดินทาง|เส้นทาง)/iu.test(s)&&
      !/(?:page\s+view|จำนวนผู้เข้าชม)/iu.test(s);
  if(field==='booking')return /\b(?:reservation|required\s+booking|book\s+online)\b|buchung|reservierung|voranmeldung|vorverkauf|จองล่วงหน้า/iu.test(s);
  return false;
}
const sourceFailure=require('./route-source-failure.cjs').classify;
function sourcePriority(url,site={}){
  // URL reputation is a RANKING heuristic, never publisher verification.
  // Every accepted statement still needs exact original-place attribution.
  let host;
  try{
    const u=new URL(url);if(u.protocol!=='https:')return 9;
    host=u.hostname.toLowerCase().replace(/^www\./u,'');
  }catch{return 9;}
  if(host==='tourismthailand.org'||host.endsWith('.tourismthailand.org')||
     host==='thailand.go.th'||host.endsWith('.go.th'))
    return 0;
  // Reproducible preferred-source registry: correct .com tourism portal,
  // verified municipality/operator candidates first and Wikipedia for
  // background ONLY. This ranking is never an identity or fact approval.
  const catalogPriority=preferredSites.priority(url,site);
  const explicit=[site.official_url,site.operator_url,site.official_website,
    site.source_tags?.website,site.source_tags?.['operator:website']];
  if(explicit.some(x=>{
    try{
      const u=new URL(x);
      return u.protocol==='https:'&&
        u.hostname.toLowerCase().replace(/^www\./u,'')===host;
    }catch{return false;}
  }))return 0;
  if(catalogPriority!==null)return catalogPriority;
  return 3;
}
function searchPriority(url,site={},{base=sourcePriority(url,site),learningOptions}={}){
 // Learned signals are small ordering adjustments, NOT permission or a
 // publisher authority score. An exact failed URL is tried later if needed.
 const learned=require('./route-luna-source-observations.cjs').disposition(site,url,learningOptions);
 return base+(learned==='negative'?4:learned==='positive'?-.25:0);
}
function sourceAssessment(sources=[],site={}){
  const readable=sources.filter(s=>s?.page_sha256&&s?.source_url);
  const nameMatched=readable.filter(s=>titleRelevant(s,site));
  const visitorHints=[];
  for(const src of nameMatched)for(const e of src.evidence||[]){
    // In new Luna records only explicit machine-readable publisher fields
    // are typed before the model sees them. Unclassified prose stays intact.
    if(src.source_context_mode==='semantic'?
       VISITOR_FIELDS.has(e.field)&&e.source_representation==='schema_org_jsonld_unverified':
       plausibleVisitExcerpt(e.field,e.snippet))
      visitorHints.push({source_url:src.source_url,field:e.field,snippet:e.snippet});
  }
  const domains=[...new Set(readable.map(s=>{try{return new URL(s.source_url).hostname;}catch{return 'unknown';}}))];
  return {readable_pages:readable.length,name_matched_pages:nameMatched.length,
    visit_excerpt_hints:visitorHints.length,
    visit_fields:[...new Set(visitorHints.map(e=>e.field))],
    source_domains:domains,original_venue_evidence_available:nameMatched.length>0};
}
function independentNaturalGeometry(site={}){
  if(classify(site).type!=='nature'||!Number.isFinite(site.latitude)||
     !Number.isFinite(site.longitude)||Math.abs(site.latitude)>90||
     Math.abs(site.longitude)>180)return false;
  const m=/^osm:(node|way|relation)\/(\d+)$/.exec(String(site.candidate_ref||''));
  if(!m)return false;
  // The locator must originate from the same primary OpenStreetMap feature.
  // An arbitrary user/model tag and a coordinate alone are never proof.
  const address='https://www.openstreetmap.org/'+m[1]+'/'+m[2];
  if(site.source_url!==address)return false;
  const tags=site.source_tags||{};
  return ['waterfall','viewpoint','peak','spring','beach'].includes(tags.natural)||
    tags.tourism==='viewpoint';
}
function eligibleForImageLed(site,place,sources,proof,sourceSearch={}){
  const kind=classify(site);
  const triage=sourceAssessment(sources,site);
  const required=Math.max(1,Math.min(3,Number(proof?.pictures?.required_images)||3));
  const reviewed=(proof?.pictures?.visually_plausible_with_license_record||0)>=required&&
    Boolean(proof?.pictures?.cover_photo);
  const validCoordinates=Number.isFinite(site?.latitude)&&Number.isFinite(site?.longitude)&&
    Math.abs(site.latitude)<=90&&Math.abs(site.longitude)<=180;
  const searchRounds=Number(sourceSearch?.rounds||0);
  // For genuinely unmanaged natural places, an explicit OSM natural/viewpoint
  // feature with three photographed and reviewed views can establish the
  // identity even when no attraction operator publishes opening hours.
  const tags=site?.source_tags||{};
  const validatedNaturalGeometry=independentNaturalGeometry(site);
  // An absent schedule is not a reason to PAY for a web search:
  // a named, already fetched identity page or a mapped natural landmark
  // is enough to offer a strictly photographic, zero-operations guide.
  // Do not claim "free", "24/7", or "no restrictions" from missing data.
  const informationGapDocumented=searchRounds>=1||
    triage.original_venue_evidence_available||validatedNaturalGeometry;
  const minimumIdentity=triage.original_venue_evidence_available||
    validatedNaturalGeometry;
  // A managed attraction may also have a photograph-only description:
  // nothing in that card claims or infers its current visitor operations.
  const permissive=['nature','cultural','managed','unknown'].includes(kind.type);
  return {allowed:permissive&&reviewed&&validCoordinates&&minimumIdentity&&
      informationGapDocumented,
    profile:kind.type,identity_pages:triage.name_matched_pages,
    source_search_rounds:searchRounds,source_status:triage.visit_excerpt_hints?
      'some_visitor_hints_unconfirmed':'operational_information_not_established',
    missing_operational_information_is_not_proof_of_free_access:true,
    blockers:[
      ...(!permissive?['unsupported_content_type']:[]),
      ...(!reviewed?['verified_'+required+'_photo_goal_and_cover_required']:[]),
      ...(!validCoordinates?['coordinates_missing']:[]),
      ...(!minimumIdentity?['named_original_identity_page_missing']:[]),
      ...(!informationGapDocumented?['source_gap_not_sufficiently_researched']:[])
    ]};
}
// L20.2b: contextual relevance only; not a new fact/release gate. No
// provider calls, even for an unknown venue. Applicability needs accepted
// scoped evidence (L20.2c); a category/tag/typed hint never establishes N/A.
const VISITOR_PROFILE_VERSION='LUNA_VISITOR_INFORMATION_PROFILE_V1';
const PROFILE_FIELDS=Object.freeze(['access','opening_hours','admission','booking',
  'visit_duration','dress_code','restrictions','minimum_spend','performance_schedule','event_date','contact_phone']);
const PROFILE_TAGS=Object.freeze({
  access:['access','access:conditional','wheelchair','entrance','foot','opening_hours:access'],
  opening_hours:['opening_hours','opening_hours:conditional','seasonal'],
  admission:['fee','fee:conditional','charge','ticket','website:ticket'],
  booking:['booking','reservation','website:ticket'],
  visit_duration:['duration','visit_duration'],dress_code:['dress_code'],
  restrictions:['restriction','restrictions','access:conditional','seasonal','hazard'],
  minimum_spend:['minimum_spend'],performance_schedule:['performance_schedule'],
  event_date:['start_date','end_date','event_date'],contact_phone:['phone','contact:phone']
});
function canonicalVisitorField(field){
  const k=['price','admission_price'].includes(field)?'admission':field;
  return PROFILE_FIELDS.includes(k)?k:null;
}
function visitorProfileEnabled(context={}){
  if(context.visitor_profile_policy===undefined)return false;
  if(context.visitor_profile_policy!==VISITOR_PROFILE_VERSION)
    throw Error('Invalid immutable visitor information profile policy');
  return true;
}
// A persisted row is bound to the exact campaign version. Only a genuinely
// new row can acquire the marker via bindVisitorProfilePolicy.
function assertVisitorRowPolicy(row,pool){
  if(!row||visitorProfileEnabled(row)!==visitorProfileEnabled(pool))
    throw Error('Invalid immutable visitor information profile row policy mismatch');
  return visitorProfileEnabled(pool);
}
function bindVisitorProfilePolicy(row,pool){
  const enabled=visitorProfileEnabled(pool);
  if(row.visitor_profile_policy!==undefined&&row.visitor_profile_policy!==pool.visitor_profile_policy)
    throw Error('Visitor information profile row policy mismatch');
  if(enabled)row.visitor_profile_policy=VISITOR_PROFILE_VERSION;
  // L21.9: the generic source-authority marker follows the same immutable binding.
  if(row.source_authority_policy!==undefined&&row.source_authority_policy!==pool.source_authority_policy)
    throw Error('Source authority row policy mismatch');
  if(enabled&&pool.source_authority_policy!==undefined)row.source_authority_policy=pool.source_authority_policy;
  // L24: the resilience marker follows the same immutable binding.
  if(row.resilience_policy!==undefined&&row.resilience_policy!==pool.resilience_policy)
    throw Error('Resilience row policy mismatch');
  if(enabled&&pool.resilience_policy!==undefined)row.resilience_policy=pool.resilience_policy;
  // L25: the image identity marker follows the same immutable binding.
  if(row.image_policy!==undefined&&row.image_policy!==pool.image_policy)
    throw Error('Image identity row policy mismatch');
  if(enabled&&pool.image_policy!==undefined)row.image_policy=pool.image_policy;
  // L26: the open evidence marker follows the same immutable binding.
  if(row.open_policy!==undefined&&row.open_policy!==pool.open_policy)
    throw Error('Open evidence row policy mismatch');
  if(enabled&&pool.open_policy!==undefined)row.open_policy=pool.open_policy;
  // L28: the Openverse search marker follows the same immutable binding.
  if(row.openverse_policy!==undefined&&row.openverse_policy!==pool.openverse_policy)
    throw Error('Openverse search row policy mismatch');
  if(enabled&&pool.openverse_policy!==undefined)row.openverse_policy=pool.openverse_policy;
  // L29: the photo mirror marker follows the same immutable binding.
  if(row.photo_mirror_policy!==undefined&&row.photo_mirror_policy!==pool.photo_mirror_policy)
    throw Error('Photo mirror row policy mismatch');
  if(enabled&&pool.photo_mirror_policy!==undefined)row.photo_mirror_policy=pool.photo_mirror_policy;
  return enabled;
}
function visitorInformationProfile(place,records=[]){
  if(typeof place?.candidate_ref!=='string'||!place.candidate_ref)throw Error('Visitor profile requires candidate identity');
  const kind=classify(place),tags=place.source_tags||{},scope=place.experience_scope||'unknown';
  const sub=place.experience?.sub||place.category_review?.sub||'';
  const fields=Object.fromEntries(PROFILE_FIELDS.map(k=>[k,{relevance:'uncertain',reasons:[],original_hints:[]}]));
  const weight={uncertain:0,optional:1,useful:2,essential:3};
  function mark(k,relevance,reason){
    const f=fields[k];
    if(weight[relevance]>weight[f.relevance])f.relevance=relevance;
    if(!f.reasons.includes(reason))f.reasons.push(reason);
  }
  function useful(keys,reason){for(const k of keys)mark(k,'useful',reason);}
  // Category and scope are only ordering hints, never mandatory fields.
  mark('access','useful','visit_access_context');
  mark('contact_phone','optional','optional_contact_information');
  if(kind.type==='managed')useful(['opening_hours','admission','booking','visit_duration'],'managed_venue_hint');
  if(kind.type==='cultural')useful(['opening_hours','admission','restrictions'],'cultural_venue_hint');
  if(kind.type==='nature'){
    useful(['restrictions','visit_duration'],'natural_place_visit_context');
    // Keep hours and prices UNCERTAIN, not irrelevant or free.
  }
  if(tags.amenity==='place_of_worship'||['temple','religious'].includes(sub))
    useful(['dress_code','restrictions'],'worship_venue_hint');
  if(tags.leisure==='park'||tags.leisure==='nature_reserve'||['park','garden','botanical_garden'].includes(sub))
    useful(['opening_hours','restrictions','visit_duration'],'park_visit_context');
  if(['multi_stop_route','seasonal_event'].includes(scope))useful(['booking','visit_duration','restrictions'],'experience_scope_hint');
  if(scope==='seasonal_event'||['festival','event','performance','show'].includes(sub))
    useful(['event_date','performance_schedule','opening_hours','admission'],'scheduled_experience_hint');
  if(scope==='multi_stop_route')useful(['admission','opening_hours'],'route_component_operations_may_differ');
  if(place.editorial_safety_research_authorized===true)
    mark('access','essential','existing_explicit_safety_research_authorization');
  for(const [field,keys] of Object.entries(PROFILE_TAGS))
    for(const k of keys)if(typeof tags[k]==='string'&&tags[k].trim()||typeof tags[k]==='boolean'||Number.isFinite(tags[k]))
      mark(field,'useful','structured_tag:'+k);
  // Only actual current named original records supply additional hints.
  // Ambiguous simultaneous source versions are not treated as current.
  const cache=require('./route-luna-source-cache.cjs'),versions=new Map();
  const valid=(Array.isArray(records)?records:[]).filter(r=>cache.supportedRecord(r));
  for(const r of valid){
    const key=cache.canonical(r.source_url);
    if(!versions.has(key))versions.set(key,new Set());
    versions.get(key).add(r.page_sha256);
  }
  for(const r of valid){
    if(versions.get(cache.canonical(r.source_url)).size!==1||r.historical_event_risk===true||!titleRelevant(r,place))continue;
    for(const e of r.evidence){
      const k=canonicalVisitorField(e.field);
      if(!k||e.context_region==='ancillary_page_text')continue;
      if(r.source_context_mode==='semantic'?
        e.source_representation!=='schema_org_jsonld_unverified':
        !plausibleVisitExcerpt(e.field,e.snippet))continue;
      mark(k,'useful','current_named_original_field_hint');
      const hint={source_url:r.source_url,page_sha256:r.page_sha256,field:k,unverified_hint:true};
      if(!fields[k].original_hints.some(x=>x.source_url===hint.source_url&&x.page_sha256===hint.page_sha256))
        fields[k].original_hints.push(hint);
    }
  }
  for(const f of Object.values(fields)){
    f.reasons.sort();
    f.original_hints.sort((a,b)=>a.source_url.localeCompare(b.source_url)||a.page_sha256.localeCompare(b.page_sha256));
    f.original_hints=f.original_hints.slice(0,3);
  }
  const body={schema:1,policy:VISITOR_PROFILE_VERSION,candidate_ref:place.candidate_ref,
    venue_type:kind.type,venue_type_reason:kind.reason,experience_scope:scope,fields,
    relevance_is_not_fact_proof:true,missing_is_not_not_applicable:true,
    adds_required_fields:false,authorizes_paid_request:false,publication_allowed:false};
  return {...body,revision:require('node:crypto').createHash('sha256').update(JSON.stringify(body)).digest('hex')};
}
// L20.2c: project only currently evidence-checked visitor facts. Never
// treat raw tags, old reports, a named lead or editorial text as a fact.
const CHECKED_VISITOR_KINDS=new Set(['access','opening_hours','admission_price','price','booking','visit_duration']);
function visitorFieldAssessment(place,profile,resolved,records=[],{now=Date.now(),proposed=[],generic=false}={}){
  if(profile?.policy!==VISITOR_PROFILE_VERSION||profile.candidate_ref!==place?.candidate_ref)
    throw Error('Visitor field assessment candidate mismatch');
  const cache=require('./route-luna-source-cache.cjs'),provenance=require('./route-luna-source-provenance.cjs');
  const valid=records.filter(r=>cache.supportedRecord(r)),versions=new Map();
  for(const r of valid){
    const k=cache.canonical(r.source_url);
    if(!versions.has(k))versions.set(k,new Set());
    versions.get(k).add(r.page_sha256);
  }
  const exact=f=>{
    if(!f?.fact_id||!f.source_url||!f.supporting_quote||typeof f.value!=='string'||
       !CHECKED_VISITOR_KINDS.has(f.kind)||f.review_status==='skeptic_rejected')return false;
    const k=cache.canonical(f.source_url);
    if(!k||versions.get(k)?.size!==1||!versions.get(k).has(f.page_sha256))return false;
    const matches=valid.filter(r=>r.source_url===f.source_url&&r.page_sha256===f.page_sha256&&r.historical_event_risk!==true&&
      provenance.operationalEligible(r.source_url,place,valid,{pageSha256:r.page_sha256,generic})&&
      r.evidence.some(e=>e.context_region!=='ancillary_page_text'&&e.id===f.evidence_id&&e.snippet.includes(f.supporting_quote)));
    if(!matches.length)return false;
    const checked=Date.parse(f.checked_at||'');
    if(!Number.isFinite(checked)||checked>now)return false;
    const latest=Math.max(checked,...matches.map(r=>Date.parse(r.last_checked_at||'')).filter(t=>Number.isFinite(t)&&t<=now));
    return now-latest<=21*86400000;
  };
  const accepted=(resolved.facts||[]).filter(exact);
  const known=new Map(proposed.filter(exact).map(f=>[f.fact_id,f]));
  const conflicts=new Set((resolved.unresolved_fields||[]).map(canonicalVisitorField).filter(Boolean));
  if(resolved.opening_hours_unresolved?.length)conflicts.add('opening_hours');
  const summary=f=>({fact_id:f.fact_id,kind:f.kind,value:f.value,scope:f.scope||null,
    source_url:f.source_url,page_sha256:f.page_sha256,supporting_quote:f.supporting_quote});
  const sorted=a=>a.sort((x,y)=>JSON.stringify(x).localeCompare(JSON.stringify(y)));
  const guidanceFor=(field,g,kind)=>{
    if(g?.kind!==kind||!Array.isArray(g.source_proofs)||g.source_proofs.length<2)return null;
    const refs=g.source_proofs.map(p=>known.get(p.fact_id));
    if(refs.some((f,i)=>!f||canonicalVisitorField(f.kind)!==field||f.source_url!==g.source_proofs[i].source_url||
      f.page_sha256!==g.source_proofs[i].page_sha256||f.supporting_quote!==g.source_proofs[i].supporting_quote))return null;
    return {kind,value:g.value,scope:g.scope||null,source_proofs:sorted(refs.map(summary)),
      ...(g.currency?{currency:g.currency}:{}),...(g.covered_scopes?{covered_scopes:g.covered_scopes}:{}),
      not_exact_or_guaranteed:true};
  };
  const guidance={admission:guidanceFor('admission',resolved.price_guidance,'price_range'),
    opening_hours:guidanceFor('opening_hours',resolved.opening_hours_guidance,'opening_hours_overlap')};
  // Conservative, explicit, whole-venue absence of a *fixed timetable*.
  // Free admission, no booking required, or 24/7 are positive facts, not N/A.
  // No semantic guess from category or arbitrary prose, and no scoped
  // seasonal/component assertion generalized to the whole place.
  const noTimetable=/^(?:no fixed (?:opening hours|opening times|opening timetable)|keine festen öffnungszeiten|kein fester öffnungszeitplan)[.!]?$/iu;
  const absentSchedule=f=>place.experience_scope==='fixed_venue'&&['general','venue'].includes(f.scope)&&
    noTimetable.test(f.value.trim())&&noTimetable.test(f.supporting_quote.trim());
  const fields={};
  for(const k of PROFILE_FIELDS){
    const entries=accepted.filter(f=>canonicalVisitorField(f.kind)===k);
    const facts=sorted(entries.map(summary));
    const guide=guidance[k]||null,conflict=conflicts.has(k);
    const notApplicable=k==='opening_hours'&&!conflict&&!guide&&!resolved.critical&&entries.length>0&&entries.every(absentSchedule);
    const state=guide?'qualified_guidance':conflict?'conflict_unresolved':
      notApplicable?'evidenced_not_applicable':facts.length?'verified':'unknown';
    fields[k]={relevance:notApplicable?'evidenced_not_applicable':
      (facts.length||guide||conflict)&&profile.fields[k].relevance!=='essential'?'useful':profile.fields[k].relevance,
      evidence_state:state,conflicting_sources:conflict,facts,guidance:guide,
      original_hint_count:profile.fields[k].original_hints.length,
      requires_new_paid_research:false};
  }
  const body={schema:1,policy:VISITOR_PROFILE_VERSION,candidate_ref:place.candidate_ref,
    profile_revision:profile.revision,fields,diagnostic_only:true,adds_required_fields:false,
    authorizes_paid_request:false,publication_allowed:false};
  return {...body,revision:require('node:crypto').createHash('sha256').update(JSON.stringify(body)).digest('hex')};
}
function fieldAssessmentFromProof(proof){
  const a=proof?.visitor_field_assessment,p=proof?.visitor_information_profile;
  if(!a||!p||a.policy!==VISITOR_PROFILE_VERSION||p.policy!==VISITOR_PROFILE_VERSION||
     a.candidate_ref!==proof.place_ref||p.candidate_ref!==proof.place_ref||a.profile_revision!==p.revision||
     a.diagnostic_only!==true||a.authorizes_paid_request!==false||a.publication_allowed!==false||
     !PROFILE_FIELDS.every(k=>a.fields?.[k]&&['verified','qualified_guidance','unknown','conflict_unresolved','evidenced_not_applicable'].includes(a.fields[k].evidence_state)))return null;
  const {revision,...body}=a;
  if(revision!==require('node:crypto').createHash('sha256').update(JSON.stringify(body)).digest('hex'))return null;
  return a;
}
function visitorFieldSummary(proof){
  const a=fieldAssessmentFromProof(proof);
  if(!a)return null;
  const statuses=Object.fromEntries(PROFILE_FIELDS.map(k=>[k,a.fields[k].evidence_state]));
  const relevance=Object.fromEntries(PROFILE_FIELDS.map(k=>[k,a.fields[k].relevance]));
  return {schema:2,policy:a.policy,candidate_ref:a.candidate_ref,assessment_revision:a.revision,
    field_status:statuses,field_relevance:relevance,
    unknown_fields:PROFILE_FIELDS.filter(k=>statuses[k]==='unknown'),
    relevant_unconfirmed_fields:PROFILE_FIELDS.filter(k=>['essential','useful'].includes(relevance[k])&&['unknown','conflict_unresolved'].includes(statuses[k])),
    qualified_guidance_fields:PROFILE_FIELDS.filter(k=>statuses[k]==='qualified_guidance'),
    conflict_fields:PROFILE_FIELDS.filter(k=>a.fields[k].conflicting_sources),
    not_applicable_fields:PROFILE_FIELDS.filter(k=>statuses[k]==='evidenced_not_applicable'),
    unknown_is_not_free_or_unrestricted:true,diagnostic_only:true,publication_allowed:false};
}
module.exports={sourcePriority,searchPriority,classify,independentNaturalGeometry,titleRelevant,plausibleVisitExcerpt,sourceFailure,
  sourceAssessment,eligibleForImageLed,VISITOR_FIELDS,VISITOR_PROFILE_VERSION,PROFILE_FIELDS,canonicalVisitorField,visitorProfileEnabled,assertVisitorRowPolicy,bindVisitorProfilePolicy,visitorInformationProfile,visitorFieldAssessment,fieldAssessmentFromProof,visitorFieldSummary};

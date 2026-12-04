'use strict';
// Final-selection-only research backlog; offline task generation.
// Query suggestions are NOT checked sources, images, prices or bookings.
const {candidateResearchBrief}=require('./route-paid-experiences.cjs');
const {cleanUrl}=require('./route-source-research.cjs');
function clean(v,max=130){return String(v||'').replace(/[\x00-\x1f\x7f]/g,' ')
  .replace(/\s+/g,' ').trim().slice(0,max);}
const UNKNOWN=/^(?:unbekannt|unknown|not known|n\/a|none|unspecified|kein ort|ไม่ทราบ)$/iu;
function usableLocation(value){const v=clean(value);return v&&!UNKNOWN.test(v)?v:'';}
function lookupLocation(p,country){
  const city=usableLocation(p.city),region=usableLocation(p.region);
  return [city,region,country==='TH'?'Thailand':country].filter(Boolean)
    .filter((v,i,a)=>a.findIndex(x=>x.toLowerCase()===v.toLowerCase())===i)
    .join(', ');
}
function candidateLinks(p){
  const raw=[
    ...(Array.isArray(p.lead_source_urls)?p.lead_source_urls:[]),
    p.source_tags?.website,p.source_tags?.['contact:website'],
    p.source_tags?.['operator:website'],p.source_tags?.['website:en'],
    p.source_tags?.['website:th'],p.source_tags?.['contact:website:th'],
    p.source_tags?.url,
  ].filter(Boolean);
  const result=new Set();
  for(const entry of raw){
    for(const value of String(entry).split(/[;,]\s*/)){
      const url=cleanUrl(value);
      if(url)result.add(url);
    }
  }
  return [...result].slice(0,4);
}
function tasksFor(p,country){
  const brief=candidateResearchBrief(p),where=lookupLocation(p,country);
  const en=clean(p.name),local=clean(p.original_name);
  const aliases=(Array.isArray(p.aliases)?p.aliases:[])
    .map(x=>clean(x)).filter(x=>x&&!UNKNOWN.test(x));
  const localDistinct=local&&!UNKNOWN.test(local)&&
    local.toLocaleLowerCase()!==en.toLocaleLowerCase();
  const variant=localDistinct?local:aliases.find(x=>
    x.toLocaleLowerCase()!==en.toLocaleLowerCase())||en;
  const named=en+' '+where;
  const needsEvent=['event_dependent','program_dependent','session_dependent']
    .includes(p.schedule_type);
  const thai=country==='TH';
  const officialCountry=new Intl.DisplayNames(['en'],{type:'region'}).of(country)||country;
  const authority=/^(?:waterfall|national_park|mountain|trail|viewpoint)$/iu
    .test(p.experience?.sub||'')?
    (thai?'Thailand Department of National Parks park visitor access closure':
      officialCountry+' national park local park authority visitor access closure'):
    (thai?'Tourism Authority of Thailand local authority visitor information':
      officialCountry+' official tourism local visitor information');
  // Queries are unverified research tasks, NEVER assertions of publisher identity.
  // Give Thai names and responsible authorities priority over generic reviews.
  const sourceQueries=[
    named+' official operator opening hours admission entrance',
    variant+' '+where+(thai?' เว็บไซต์ทางการ เวลาเปิด ค่าเข้าชม การเดินทาง':
      ' official site visiting opening hours tickets directions'),
    named+' '+authority,
    named+' '+(needsEvent?'official event calendar venue tickets booking':
      'independent visitor information access restrictions'),
  ].map(x=>clean(x,240)).filter(Boolean)
    .filter((x,i,a)=>a.indexOf(x)===i).slice(0,4);
  const imageQueries=[
    'Wikimedia Commons '+named,
    'Wikimedia Commons '+(localDistinct?local+' '+where:
      en+' '+where+' exterior'),
  ].map(x=>clean(x,210));
  return {
    place_ref:p.external_id||p.id,name:en,province:clean(p.region),
    province_id:p.region_id||null,category:p.experience?.main||null,
    subcategory:p.experience?.sub||null,
    priority:p.visit_assessment?.query_priority||'needs_source_and_access_verification',
    suspected_weaknesses:p.visit_assessment?.signals||[],
    locally_tagged_websites_unverified:candidateLinks(p),
    source_queries:[...new Set(sourceQueries)],
    image_queries:[...new Set(imageQueries)],
    required_fact_checks:brief.required_fields,
    verification_rules:{
      minimum_independent_original_sources:2,
      image_target:3,
      photograph_licensed_and_matches_place:false,
      location_is_verified_visitor_entrance:false,
      official_booking_verified:false,
      event_dates_never_inferred_from_venue:true,
    },
    original_source_count:0,
    approved_image_count:0,
    execution_state:'queued_no_network_calls',
    publication_allowed:false,
  };
}
function makePlan(selection,country){
  const entries=(selection.selected||[]).map(p=>tasksFor(p,country));
  return {schema:1,engine:'ROUTE Targeted Sources & Licensed Photos v1',
    country_code:country,selected_count:entries.length,
    tasks:entries,
    counts:{places:entries.length,places_with_osm_website_hint:
      entries.filter(x=>x.locally_tagged_websites_unverified.length>0).length,
      source_queries:entries.reduce((n,x)=>n+x.source_queries.length,0),
      commons_queries:entries.reduce((n,x)=>n+x.image_queries.length,0),
      unresolved_provinces:entries.filter(x=>!x.province_id).length,
      checked_original_sources:0,approved_photos:0},
    paid_search_enabled:false,network_calls_made:0,publication_allowed:false,
    caveats:[
      'These are prioritized queries only; no website or image has been fetched or verified.',
      'OSM website hints may be outdated, unrelated or unlicensed; never treat them as verified official sources.',
      'No Commons photo may be used until file-level license, depiction, attribution and personality rights are checked.',
      'Ticket prices, programme dates, access and visitor entrances must be independently verified.',
    ]};
}
module.exports={clean,lookupLocation,candidateLinks,tasksFor,makePlan};

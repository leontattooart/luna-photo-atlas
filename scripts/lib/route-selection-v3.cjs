'use strict';
// ROUTE. v3 selection guardrails, based on real 30-POI audit, not ratings.
// These are candidate filters: no statement about actual hours, access or quality.
const regionFit=require('./route-regional-suitability.cjs');
const AUDIT_SUBCATEGORY_CAP=Object.freeze({
  floating_market:.10,archaeological_site:.10,waterfall:.13,beach:.13,
  river_beach:.07,museum:.12,viewpoint:.10,temple:.13,
  theme_park:.10,nightclub:.10,scenic_bar:.10,
  sports_venue:.025,shopping_mall:.025,
});
const TH_INLAND_RIVER_BEACH=new Set([
  'TH-34', // Ubon Ratchathani: Hat Sai Sung is inland river sandbank
]);
const ACTIVITY_TYPES=Object.freeze({
  cooking_class:['activities','cooking_class'],
  street_food_tour:['markets_food','street_food_tour'],
  snorkeling_trip:['activities','snorkeling_trip'],
  diving_trip:['activities','diving_trip'],
  boat_tour:['activities','boat_tour'],
  kayaking:['activities','kayaking'],
  rafting:['activities','rafting'],
  guided_hike:['activities','guided_hike'],
  craft_workshop:['activities','craft_workshop'],
  muay_thai_class:['activities','training'],
  night_market:['markets_food','market'],
  live_music:['performances','live_music'],
  neighborhood_walk:['neighborhoods','district'],
});
function maxSub(sub,limit){
  // Under-represented genres receive space without requiring any
  // minimum quota that could force bad candidates into the result.
  const fraction=AUDIT_SUBCATEGORY_CAP[sub]??.12;
  return Math.max(1,Math.ceil(limit*fraction));
}
function isInlandRiverBeach(p){
  return p.country_code==='TH'&&TH_INLAND_RIVER_BEACH.has(p.region_id)&&
    (p.source_tags?.natural==='beach'||p.kind==='beach');
}
function evaluateRisk(p){
  const t=p.source_tags||{},name=String(p.name||'');
  const hard=[],warning=[];
  if(['no','private'].includes(String(t.access||'').toLowerCase())||
    String(t['access:conditional']||'').toLowerCase()==='private')
    hard.push('osm_private_or_no_access');
  if(['yes','true'].includes(String(t.disused||'').toLowerCase())||
    ['yes','true'].includes(String(t.abandoned||'').toLowerCase())||
    String(t['disused:tourism']||'').length>0)
    warning.push('osm_disused_or_abandoned_check_current_visitor_access');
  if((p.experience?.sub==='archaeological_site')&&
      /^(?:ancient\s+monument\s+(?:no\.?|number)\s*[\w./-]+|abandoned\s+temple\s+[a-z]{1,3}[.\s-]*\d+(?:\.\d+)?|rock\s+carvings)$/i.test(name) &&
      !t.website&&!t['contact:website']&&!t.wikipedia)
    warning.push('generic_archaeological_label_without_visitor_evidence');
  if(t.opening_hours)warning.push('osm_opening_hours_unverified');
  if(t.seasonal||t['opening_hours:conditional']||
      /(?:seasonal|monsoon|rainy season)/i.test(String(t.description||'')))
    warning.push('seasonal_or_conditional_access_requires_current_official_confirmation');
  if(p.location_approximate)
    warning.push('geometry_centroid_not_a_verified_visitor_entrance');
  if(isInlandRiverBeach(p))warning.push('inland_river_beach_not_ocean_coast');
  if(['nightlife','performances','activities'].includes(p.experience?.main))
    warning.push('current_schedule_and_booking_not_verified');
  if(p.lead_status==='needs_verification')
    warning.push('external_editorial_experience_lead_not_independently_corrobated');
  return {hard_reject:hard.length>0,hard,warnings:warning,
    checks_complete:false,visit_access_verified:false,
    verification_mode:'osm_and_lead_signals_only_no_network_fact_check'};
}
function riskPenalty(r){
  let n=0;
  if(r.warnings.includes('generic_archaeological_label_without_visitor_evidence'))
    n-=6;
  if(r.warnings.includes('osm_disused_or_abandoned_check_current_visitor_access'))
    n-=3;
  if(r.warnings.includes('geometry_centroid_not_a_verified_visitor_entrance'))
    n-=.15;
  return n;
}
function rankingBonus(p,additions){
  const region=p.region_id||p.region||'unknown';
  const m=p.experience?.main||'other_sights';
  const sub=p.experience?.sub||'sight';
  // Region spread intentionally small, so a 2nd strong place in Chiang Mai
  // can outrank a mediocre singleton in an otherwise unrepresented province.
  const provinceNovelty=.30/Math.sqrt(1+(additions.region[region]||0));
  const subcategoryNovelty=2.0/Math.sqrt(1+(additions.sub[sub]||0));
  const mainNovelty=.85/Math.sqrt(1+(additions.main[m]||0));
  return provinceNovelty+subcategoryNovelty+mainNovelty;
}
function safeScore(place,base){
  const r=evaluateRisk(place);
  return {score:Number((base+riskPenalty(r)).toFixed(2)),risk:r};
}
function allowedBySubCap(place,additions,limit){
  const sub=place.experience?.sub||'sight';
  return (additions.sub[sub]||0)<maxSub(sub,limit);
}
const EXPERIENCE_GAPS=[
  {type:'cooking_class',english:'Thai cooking class hands-on cooking school official booking',local:'เรียนทำอาหารไทย เวิร์กช็อป'},
  {type:'snorkeling_trip',english:'snorkeling day tour guide reef boat booking',local:'ทริปดำน้ำตื้น ทัวร์เกาะ'},
  {type:'boat_tour',english:'traditional boat river cruise local boat tour',local:'ล่องเรือท่องเที่ยว'},
  {type:'guided_hike',english:'guided hiking jungle trek national park tour',local:'เดินป่าไกด์ท้องถิ่น'},
  {type:'street_food_tour',english:'street food walking tour local street food experience',local:'ทัวร์สตรีทฟู้ด'},
  {type:'night_market',english:'local night market food vendors opening days',local:'ตลาดกลางคืน อาหาร'},
  {type:'live_music',english:'live traditional music dance show venue schedule',local:'การแสดงดนตรีสด วัฒนธรรม'},
  {type:'diving_trip',english:'scuba diving licensed center course booking',local:'ศูนย์ดำน้ำ ทัวร์ดำน้ำ'},
  {type:'kayaking',english:'guided kayaking mangrove kayak tours',local:'พายเรือคายัค'},
  {type:'rafting',english:'river rafting guided trip safety',local:'ล่องแก่ง'},
  {type:'craft_workshop',english:'Thai traditional craft pottery workshop class',local:'เวิร์กช็อปหัตถกรรม'},
  {type:'muay_thai_class',english:'beginner Muay Thai boxing class booking',local:'เรียนมวยไทย นักท่องเที่ยว'},
  {type:'neighborhood_walk',english:'hidden heritage neighborhood walking tour',local:'ย่านเก่า เดินเที่ยว'},
];
function gapsReport(selected,{countryCode='TH',maxAreas=6}={}){
  const counts={},regions={};
  for(const p of selected){
    const sub=p.experience?.sub;
    if(sub)counts[sub]=(counts[sub]||0)+1;
    const reg=p.region;
    if(reg)regions[reg]=(regions[reg]||0)+1;
  }
  const areas=Object.entries(regions).sort((a,b)=>b[1]-a[1])
    .slice(0,maxAreas).map(([region])=>region);
  if(!areas.length)areas.push('Thailand');
  const gaps=EXPERIENCE_GAPS.filter(e=>(counts[ACTIVITY_TYPES[e.type]?.[1]]||0)===0)
    .map(e=>{
      const region=regionFit.pickArea(e.type,areas,{countryCode});
      const eligible=Boolean(region)&&regionFit.autoDiscover(e.type,{countryCode});
      return {
        experience_type:e.type,region,
        query_status:eligible?'eligible_for_optional_discovery':
          !region?'no_suitable_region_in_current_selection':
          'editorial_only_not_automatically_sought',
        english_query:eligible?
          [region,'Thailand',e.english,'official visitor information'].join(' '):null,
        thai_query:eligible?
          [region,e.local,'ประเทศไทย'].join(' '):null,
        source_status:'not_searched',coordinate_status:'not_verified',
        suggested_next_steps:eligible?[
          'independently_fetch_original_operator_or_tourism_pages',
          'compare_with_local_tourist_value_not_paid_category_quota',
          'confirm_coordinates_and_two_independent_sources',
          'screen_duplicates_against_OSM_and_ROUTE_catalog',
        ]:[
          'do_not_fill_missing_category_automatically',
          'only_reconsider_when_distinctive_attraction_has_independent_evidence',
        ],
      };
    });
  return {schema:1,country_code:countryCode,selected_count:selected.length,
    missing_experience_types:gaps.length,gaps,
    region_suitable_auto_query_gaps:gaps.filter(x=>
      x.query_status==='eligible_for_optional_discovery').length,
    selection_policy:'no_compulsory_paid_activities_or_subcategory_quotas',
    scope:'offline_gap_detection_not_experience_discovery',
    internet_queries_executed:0,api_cost_usd:0,publication_allowed:false};
}
module.exports={AUDIT_SUBCATEGORY_CAP,ACTIVITY_TYPES,EXPERIENCE_GAPS,
  TH_INLAND_RIVER_BEACH,maxSub,isInlandRiverBeach,evaluateRisk,riskPenalty,
  rankingBonus,safeScore,allowedBySubCap,gapsReport};

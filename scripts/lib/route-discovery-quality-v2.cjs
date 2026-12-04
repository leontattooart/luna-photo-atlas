'use strict';
// ROUTE. Candidate ranking v2: visit-value HINTS, never a verified rating.
// No arbitrary Wikidata/Wikipedia popularity bonus. Every cap is per NEW
// selection batch, in addition to existing-catalog cumulative caps.
const METRO_PROVINCES=new Set(['10','11','12','13','73','74']);
function provinceKey(p){
  if(/^TH-\d{2}$/.test(p?.region_id||''))return p.region_id;
  const s=String(p?.region||'').trim();
  return s&&s.toLowerCase()!=='unbekannt'?s:null;
}
function isMetro(p){
  const m=/^TH-(\d{2})$/.exec(p?.region_id||'');
  return Boolean(m&&METRO_PROVINCES.has(m[1]));
}
function visitAssessment(p){
  const t=p.source_tags||{},x=p.experience||{},sub=x.sub||'sight';
  const name=String(p.name||'');
  const strings=[t.website,t['contact:website'],t['operator:website'],
    t.description].filter(Boolean).join(' ').toLowerCase();
  const signals=[];
  let score=0;
  const add=(n,s)=>{score+=n;signals.push(s);};
  if(['beach','island','waterfall','cave','mountain',
    'archaeological_site','nature_reserve'].includes(sub))
    add(3.3,'scenic_or_heritage_candidate');
  if(['market','temple','museum','castle','theme_park',
    'floating_market','viewpoint'].includes(sub))
    add(2.5,'visit_focused_category');
  if(['zoo','gallery','arts_centre','nightclub','skybar','scenic_bar','theatre',
    'combat_sports','training','cooking_class','snorkeling_trip','diving_trip',
    'boat_tour','kayaking','rafting','guided_hike','craft_workshop','water_park',
    'street_food_tour','river_beach'].includes(sub))
    add(1.5,'special_activity_or_venue');
  if(['sports_venue'].includes(sub))
    add(-5,'ordinary_sports_venue_without_verified_visitor_event');
  if(['shopping_mall'].includes(sub))
    add(-4,'ordinary_shopping_centre_no_distinct_visitor_experience');
  if(['event_venue','theatre','sports_venue'].includes(sub))
    add(-0.6,'event_dates_not_verified');
  if(/(?:foundation|headquarters|administration|office)\b/i.test(name) &&
    sub==='viewpoint')add(-5,'viewpoint_name_identity_conflict');
  if(/(?:wildlife|safari)/i.test(name)&&t.tourism==='zoo')
    add(0.2,'wildlife_experience_candidate');
  if(/(?:floating\s+market|ตลาดน้ำ)/iu.test(name))
    add(1,'named_floating_market');
  if(t.tourism==='attraction'||t.tourism==='viewpoint')
    add(0.5,'osm_visitor_destination_tag');
  if(t.tourism==='museum'||t.historic==='archaeological_site')
    add(0.6,'osm_cultural_destination_tag');
  if(t.website||t['contact:website']||t['operator:website'])
    add(0.45,'website_tag_unverified');
  if(p.wikidata)add(0.12,'wikidata_identity_hint_only');
  if(t.wikipedia)add(0.10,'wikipedia_identity_hint_only');
  if(p.location_approximate)add(-0.3,'centroid_not_visitor_entrance');
  if(!provinceKey(p))add(-3,'province_unresolved');
  return {score:Number(score.toFixed(2)),signals,
    evidence_checked:false,
    tourist_visit_verified:false,
    query_priority:score<0?'low_pending_special_experience':
      'needs_source_and_access_verification',
    source:'local_osm_tags_heuristic_not_editorial_review'};
}
function shortlistCandidates(candidates,limit){
  // The entire country pool is still checked for duplicates first. Only
  // expensive balanced ranking is bounded to a broad, province+experience
  // stratified shortlist. No existing candidate is automatically published.
  const max=Math.min(8000,Math.max(limit*12,limit+200));
  const perBucket=Math.max(4,Math.ceil(limit/12));
  const groups=new Map();
  const assessment=new WeakMap();
  function score(p){
    if(!assessment.has(p))assessment.set(p,visitAssessment(p).score);
    return assessment.get(p);
  }
  for(const p of candidates){
    const region=provinceKey(p);
    if(!region)continue;
    const key=region+'|'+p.experience.main+'|'+p.experience.sub;
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key).push(p);
  }
  const list=[...groups.values()].map(g=>{
    g.sort((a,b)=>score(b)-score(a)||
      String(a.name||'').localeCompare(String(b.name||''))||
      String(a.external_id||'').localeCompare(String(b.external_id||'')));
    return g.slice(0,perBucket);
  });
  // Round-robin representation of provinces AND experience types.
  // The best locally documented, visit-focused candidates lead each bucket.
  list.sort((a,b)=>score(b[0])-score(a[0])||
    String(a[0].external_id||'').localeCompare(String(b[0].external_id||'')));
  const shortlist=[];
  for(let n=0;n<perBucket&&shortlist.length<max;n++){
    let took=0;
    for(const group of list){
      if(group[n]&&shortlist.length<max){shortlist.push(group[n]);took++;}
    }
    if(!took)break;
  }
  return {candidates:shortlist,screened_out:candidates.length-shortlist.length,
    max_candidates_for_expensive_ranking:max,
    max_per_province_subcategory:perBucket,
    province_subcategory_groups:list.length};
}

function runCaps(limit){
  return {
    max_main:Math.max(1,Math.ceil(limit*.23)),
    max_sports_venue:Math.max(1,Math.floor(limit*.035)),
    max_live_sports:Math.max(1,Math.ceil(limit*.10)),
    max_performances:Math.max(1,Math.ceil(limit*.13)),
    max_shopping_mall:Math.max(1,Math.floor(limit*.04)),
    max_per_province:Math.max(2,Math.ceil(limit*.17)),
    max_bangkok_cluster:Math.max(2,Math.ceil(limit*.30)),
  };
}
function permitted(p,additions,cap,{countryCode}={}){
  const region=provinceKey(p),sub=p.experience.sub,main=p.experience.main;
  if(countryCode==='TH'&&!region)return false; // No guessed provinces.
  if((additions.main[main]||0)>=cap.max_main)return false;
  if(main==='live_sports'&&
    (additions.main.live_sports||0)>=cap.max_live_sports)return false;
  if(main==='performances'&&
    (additions.main.performances||0)>=cap.max_performances)return false;
  if(sub==='sports_venue'&&
    (additions.sub.sports_venue||0)>=cap.max_sports_venue)return false;
  if(sub==='shopping_mall'&&
    (additions.sub.shopping_mall||0)>=cap.max_shopping_mall)return false;
  if(region&&(additions.region[region]||0)>=cap.max_per_province)return false;
  if(isMetro(p)&&additions.metro>=cap.max_bangkok_cluster)return false;
  return true;
}
function tallyAdd(p,additions){
  const key=provinceKey(p);
  additions.main[p.experience.main]=(additions.main[p.experience.main]||0)+1;
  additions.sub[p.experience.sub]=(additions.sub[p.experience.sub]||0)+1;
  if(key)additions.region[key]=(additions.region[key]||0)+1;
  if(isMetro(p))additions.metro++;
}
function initialCounts(){return {main:{},sub:{},region:{},metro:0};}
module.exports={METRO_PROVINCES,provinceKey,isMetro,visitAssessment,
  runCaps,permitted,tallyAdd,initialCounts,shortlistCandidates};

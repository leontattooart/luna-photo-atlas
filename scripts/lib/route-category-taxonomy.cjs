'use strict';
// Internal category vocabulary and explicitly approved review overrides.
// A category is a human editorial assertion, NOT proof of public access.
const CATEGORIES=Object.freeze({
  culture:['temple','religious','monument','memorial','archaeological_site','ruins','fort','castle','heritage','historic'],
  coast:['beach','island','coast'],
  nature:['waterfall','mountain','cave','park','forest','lake','nature_reserve','river_beach'],
  markets_food:['market','floating_market','culinary','street_food','street_food_tour'],
  shopping:['shopping_mall'],
  nightlife:['skybar','nightclub','nightlife','scenic_bar'],
  museums_art:['museum','gallery','artwork'],
  viewpoints:['viewpoint'],
  neighborhoods:['district'],
  activities:['activity','workshop','outdoor_activity','theme_park','zoo','training',
    'cooking_class','snorkeling_trip','diving_trip','boat_tour',
    'kayaking','rafting','guided_hike','craft_workshop','water_park'],
  performances:['theatre','arts_centre','live_music','event_venue'],
  live_sports:['sumo','combat_sports','sports_venue'],
  other_sights:['sight'],
});
const PAIRS=new Set(Object.entries(CATEGORIES).flatMap(([main,subs])=>
  subs.map(sub=>main+'|'+sub)));
const NOISY_SUBS=new Set(['sight','activity','nightlife','historic']);
function validPair(main,sub){
  return PAIRS.has(String(main||'')+'|'+String(sub||''));
}
function validDecision(value,{requireEvidence=true}={}){
  if(!value||value.status!=='editor_confirmed'||
    !validPair(value.main,value.sub))return false;
  if(typeof value.reviewer!=='string'||value.reviewer.trim().length<2||
    value.reviewer.length>100)return false;
  if(typeof value.reviewed_at!=='string'||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value.reviewed_at)||
    !Number.isFinite(Date.parse(value.reviewed_at)))return false;
  if(requireEvidence&&
    (typeof value.evidence_url!=='string'||!/^https:\/\/[^/\s?#]+\.[^/\s?#]+/i.test(value.evidence_url)))
    return false;
  return true;
}
function applyCategoryDecision(place,decisions){
  if(!place||typeof place!=='object')return place;
  const key=String(place.external_id||place.id||'').trim();
  if(!key)return {...place};
  const raw=decisions&&(decisions[key]||(
    place.id?decisions['route:'+place.id]:null));
  if(!raw)return {...place};
  if(!validDecision(raw))throw Error('Unzulässige oder unbelegte Kategorieentscheidung für '+key);
  return {...place,category_review:{
    main:raw.main,sub:raw.sub,status:'editor_confirmed',
    reviewer:raw.reviewer,reviewed_at:raw.reviewed_at,
    evidence_url:raw.evidence_url,notes:String(raw.notes||'').slice(0,400),
  }};
}
function parseDecisions(input){
  if(!input||typeof input!=='object'||Array.isArray(input)||
    input.schema!==1||!input.decisions||
    typeof input.decisions!=='object'||Array.isArray(input.decisions))
    throw Error('Entscheidungsdatei benötigt schema=1 und decisions-Objekt.');
  for(const [id,value] of Object.entries(input.decisions)){
    if(!id||id.length>250||!validDecision(value))
      throw Error('Kategorieentscheidung ungültig oder ohne Beleg: '+id);
  }
  return input.decisions;
}

function reviewedExperience(decision,automatic){
  if(!validDecision(decision))return automatic;
  const key=decision.main+'|'+decision.sub;
  if(automatic.main===decision.main&&automatic.sub===decision.sub)
    return {...automatic,category_source:'editor_confirmed'};
  const hints={
    'nightlife|skybar':{
      experience_type:'rooftop_venue',access_hint:'purchase_or_minimum_spend_possible',
      schedule_type:'venue_hours'},
    'live_sports|combat_sports':{
      experience_type:'live_sport_venue',access_hint:'ticket_or_booking_likely',
      schedule_type:'event_dependent'},
    'live_sports|sumo':{
      experience_type:'live_sport_venue',access_hint:'ticket_or_booking_likely',
      schedule_type:'event_dependent'},
    'performances|theatre':{
      experience_type:'performance_venue',access_hint:'ticket_or_booking_likely',
      schedule_type:'event_dependent'},
    'performances|live_music':{
      experience_type:'event_venue',access_hint:'ticket_or_booking_likely',
      schedule_type:'event_dependent'},
    'performances|event_venue':{
      experience_type:'event_venue',access_hint:'ticket_or_booking_likely',
      schedule_type:'event_dependent'},
    'performances|arts_centre':{
      experience_type:'cultural_venue',access_hint:'unknown',
      schedule_type:'program_dependent'},
  };
  return {main:decision.main,sub:decision.sub,category_source:'editor_confirmed',
    ...(hints[key]||{access_hint:'unknown',
      schedule_type:'none_or_venue_hours'})};
}

module.exports={CATEGORIES,NOISY_SUBS,validPair,validDecision,
  reviewedExperience,applyCategoryDecision,parseDecisions};

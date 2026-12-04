'use strict';
// Conservative geographic relevance for TH discovery QUERIES, not proof that
// an operator exists or that a paid activity merits editorial inclusion.
// Province names come from the audited Thai ADM1 polygons; a whole province
// being coastal does NOT confirm a specific beach, dive site or boat berth.
const MARINE_DESTINATIONS=new Set([
  'Phuket','Krabi','Phang Nga','Surat Thani','Trat','Satun','Trang',
  'Chon Buri','Rayong','Chumphon','Ranong','Prachuap Khiri Khan',
]);
const BEACH_DESTINATIONS=new Set([
  ...MARINE_DESTINATIONS,'Songkhla','Nakhon Si Thammarat',
  'Pattani','Narathiwat','Phetchaburi',
]);
const CITY_EXPERIENCE_DESTINATIONS=new Set([
  'Bangkok','Chiang Mai','Chiang Rai','Phuket','Chon Buri','Krabi',
  'Surat Thani','Songkhla','Khon Kaen','Nakhon Ratchasima',
  'Udon Thani','Prachuap Khiri Khan','Nakhon Pathom',
  'Phetchaburi','Phra Nakhon Si Ayutthaya','Samut Songkhram',
  'Rayong','Trat','Kanchanaburi',
]);
const HIKING_DESTINATIONS=new Set([
  'Chiang Mai','Chiang Rai','Mae Hong Son','Tak','Nan','Loei',
  'Kanchanaburi','Phetchabun','Krabi','Phang Nga','Surat Thani',
  'Ubon Ratchathani','Nakhon Ratchasima','Chaiyaphum',
]);
const RIVER_AND_BOAT_DESTINATIONS=new Set([
  ...MARINE_DESTINATIONS,'Bangkok','Phra Nakhon Si Ayutthaya',
  'Samut Songkhram','Kanchanaburi','Phetchaburi',
]);
// These may be excellent IF a real, specifically identified activity is
// editorially documented. They are not generic gap-filling search targets.
const EDITORIAL_ONLY=new Set([
  'cooking_class','craft_workshop','muay_thai_class','diving_trip',
  'street_food_tour','kayaking','rafting',
]);
const FEATURED_AUTO_TYPES=new Set([
  'snorkeling_trip','boat_tour','guided_hike','night_market',
  'live_music','neighborhood_walk',
  'skybar','combat_sports','beach','district','market','theatre',
  'waterfall','viewpoint','museum','nature','activity',
]);
function key(area){
  return String(area||'').trim().toLocaleLowerCase('en').replace(/\s+/g,' ');
}
function inAreas(region,set){
  return [...set].some(x=>key(x)===key(region));
}
function isAreaSuitable(type,region,{countryCode='TH'}={}){
  if(countryCode!=='TH')return true;
  if(!key(region)||key(region)==='thailand'||key(region)==='unbekannt')
    return false; // ungrounded geographic recommendation
  if(['snorkeling_trip','diving_trip'].includes(type))
    return inAreas(region,MARINE_DESTINATIONS); // Bangkok deliberately excluded
  if(type==='beach')return inAreas(region,BEACH_DESTINATIONS);
  if(['guided_hike','rafting'].includes(type))
    return inAreas(region,HIKING_DESTINATIONS);
  if(['boat_tour','kayaking'].includes(type))
    return inAreas(region,RIVER_AND_BOAT_DESTINATIONS);
  if(['night_market','live_music','neighborhood_walk','skybar',
      'combat_sports','district','theatre','street_food_tour',
      'cooking_class'].includes(type))
    return inAreas(region,CITY_EXPERIENCE_DESTINATIONS);
  return true;
}
function autoDiscover(type,{countryCode='TH'}={}){
  if(countryCode!=='TH')return true;
  return !EDITORIAL_ONLY.has(type);
}
function pickArea(type,regions,{countryCode='TH'}={}){
  const valid=[...new Set((regions||[]).filter(Boolean))]
    .filter(r=>isAreaSuitable(type,r,{countryCode}));
  return valid[0]||null;
}
module.exports={
  MARINE_DESTINATIONS,BEACH_DESTINATIONS,
  CITY_EXPERIENCE_DESTINATIONS,HIKING_DESTINATIONS,
  RIVER_AND_BOAT_DESTINATIONS,EDITORIAL_ONLY,FEATURED_AUTO_TYPES,
  key,isAreaSuitable,autoDiscover,pickArea,
};

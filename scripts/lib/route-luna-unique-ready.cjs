'use strict';
// Keep close but distinct places distinct. Use stable IDs, aliases, named
// pages, approximate distance, addresses and operators conservatively.
// A generic regional tourism article is NEVER a shared venue identity.
function norm(value){return String(value||'').normalize('NFKC').toLocaleLowerCase('en')
  .replace(/[^\p{L}\p{N}]+/gu,' ').trim();}
function point(p){
  if(p?.latitude===null||p?.latitude===undefined||p?.longitude===null||
     p?.longitude===undefined)return [NaN,NaN];
  return [Number(p.latitude),Number(p.longitude)];
}
function distanceKm(a,b){
  const [lat1,lon1]=point(a),[lat2,lon2]=point(b);
  if(![lat1,lon1,lat2,lon2].every(Number.isFinite))return Infinity;
  const r=Math.PI/180,z=Math.sin((lat2-lat1)*r/2)**2+
    Math.cos(lat1*r)*Math.cos(lat2*r)*Math.sin((lon2-lon1)*r/2)**2;
  return 12742*Math.asin(Math.min(1,Math.sqrt(z)));
}
function names(p){
  const raw=[p?.name,p?.original_name,
    ...(Array.isArray(p?.aliases)?p.aliases:[]),
    ...(Array.isArray(p?.alternate_names)?p.alternate_names:[])].filter(Boolean);
  const all=[];
  for(const s of raw){
    all.push(s);
    const text=String(s);
    for(const m of text.matchAll(/\(([^)]{4,100})\)/gu))all.push(m[1]);
    if(text.includes('('))all.push(text.replace(/\s*\([^)]*\)/gu,''));
  }
  return [...new Set(all.map(norm).filter(x=>x.length>=4))];
}
function specificUrl(value){
  try{
    const u=new URL(String(value||''));
    if(u.protocol!=='https:'||u.username||u.password)return null;
    const host=u.hostname.toLowerCase();
    const p=decodeURIComponent(u.pathname).toLowerCase().replace(/\/+$/u,'');
    if(!p||p==='/'||p.length<6)return null;
    // Travel magazine lists, province destinations, Wikipedia articles and
    // social media roots commonly describe SEVERAL destinations at once.
    if(/(?:tourismthailand\.org|wikipedia\.org|wikidata\.org|openstreetmap\.org|facebook\.com|instagram\.com)$/iu.test(host)&&
      !/\/(?:attraction|place|poi|venue|museum|temple|park)\//u.test(p))return null;
    if(/(?:things-to-do|top-\d+|destinations\/provinces|travel-guide|best-of|listicle|guide-to|province|district|articles)/iu.test(p))return null;
    return host+p;
  }catch{return null;}
}
function urls(p){
  // L30.2: a discovery listing page (open discovery) is not a venue page.
  const listing=p?.discovery_listing_source===true;
  return [...new Set([p?.operator_url,p?.website,p?.official_url,
    p?.source_tags?.website,p?.source_tags?.['contact:website'],
    ...(listing?[]:[p?.source_url,...(p?.lead_source_urls||[])])].map(specificUrl).filter(Boolean))];
}
function stableRefs(p){
  const meta=p?.source_tags||{};
  return [...new Set([p?.wikidata_id,meta.wikidata,
    p?.osm_ref,meta.osm_id,
    ...(p?.equivalent_refs||[]),
    p?.candidate_ref?.startsWith('osm:')?p.candidate_ref:null,
    p?.candidate_ref?.startsWith('wikidata:')?p.candidate_ref:null]
    .filter(x=>typeof x==='string'&&x.length>3))];
}
const IGNORE=new Set(['the','in','at','of','and','thailand','lampang',
  'chiang','mai','market','street','walking','wat','temple',
  'tour','city','road','place','museum','park','center','centre','house',
  'example','visitor','experience','unique','mock','location','new','test',
  'attraction','travel','route']);
function keyWords(p){
  return [...new Set(names(p).flatMap(x=>x.split(' '))
    .filter(w=>w.length>=3&&!IGNORE.has(w)))];
}
function overlap(a,b){
  const A=new Set(keyWords(a)),B=new Set(keyWords(b));
  if(!A.size||!B.size)return 0;
  return [...A].filter(x=>B.has(x)).length/Math.min(A.size,B.size);
}
function sameRegion(a,b){
  return !a.region||!b.region||norm(a.region)===norm(b.region);
}
function duplicateAssessment(a,b){
  if(!a||!b)return {kind:'different',reason:'invalid_candidate'};
  if(a.candidate_ref&&a.candidate_ref===b.candidate_ref)
    return {kind:'duplicate',reason:'same_poi_reference'};
  const stableA=new Set(stableRefs(a));
  if(stableRefs(b).some(x=>stableA.has(x)))
    return {kind:'duplicate',reason:'shared_stable_entity_reference'};
  const d=distanceKm(a,b);
  const namesA=new Set(names(a)),alias=names(b).some(n=>namesA.has(n));
  // A municipality, island and tourist-region label can all describe the
  // same landmark. Grounded close-name matches must cross region borders.
  if(!sameRegion(a,b)){
    if(alias&&d<=1)return {kind:'duplicate',reason:'shared_alias_across_region_boundary'};
    if(alias&&d<=5)return {kind:'review',reason:'nearby_same_name_different_region'};
    return {kind:'different',reason:'different_region_or_no_cross_boundary_proof'};
  }
  // Exact alias is much safer than a fuzzy "street market" similarity.
  if(alias&&(d<=5||!Number.isFinite(d)))
    return {kind:'duplicate',reason:'same_name_or_alias_within_region'};
  const urlA=new Set(urls(a)),sameSpecific=urls(b).some(u=>urlA.has(u));
  if(sameSpecific&&(d<=3||!Number.isFinite(d)))
    return {kind:'duplicate',reason:'shared_specific_venue_or_operator_page'};
  const addressA=norm(a.address||a.street_address),addressB=norm(b.address||b.street_address);
  const sharedAddress=addressA.length>=10&&addressA===addressB;
  const sameOperator=norm(a.operator||a.operator_name).length>=6&&
    norm(a.operator||a.operator_name)===norm(b.operator||b.operator_name);
  const similarity=overlap(a,b);
  if(sharedAddress&&similarity>=0.60&&d<=1)
    return {kind:'duplicate',reason:'shared_address_and_distinctive_name'};
  if(sameOperator&&similarity>=0.80&&d<=0.50)
    return {kind:'duplicate',reason:'shared_operator_and_distinctive_name'};
  const siteA=a.site_type||a.site_category||a.primary_category;
  const siteB=b.site_type||b.site_category||b.primary_category;
  if(d<=0.003&&a.source_provenance!=='luna_web_search_citation_unverified'&&
     b.source_provenance!=='luna_web_search_citation_unverified'&&
     !a.approximate_coordinates&&!b.approximate_coordinates&&
     (!siteA||!siteB||siteA===siteB))
    return {kind:'duplicate',reason:'identical_coordinates_and_category'};
  // A questionable overlap should be reviewed, never silently counted twice.
  if((d<=0.75&&similarity>=0.60)||
     (sameSpecific&&d<=10)||
     (d<=0.30&&sharedAddress))
    return {kind:'review',reason:'possible_same_visitor_experience'};
  return {kind:'different',reason:'independent_venue'};
}
function samePlace(a,b){return duplicateAssessment(a,b).kind==='duplicate';}
function uniqueReady(pool,rows,proofs,ready){
  const indices=[],duplicates=[];
  for(let i=0;i<rows.length;i++){
    if(!ready(rows[i],proofs[i]))continue;
    const current=pool.candidates?.[i];
    if(!current)continue;
    const dupe=indices.find(k=>samePlace(current,pool.candidates[k]));
    if(dupe!==undefined)duplicates.push({index:i,duplicate_of:dupe,
      place_ref:current.candidate_ref,canonical_ref:pool.candidates[dupe].candidate_ref});
    else indices.push(i);
  }
  return {indices,duplicates};
}
module.exports={norm,distanceKm,names,urls,stableRefs,overlap,duplicateAssessment,
  samePlace,uniqueReady};

'use strict';
// Soft editorial guidance, not a second classifier or an approval.
const GROUPS=Object.freeze({
 single_landmark:'actual feature, alternative angle, detail',
 sacred_historic_building:'building, architecture, documented visitor areas',
 heritage_complex:'overall site, distinct documented areas, garden or courtyard if relevant',
 museum_exhibition:'venue, documented collections or displays; respect separate artwork rights',
 viewpoint:'actual view FROM the place, viewpoint itself',
 natural_feature:'actual waterfall, cave, gorge or feature, setting',
 park_nature_area:'characteristic landscape, paths and named areas',
 bathing_waterfront:'actual beach, bathing facility, shore or access',
 animal_venue:'actual enclosure, venue or animals demonstrably photographed there',
 leisure_sport_venue:'actual facility, documented activities or areas',
 district_public_space:'actual district, square or promenade, characteristic streets',
 market_food_nightlife:'actual market, venue, offering or view',
 guided_walk:'actual tour or documented visited district/stops; honest context if no tour photo',
 transport_route:'actual journey or documented route scenes/stops; honest context',
 seasonal_event:'actual event or documented event site, with correct time context'
});
const RELATIONS=['direct_venue','documented_component','experience_context'];
const INSTRUCTIONS=' Choose 1–3 applicable motif_groups from these SOFT examples, not mandatory views: '+Object.entries(GROUPS).map(([k,v])=>k+': '+v).join('; ')+'. For each motif choose relation and a short German honest caption_de describing what the image would actually show. direct_venue is the exact place/activity; documented_component needs a cited source for that actual component. For guided walks, journeys or seasonal events, experience_context can represent a documented district, itinerary scene or event site, not a photo of the actual tour/operator/event. Cite its relevant original venue/route source. Classify walking tours and journeys as multi_stop_route and seasonal events as seasonal_event, not fixed_venue just because there is a meeting point. A fixed attraction cannot substitute generic city, animal, aircraft or regional images. No mandatory interior or other specific view. Never invent locations, included stops, components or rights. Captions are hypothetical until independent verification.';
function contextAllowed(p){return ['multi_stop_route','seasonal_event'].includes(p?.experience_scope);}
function groups(raw){return Array.isArray(raw)?[...new Set(raw.filter(x=>Object.hasOwn(GROUPS,x)))].slice(0,3):[];}
function motif(raw,{p,evidence,clean}){
 if(!RELATIONS.includes(raw?.relation))return null;
 const caption=clean(raw.caption_de,100);
 if(!caption)return null;
 if(raw.relation==='experience_context'){
   if(!contextAllowed(p)||!evidence)return null;
   return {relation:raw.relation,caption_de:caption,context_only:true,independent_scope_and_asset_proof_required:true};
 }
 if(raw.relation==='documented_component'&&!evidence)return null;
 return {relation:raw.relation,caption_de:caption,context_only:false,independent_scope_and_asset_proof_required:true};
}
function searchHints(p,{context=false}={}){
 const g=p?.gallery_profile;
 if(g?.policy!=='LUNA_GALLERY_PROFILE_DISCOVERY_V2'||g.candidate_ref!==p.candidate_ref||g.experience_scope!==p.experience_scope||g.hypothesis_only!==true||g.publication_allowed!==false)return [];
 return (Array.isArray(g.motifs)?g.motifs:[]).filter(m=>context?contextAllowed(p)&&m.relation==='experience_context'&&m.context_only===true&&m.evidence_url:
   ['direct_venue','documented_component'].includes(m.relation)&&m.context_only===false&&(m.relation!=='documented_component'||m.evidence_url)).map(m=>m.search_term).filter(x=>typeof x==='string'&&x.length>=3&&!/https?:\/\//iu.test(x)).slice(0,3);
}
module.exports={GROUPS,RELATIONS,INSTRUCTIONS,contextAllowed,groups,motif,searchHints};

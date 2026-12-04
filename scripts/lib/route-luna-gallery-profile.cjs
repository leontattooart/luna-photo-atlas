'use strict';
// L20.1a: a discovery hypothesis, never an image/fact/release proof.
// One existing model request; no additional provider calls from this module.
const crypto=require('node:crypto');
const VERSION='LUNA_GALLERY_PROFILE_DISCOVERY_V1';
const CURRENT_VERSION='LUNA_GALLERY_PROFILE_DISCOVERY_V2';
const guidance=require('./route-luna-gallery-motifs.cjs');
const EXTENTS=['single_feature','compact_venue','multi_area','unknown'];
const CONFIDENCES=['well_supported_hint','uncertain'];
const SCHEMA={type:'object',additionalProperties:false,properties:{
  extent:{type:'string',enum:EXTENTS},
  target_images:{type:'integer'},
  confidence:{type:'string',enum:CONFIDENCES},
  reason_de:{type:'string'},
  motifs:{type:'array',items:{type:'object',additionalProperties:false,properties:{
    subject_de:{type:'string'},search_term:{type:'string'},evidence_url:{type:'string'}
  },required:['subject_de','search_term','evidence_url']}}
},required:['extent','target_images','confidence','reason_de','motifs']};
const INSTRUCTIONS=' In the SAME discovery response provide gallery_profile for every venue: estimate its real extent, suggest a normal target of 3 distinct useful photos (4–5 only for a genuinely multi-area venue), and name up to 3 concise characteristic visitor motifs and local-language photo search terms. For each motif give an actual cited venue-specific source URL already included in source_url or source_lead_urls, or an empty string if only a search hypothesis. Do not invent rooms, collections, attractions, itinerary stops or image rights. If extent is unclear set unknown and uncertain, target 3. A motif is search guidance, never an identity, license or factual approval. No extra web searches for this profile.';
const SCHEMA_V2=JSON.parse(JSON.stringify(SCHEMA));
SCHEMA_V2.properties.motif_groups={type:'array',items:{type:'string',enum:Object.keys(guidance.GROUPS)}};
SCHEMA_V2.required.push('motif_groups');
Object.assign(SCHEMA_V2.properties.motifs.items.properties,{relation:{type:'string',enum:guidance.RELATIONS},caption_de:{type:'string'}});
SCHEMA_V2.properties.motifs.items.required.push('relation','caption_de');
function version(value){if(value===true||value===VERSION)return VERSION;if(value===CURRENT_VERSION)return CURRENT_VERSION;throw Error('Unknown gallery profile version');}
function contract(value){return version(value)===CURRENT_VERSION?{schema:SCHEMA_V2,instructions:INSTRUCTIONS+guidance.INSTRUCTIONS}:{schema:SCHEMA,instructions:INSTRUCTIONS};}
const text=(v,max)=>typeof v==='string'?v.normalize('NFKC').replace(/[\u0000-\u001f\u007f]/gu,' ').replace(/\s+/gu,' ').trim().slice(0,max):'';
function enabled(context={}){
  if(context.gallery_profile_policy===undefined)return false;
  if(![VERSION,CURRENT_VERSION].includes(context.gallery_profile_policy)||context.coordinator_execution_policy!=='INTERLEAVED_RESEARCH_V1')
    throw Error('Invalid immutable gallery profile discovery policy');
  return true;
}
function urlKey(value){
  try{const u=new URL(value);if(u.protocol!=='https:'||u.username||u.password)return null;
    u.hash='';u.searchParams.sort();return u.href;}catch{return null;}
}
function normalize(raw,p,policy=VERSION){
  policy=version(policy);const v2=policy===CURRENT_VERSION;
  if(!p?.candidate_ref||!p.source_url)throw Error('Gallery profile requires normalized candidate identity');
  const valid=raw&&typeof raw==='object'&&!Array.isArray(raw)&&EXTENTS.includes(raw.extent)&&CONFIDENCES.includes(raw.confidence)&&
    Number.isInteger(raw.target_images)&&raw.target_images>=3&&raw.target_images<=5&&text(raw.reason_de,180)&&Array.isArray(raw.motifs);
  const scope=p.experience_scope||'unknown';
  const base={schema:1,policy,candidate_ref:p.candidate_ref,experience_scope:scope,
    ...(v2?{motif_groups:guidance.groups(raw?.motif_groups)}:{}),
    extent:'unknown',target_images:3,confidence:'uncertain',reason_de:'Umfang noch nicht ausreichend belegt.',
    motifs:[],status:'neutral_fallback',hypothesis_only:true,publication_allowed:false};
  if(!valid)return base;
  const known=new Map([p.source_url,...(p.lead_source_urls||[])].map(u=>[urlKey(u),u]).filter(([k])=>k));
  const seen=new Set(),motifs=[];
  for(const m of raw.motifs.slice(0,3)){
    const subject=text(m?.subject_de,90),query=text(m?.search_term,120);
    if(!subject||query.length<3||/https?:\/\//iu.test(subject+' '+query))continue;
    const key=query.toLocaleLowerCase('de');
    if(seen.has(key))continue;
    const evidence=known.get(urlKey(m.evidence_url))||null;
    const relation=v2?guidance.motif(m,{p,evidence,clean:text}):{};
    if(!relation)continue;
    seen.add(key);
    motifs.push({subject_de:subject,search_term:query,evidence_url:evidence,...relation,
      status:evidence?'cited_original_hypothesis':'unverified_search_hint'});
  }
  const grounded=raw.confidence==='well_supported_hint'&&raw.extent!=='unknown'&&motifs.some(m=>m.evidence_url);
  return {...base,extent:grounded?raw.extent:'unknown',
    target_images:grounded&&raw.extent==='multi_area'?raw.target_images:3,
    confidence:grounded?'well_supported_hint':'uncertain',
    reason_de:text(raw.reason_de,180),motifs,status:'discovery_hypothesis'};
}
function attach(raw,p,policy=VERSION){
  const profile=normalize(raw,p,policy);
  return {...p,gallery_profile:{...profile,profile_sha256:crypto.createHash('sha256').update(JSON.stringify(profile)).digest('hex')}};
}
module.exports={VERSION,CURRENT_VERSION,SCHEMA,SCHEMA_V2,INSTRUCTIONS,version,contract,enabled,normalize,attach};

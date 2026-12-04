'use strict';
// ROUTE v3 no-cost entity-aligned Wikimedia/Openverse *metadata* scouting.
// Never download photos, clear licenses, assert photo identity or publish.
const {pinnedFetch}=require('./route-public-https.cjs');
const commons=require('./route-commons-media.cjs');
const wd=require('./route-smart-source-discovery.cjs');
const source=require('./route-area-source-fetch.cjs');
const safeWeb=require('./route-source-research.cjs');
const ENDPOINT='https://commons.wikimedia.org/w/api.php';
const OPENVERSE='https://api.openverse.org/v1/images/';
const STOP=new Set(['and','the','museum','park','city','chiang','mai','wat',
  'temple','royal','national','people','discovery','flora','center','centre','thailand']);
function normalized(s){return String(s||'').toLowerCase().normalize('NFKC')
  .replace(/\b(?:ratchaphruek|ratchapruek|rajaphruek|ratchapreuk)\b/gu,
    'rajapruek')
  .replace(/\bchedi\s+liem\b/gu,'chedi liam')
  .replace(/\bbuak\s+(?:hard|hat|had)\b/gu,'buak haad')
  .replace(/[^\p{L}\p{N}]+/gu,' ').trim();}
function distinctive(name){return normalized(name).split(' ').filter(x=>x.length>3&&!STOP.has(x));}
function nameMatch(place,label){
  if(wd.identityMatch(place,label))return true;
  const a=distinctive(place.name),b=new Set(normalized(label).split(' '));
  const overlap=a.filter(x=>b.has(x)).length;
  // Only in conjunction with strict geo-distance checks in isMatchedEntity.
  // A single rare distinctive name ("Rajapruek") may be sufficient after
  // normalizing well-known transliteration variants; never use this alone
  // as proof that the mapped venue is identical.
  return a.length===1?a[0].length>=8&&overlap===1:
    a.length>=2&&overlap>=2&&overlap/a.length>=0.65;
}
function isMatchedEntity(place,entity){
  const location=wd.wdCoordinate(entity);
  const latitude=Number(place.latitude),longitude=Number(place.longitude);
  if(!location||!Number.isFinite(latitude)||!Number.isFinite(longitude))return false;
  const km=wd.km(latitude,longitude,location.lat,location.lon);
  const area=['park','garden','national_park'].includes(
    String(place.experience?.sub||''))?5:2.5;
  const names=[...Object.values(entity.labels||{}),
    ...Object.values(entity.aliases||{}).flatMap(x=>Array.isArray(x)?x:[])]
    .map(x=>x?.value).filter(Boolean);
  return km<=area&&names.some(name=>nameMatch(place,name));
}
function sourceAliasVariants(place){
  const name=String(place.name||'').trim();
  const tags=place.source_tags||{},local={TH:'th',DE:'de',AT:'de',CH:'de',JP:'ja',VN:'vi',MY:'ms',ID:'id'}[place.country_code];
  const tagNames=['name:'+local,'name:en','official_name','alt_name','loc_name','short_name','old_name']
    .flatMap(k=>typeof tags[k]==='string'?tags[k].split(/[;,]/u):[]).map(x=>x.trim());
  const names=[name,...String(place.original_name||'').split(/[;,]/u).map(x=>x.trim()),
    ...(Array.isArray(place.aliases)?place.aliases.slice(0,5):[]),...tagNames];
  // Thai transliterations are especially inconsistent in Roman letters.
  // These are search strings only and NOT evidence of venue identity.
  const roman=name.replace(/\b(?:Ratchaphruek|Ratchapruek|Rajaphruek)\b/giu,
    'Rajapruek').replace(/\bChedi Liem\b/giu,'Chedi Liam')
    .replace(/\bBuak (?:Hard|Hat|Had)\b/giu,'Buak Haad');
  if(roman!==name){
    const present=roman.match(/^Royal Flora (.+?) Park$/iu);
    if(present)names.push('Royal Park '+present[1]);
    names.push(roman);
    if(/\bRoyal Flora\b/iu.test(roman))
      names.push(roman.replace(/\bRoyal Flora\b/iu,'Royal'));
  }
  return [...new Set(names.filter(x=>x.length>3&&x.length<=200))].slice(0,12);
}
function historicalEndedEntity(entity,{currentYear=2026}={}){
  // End dates on community-edited event entities cannot describe an
  // operating present-day venue. Never fetch their P18/P856 as a current
  // park fact simply because they share the same coordinates.
  return (entity?.claims?.P582||[]).some(claim=>{
    const time=claim?.mainsnak?.datavalue?.value?.time;
    const m=String(time||'').match(/^[+-](\d{4})-\d{2}-\d{2}T/u);
    return Boolean(m&&Number(m[1])>1800&&Number(m[1])<currentYear-4);
  });
}
function entityProperty(entity,prop,limit=5){
  return (entity?.claims?.[prop]||[]).map(x=>x?.mainsnak?.datavalue?.value)
    .filter(x=>typeof x==='string').slice(0,limit);
}
function safeCommonsTitle(raw,namespace){
  const s=String(raw||'').trim().replace(/_/g,' ');
  if(s.length<3||s.length>200||/[\u0000-\u001f#|<>]/u.test(s))return null;
  const cleaned=s.replace(/^(File|Category):/iu,'');
  if(!cleaned||/[\\]/u.test(cleaned))return null;
  return namespace+':'+cleaned;
}
function imagePlan(entity){
  return {direct_files:entityProperty(entity,'P18',3)
      .map(v=>safeCommonsTitle(v,'File')).filter(Boolean),
    categories:entityProperty(entity,'P373',2)
      .map(v=>safeCommonsTitle(v,'Category')).filter(Boolean)};
}
function metadataUrl(params){
  const u=new URL(ENDPOINT);
  for(const [k,v] of Object.entries({
    action:'query',format:'json',formatversion:'2',
    prop:'imageinfo',iiprop:'url|size|mime|sha1|extmetadata',
    iiurlwidth:'720',maxlag:'5',...params}))
    u.searchParams.set(k,String(v));
  return u.toString();
}
function commonsPlan(links,{maxCategories=1}={}){
  const requests=[];
  if(links.direct_files.length)
    requests.push({kind:'wikidata_P18',url:metadataUrl({
      titles:links.direct_files.join('|')})});
  for(const category of links.categories.slice(0,Math.min(2,maxCategories)))
    requests.push({kind:'wikidata_P373_category',url:metadataUrl({
      generator:'categorymembers',gcmtitle:category,
      gcmtype:'file',gcmlimit:12})});
  return requests;
}
function wikidataUrl(params){
  const u=new URL('https://www.wikidata.org/w/api.php');
  for(const [k,v] of Object.entries({...params,format:'json'}))
    u.searchParams.set(k,String(v));
  return u.toString();
}
function entityLanguages(place){
  const local={DE:'de',AT:'de',CH:'de|fr|it',TH:'th'}[place.country_code]||'';
  return [...new Set(['en',...local.split('|').filter(Boolean),'th'])].join('|');
}
async function resolveEntity(place,{request=wd.getWikidata,queryTerms=null,skipDirect=false}={}){
  const languages=entityLanguages(place);
  let qid=String(place.source_tags?.wikidata||place.wikidata_id||'');
  if(!skipDirect&&/^Q[1-9]\d{0,12}$/iu.test(qid)){
    qid=qid.toUpperCase();
    const direct=await request(wikidataUrl({action:'wbgetentities',ids:qid,
      props:'claims|labels|aliases|sitelinks',languages}));
    const entity=direct?.entities?.[qid];
    if(entity&&isMatchedEntity(place,entity)&&!historicalEndedEntity(entity))
      return entity;
  }
  const terms=queryTerms===null?sourceAliasVariants(place):[...new Set(queryTerms.filter(x=>typeof x==='string'&&x.trim().length>=3&&x.length<=145))];
  // New terms are search hypotheses only. All entity matches below still
  // use the original frozen venue and its independent geographic check.
  let lookedUp=0;
  for(const term of terms){
      const en=/[\u0E00-\u0E7F]/u.test(term)?'th':
        ['DE','AT','CH'].includes(place.country_code)?'de':'en';
      const search=await request(wikidataUrl({action:'wbsearchentities',
        language:en,limit:3,search:term.slice(0,105)}));
      const matches=(search?.search||[]).filter(x=>/^Q[1-9]\d{0,12}$/u.test(x.id));
      if(!matches.length)continue;
      // Search can return a misleading homonym. Fetch at most the first
      // two items and verify both OSM geolocation AND place name.
      for(const found of matches.slice(0,2)){
        if(lookedUp>=3)break;
        lookedUp++;
        const info=await request(wikidataUrl({action:'wbgetentities',
          ids:found.id,props:'claims|labels|aliases|sitelinks',languages}));
        const entity=info?.entities?.[found.id];
        if(entity&&isMatchedEntity(place,entity)&&!historicalEndedEntity(entity))
          return entity;
      }
      if(lookedUp>=3)break;
    }
  return null;
}
function entityHints(place,entity){
  if(!entity)return {wikidata_id:null,aliases:[],urls:[],images:{
    direct_files:[],categories:[]}};
  const names=[...Object.values(entity.aliases||{}).flatMap(v=>Array.isArray(v)?v:[]),
    ...Object.values(entity.labels||{})].map(x=>x?.value)
    .filter(x=>typeof x==='string'&&x.length>2);
  const urls=wd.wdSite(place,entity).filter(x=>source.safeSource(x.url))
    .map(x=>({...x,context:'Wikidata metadata name + geo match, NOT publisher verification'}));
  return {wikidata_id:entity.id,aliases:[...new Set(names)].slice(0,12),
    urls,images:imagePlan(entity)};
}
async function getCommons(url,{fetchImpl=pinnedFetch,contact}={}){
  const u=new URL(url);
  if(u.origin!=='https://commons.wikimedia.org'||u.pathname!=='/w/api.php')
    throw Error('Only Wikimedia Commons metadata API');
  const ua=commons.clientUserAgent(contact);
  const http=require('./route-luna-free-image-http.cjs');http.check('Commons');
  const response=await fetchImpl(url,{method:'GET',
    headers:{'User-Agent':ua,'Api-User-Agent':ua,Accept:'application/json'},
    signal:AbortSignal.timeout(25000)});
  if(!response.ok)throw http.error('Commons',response);
  const body=await response.text();
  if(Buffer.byteLength(body,'utf8')>1600000)throw Error('Commons response too large');
  const data=JSON.parse(body);http.apiError('Commons',data);return data;
}
// L28: registered Openverse client (free; anonymous access is throttled on
// shared runner addresses). Credentials come only from the environment
// (OPENVERSE_CLIENT_ID / OPENVERSE_CLIENT_SECRET, GitHub secrets); without
// them the anonymous request stays byte-identical. The token never enters a
// request fingerprint, cache key or archive.
const OPENVERSE_TOKEN='https://api.openverse.org/v1/auth_tokens/token/';
let openverseToken=null;
// The token request is a POST with client credentials to the fixed Openverse
// host, which the public-source pinnedFetch deliberately refuses; it uses the
// platform fetch.
async function openverseAuth({fetchImpl=(...a)=>fetch(...a),env=process.env,now=Date.now()}={}){
  const id=String(env.OPENVERSE_CLIENT_ID||"").trim(),secret=String(env.OPENVERSE_CLIENT_SECRET||"").trim();
  if(!id||!secret)return null;
  if(openverseToken&&openverseToken.id===id&&openverseToken.until>now)return openverseToken.value;
  try{
    const response=await fetchImpl(OPENVERSE_TOKEN,{method:'POST',
      headers:{'Content-Type':'application/x-www-form-urlencoded',Accept:'application/json'},
      body:new URLSearchParams({grant_type:'client_credentials',client_id:id,client_secret:secret}).toString(),
      signal:AbortSignal.timeout(15000)});
    if(!response.ok)return null;
    const data=JSON.parse(await response.text());
    if(typeof data?.access_token!=='string'||!data.access_token)return null;
    const life=Number.isFinite(data.expires_in)?data.expires_in:3600;
    openverseToken={id,value:data.access_token,until:now+Math.max(60,life-120)*1000};
    return openverseToken.value;
  }catch{return null;}
}
async function getOpenverse(url,{fetchImpl=null,env=process.env}={}){
  const u=new URL(url);
  if(u.origin!=='https://api.openverse.org'||u.pathname!=='/v1/images/')
    throw Error('Only the public Openverse image search endpoint');
  const http=require('./route-luna-free-image-http.cjs');http.check('Openverse');
  const token=await openverseAuth({...(fetchImpl?{fetchImpl}:{}),env});
  // Anonymous: unchanged pinned public fetch. Registered: the Authorization
  // header goes only to the fixed Openverse host (pinnedFetch forbids it).
  const run=fetchImpl||(token?(...a)=>fetch(...a):pinnedFetch);
  const response=await run(url,{method:'GET',
    headers:{Accept:'application/json',
      'User-Agent':'ROUTE-Editorial-ImageScout/0.1 (https://github.com/leontattooart)',
      ...(token?{Authorization:'Bearer '+token}:{})},
    signal:AbortSignal.timeout(22000)});
  if(!response.ok)throw http.error('Openverse',response);
  const raw=await response.text();
  if(Buffer.byteLength(raw,'utf8')>1250000)throw Error('Openverse response too large');
  return JSON.parse(raw);
}
function openverseUrl(name,{page=1}={}){
  const u=new URL(OPENVERSE);u.searchParams.set('q',String(name).slice(0,155));
  u.searchParams.set('page_size','20');u.searchParams.set('page',String(page));u.searchParams.set('mature','false');
  u.searchParams.set('license_type','commercial');return u.toString();
}
// L28 (queryAnchor = the search term, new campaigns only): a result that the
// Openverse query returned but whose title/tags do not repeat the place name
// is kept as an ANCHOR for the visual reviewer instead of being dropped.
// The anchor needs the AREA (city/island, region or country) in the title or
// tags, so unrelated results of a common word ("coral") never reach the paid
// review; at most MAX_QUERY_ANCHORS per response.
const MAX_QUERY_ANCHORS=6;
function areaTokens(place){
  const raw=[place?.city,place?.region,place?.country_name,place?.country].filter(x=>typeof x==='string');
  const words=raw.flatMap(x=>x.toLowerCase().split(/[^\p{L}\p{N}]+/u)).filter(w=>w.length>=4&&!['province','district','island','islands','region','city'].includes(w));
  return [...new Set(words)];
}
function openverseCandidates(data,place,{checkedAt,queryAnchor=null}={}){
  const out=[],area=queryAnchor?areaTokens(place):[];let anchors=0;
  for(const m of Array.isArray(data?.results)?data.results.slice(0,20):[]){
    if(!m||typeof m.id!=='string'||typeof m.title!=='string')continue;
    const licensed=String(m.license||'').toLowerCase();
    if(!['cc0','by','by-sa','pdm'].includes(licensed)||m.mature===true)continue;
    if((licensed==='by'||licensed==='by-sa')&&!m.creator)continue;
    const rawLanding=m.foreign_landing_url||m.detail_url;
    let commonsFileLanding=null;
    try{
      const u=new URL(String(rawLanding||''));
      if(u.protocol==='https:'&&u.hostname==='commons.wikimedia.org'&&
        u.pathname.startsWith('/wiki/File:')&&
        !u.username&&!u.password&&u.href.length<1600)
        commonsFileLanding=u.toString();
    }catch{}
    // General source pages reject direct *.jpg paths; an original Commons
    // File: page is specifically REQUIRED for independent photo rights QA.
    // L28: Openverse often lists Commons originals as ?curid=N pages; keep
    // the page id so the ORIGINAL Commons record can be resolved.
    let commonsPageId=null;
    if(queryAnchor&&!commonsFileLanding)try{const u=new URL(String(rawLanding||''));
      if(u.protocol==='https:'&&u.hostname==='commons.wikimedia.org'&&u.pathname==='/w/index.php'&&/^\d{1,12}$/u.test(u.searchParams.get('curid')||''))commonsPageId=u.searchParams.get('curid');}catch{}
    const landing=commonsFileLanding||(commonsPageId?'https://commons.wikimedia.org/w/index.php?curid='+commonsPageId:source.safeSource(rawLanding));
    const image=safeWeb.cleanUrl(m.url),preview=safeWeb.cleanUrl(m.thumbnail);
    if(!landing||!image||!preview||!Number.isFinite(m.width)||
       !Number.isFinite(m.height)||m.width<900||m.height<580)continue;
    const placeName=nameMatch(place,m.title),textName=
      nameMatch(place,(m.title||'')+' '+(m.tags||[]).map(x=>x.name||'').join(' '));
    const anchorOnly=!placeName&&!textName;
    if(anchorOnly&&!queryAnchor)continue;
    if(anchorOnly){
      const words=new Set([m.title,...(m.tags||[]).map(x=>x?.name||'')].join(' ').toLowerCase().split(/[^\p{L}\p{N}]+/u));
      if(anchors>=MAX_QUERY_ANCHORS||!area.some(w=>words.has(w)))continue;
      anchors++;
    }
    const version=String(m.license_version||'').replace(/[^\d.]/g,'').slice(0,8);
    const rights=String(m.license_url||'');
    if(!/^https:\/\/creativecommons\.org\//iu.test(rights))continue;
    const signals=commons.matchSignals(place,m.title,m.title);
    out.push({id:'openverse:'+m.id,provider:'openverse',
      discovery_origin:'openverse_title_and_tag_name_match',
      source_url:landing,asset_url:image,preview_url:preview,
      file_title:m.title,description_hint:m.title,
      width:m.width,height:m.height,license:licensed.toUpperCase()+
        (version?'-'+version:''),
      license_url:rights,author:String(m.creator||'').slice(0,200)||null,
      attribution:String(m.attribution||'').slice(0,350)||null,
      ...signals,identity_status:'name_match_requires_visual_review',
      ...(commonsPageId?{commons_pageid:commonsPageId}:{}),
      ...(anchorOnly?{discovery_origin:'openverse_query_anchor',identity_status:'anchor_requires_visual_review',
        identity_anchors:['openverse_query:'+String(queryAnchor).slice(0,120)]}:{}),
      place_identity_checked:false,file_level_rights_verified:false,
      license_checked:false,editor_approved:false,
      checked_at:checkedAt||new Date().toISOString(),
      publication_allowed:false,
      license_metadata_status:'plausible_license_metadata_needs_human_check',
      notes:'Openverse aggregate licensing is not original-file clearance; verify original URL, attribution and exact venue depiction.'});
  }
  return out;
}
function directCandidates(raw,place,origin,checkedAt){
  const candidates=commons.fromApi(raw,place,{checkedAt});
  return candidates.map(c=>({...c,discovery_origin:origin,
    // P18/P373 are a community association, NOT a license or motif approval.
    // A generic Commons text result never inherits that higher-confidence
    // association; its own title must plausibly describe this very place.
    identity_status:['wikidata_P18','wikidata_P373_category'].includes(origin)&&
      c.identity_status==='weak_or_ambiguous_name_match'?
      'wikidata_associated_photo_requires_visual_review':c.identity_status,
    identity_risk_flags:origin==='commons_text'?c.identity_risk_flags:[
      ...c.identity_risk_flags,
      'wikidata_community_association_not_a_visual_verification'],
    place_identity_checked:false,license_checked:false,
    editor_approved:false,publication_allowed:false}));
}
function pickOne(candidates,{usedIds=new Set()}={}){
  const unique=new Map();
  for(const c of candidates){
    if(!c||usedIds.has(c.id)||!c.license||c.has_rights_warning||
      c.license_metadata_status!=='plausible_license_metadata_needs_human_check'||
      !['name_match_requires_visual_review',
        'wikidata_associated_photo_requires_visual_review'].includes(c.identity_status))continue;
    const old=unique.get(c.id);
    if(!old||c.relevance_score>old.relevance_score)unique.set(c.id,c);
  }
  const all=[...unique.values()].sort((a,b)=>{
    const rank=x=>x.discovery_origin==='wikidata_P18'?100:
      x.discovery_origin==='wikidata_P373_category'?55:
      x.provider==='wikimedia_commons'?35:15;
    return rank(b)-rank(a)||b.relevance_score-a.relevance_score;
  });
  return {one_candidate:all[0]||null,alternatives:all.slice(1,8),
    plausible_count:all.length,approved_count:0};
}
module.exports={ENDPOINT,OPENVERSE,nameMatch,isMatchedEntity,sourceAliasVariants,
  historicalEndedEntity,entityProperty,
  safeCommonsTitle,imagePlan,metadataUrl,commonsPlan,wikidataUrl,
  resolveEntity,entityHints,getCommons,getOpenverse,openverseAuth,openverseUrl,
  openverseCandidates,areaTokens,MAX_QUERY_ANCHORS,directCandidates,pickOne};

'use strict';
const fs=require('node:fs'),path=require('node:path'),{isDeepStrictEqual:eq}=require('node:util');
const {atomic,read}=require('../route-area-review.cjs'),identity=require('./route-luna-unique-ready.cjs'),clock=require('./route-luna-time-budget.cjs'),{pinnedFetch}=require('./route-public-https.cjs');
const SCOPE='BODENSEE_DE_AT_CH_V1',ENVELOPE='ZZ',COUNTRIES=Object.freeze(['DE','AT','CH']),AREA_ID='bodensee-regional-fixed-eur100-20261129-round7',AUTH='BODENSEE_REGIONAL_R7_EUR1_ONCE';
// L20.3: round 8 is a NEW authorized campaign identity. R7 stays readable and unchanged.
const AREA_ID_R8='bodensee-regional-fixed-eur100-40min-adaptive-round8',AUTH_R8='BODENSEE_REGIONAL_R8_L20_3_ADAPTIVE_EUR1_ONCE';
// L21: round 9 – first live test of focused discovery (L21.1) and L21.3/L21.5.
const AREA_ID_R9='bodensee-regional-fixed-eur100-40min-adaptive-round9',AUTH_R9='BODENSEE_REGIONAL_R9_L21_FOCUSED_EUR1_ONCE';
const AREA_ID_R10='bodensee-regional-fixed-eur100-40min-adaptive-round10',AUTH_R10='BODENSEE_REGIONAL_R10_L21_FULL_EUR1_ONCE';
// Round 11: first multi-package scale test. Ten places as TWO independent
// fixed-five packages (EUR 1 / 40 min each) that run in parallel on disjoint
// geographic partitions of the unchanged windows. One authorization covers both.
const AREA_ID_R11_WEST='bodensee-regional-fixed-eur100-40min-adaptive-round11-west',AREA_ID_R11_EAST='bodensee-regional-fixed-eur100-40min-adaptive-round11-east',AUTH_R11='BODENSEE_REGIONAL_R11_TWO_PACKAGES_EUR2_ONCE';
// Round 12: the same two-package scale test as R11, now with every L24 (scale
// resilience) and L25 (image identity) improvement. R7-R11 are excluded.
const AREA_ID_R12_WEST='bodensee-regional-fixed-eur100-40min-adaptive-round12-west',AREA_ID_R12_EAST='bodensee-regional-fixed-eur100-40min-adaptive-round12-east',AUTH_R12='BODENSEE_REGIONAL_R12_TWO_PACKAGES_EUR2_ONCE';
const AREA_IDS=Object.freeze([AREA_ID,AREA_ID_R8,AREA_ID_R9,AREA_ID_R10,AREA_ID_R11_WEST,AREA_ID_R11_EAST,AREA_ID_R12_WEST,AREA_ID_R12_EAST]);
const ROUND_AREA=Object.freeze({7:AREA_ID,8:AREA_ID_R8,9:AREA_ID_R9,10:AREA_ID_R10}),ROUND_AUTH=Object.freeze({[AREA_ID]:AUTH,[AREA_ID_R8]:AUTH_R8,[AREA_ID_R9]:AUTH_R9,[AREA_ID_R10]:AUTH_R10,[AREA_ID_R11_WEST]:AUTH_R11,[AREA_ID_R11_EAST]:AUTH_R11,[AREA_ID_R12_WEST]:AUTH_R12,[AREA_ID_R12_EAST]:AUTH_R12});
// Partitioned rounds: partition -> area id. A round is single-package unless listed here.
const ROUND_PARTITIONS=Object.freeze({11:Object.freeze({west:AREA_ID_R11_WEST,east:AREA_ID_R11_EAST}),12:Object.freeze({west:AREA_ID_R12_WEST,east:AREA_ID_R12_EAST})});
const roundAreaIds=round=>ROUND_PARTITIONS[round]?Object.values(ROUND_PARTITIONS[round]):ROUND_AREA[round]?[ROUND_AREA[round]]:[];
const roundOf=id=>Number(Object.keys({...ROUND_AREA,...ROUND_PARTITIONS}).find(n=>roundAreaIds(Number(n)).includes(id)));
const BOXES=[[47.63,8.80,47.79,9.25],[47.62,9.20,47.83,9.48],[47.52,9.40,47.72,9.80],[47.40,9.55,47.60,9.84],[47.45,9.20,47.64,9.64],[47.57,8.80,47.71,9.24]];
// L21.1: one search subarea per existing window (same order as BOXES).
// Municipalities are SEARCH HINTS only; the window stays authoritative and
// independent country/geo checks are unchanged.
const SUBAREAS=Object.freeze([
 {key:'untersee_hegau',label:'Westlicher Bodensee, Untersee und Hegau',municipalities:['Radolfzell','Singen','Reichenau','Allensbach','Öhningen','Gaienhofen','Moos','Überlingen','Sipplingen','Bodman-Ludwigshafen']},
 {key:'nordufer_mitte',label:'Nordufer zwischen Uhldingen und Friedrichshafen mit Hinterland',municipalities:['Meersburg','Uhldingen-Mühlhofen','Hagnau','Immenstaad','Friedrichshafen','Markdorf','Salem','Stetten','Daisendorf']},
 {key:'ostufer_lindau',label:'Ostufer zwischen Langenargen und Lindau',municipalities:['Langenargen','Kressbronn','Nonnenhorn','Wasserburg','Lindau','Eriskirch','Tettnang']},
 {key:'vorarlberg_rheintal',label:'Vorarlberger Bodenseeufer und unteres Rheintal',municipalities:['Bregenz','Hard','Lochau','Fußach','Höchst','Lustenau','Gaißau','Rheineck','St. Margrethen','Thal']},
 {key:'thurgau_stgallen_ufer',label:'Schweizer Südufer im Thurgau und St. Gallen',municipalities:['Romanshorn','Arbon','Rorschach','Goldach','Altnau','Güttingen','Uttwil','Münsterlingen','Horn','Steinach']},
 {key:'untersee_sued',label:'Schweizer Untersee-Ufer und Kreuzlingen',municipalities:['Kreuzlingen','Tägerwilen','Gottlieben','Ermatingen','Salenstein','Berlingen','Steckborn','Mammern','Stein am Rhein']}
]);
// Disjoint package partitions over the SAME windows (indices into BOXES/SUBAREAS).
// Every point belongs to exactly one partition: the first window that contains it decides.
const PARTITIONS=Object.freeze({west:Object.freeze([0,1,5]),east:Object.freeze([2,3,4])});
function partitionOf(p){
 const i=BOXES.findIndex(([s,w,n,e])=>p?.latitude>=s&&p?.latitude<=n&&p?.longitude>=w&&p?.longitude<=e);
 return i<0?null:Object.keys(PARTITIONS).find(k=>PARTITIONS[k].includes(i));
}
const active=x=>x?.regional_scope===SCOPE;
function assertEnvelope(x){
 if(x?.country_code===ENVELOPE||x?.regional_scope!==undefined){
  if(!active(x)||x.country_code!==ENVELOPE||!eq(x.allowed_country_codes,COUNTRIES)||x.area_id!==undefined&&!AREA_IDS.includes(x.area_id))throw Error('Invalid regional Bodensee envelope');
 }
 return active(x);
}
function assertArea(x){
 if(!assertEnvelope(x))return false;
 if(!eq(x.boxes,BOXES)||!eq(x.expansion_boxes,[])||x.publication_allowed!==false)throw Error('Invalid regional geographic windows');
 const parts=ROUND_PARTITIONS[roundOf(x.area_id)];
 if(parts?Object.entries(parts).find(([,id])=>id===x.area_id)?.[0]!==x.partition:x.partition!==undefined)throw Error('Invalid regional package partition');
 return true;
}
// A partitioned package only admits candidates of its own partition.
function inPartition(p,area){return area?.partition===undefined||partitionOf(p)===area.partition;}
function fields(x){return active(x)?{regional_scope:SCOPE,allowed_country_codes:[...COUNTRIES]}:{};}
function contains(p){return Number.isFinite(p.latitude)&&Number.isFinite(p.longitude)&&BOXES.some(([s,w,n,e])=>p.latitude>=s&&p.latitude<=n&&p.longitude>=w&&p.longitude<=e);}
function candidate(p){return Boolean(p&&COUNTRIES.includes(p.country_code)&&contains(p)&&typeof p.city==='string'&&p.city.trim().length>=2&&typeof p.region==='string'&&p.region.trim().length>=2);}
function urlFor(p){const u=new URL('https://nominatim.openstreetmap.org/reverse');for(const [k,v] of Object.entries({format:'jsonv2',lat:p.latitude,lon:p.longitude,zoom:10,addressdetails:1}))u.searchParams.set(k,String(v));return u.toString();}
function verified(p){const g=p?.regional_country_witness;return candidate(p)&&g?.schema===1&&g.provider==='OpenStreetMap Nominatim reverse'&&g.country_code===p.country_code&&g.latitude===p.latitude&&g.longitude===p.longitude&&g.source_url===urlFor(p)&&g.coordinates_are_discovery_hypothesis===true&&g.publication_allowed===false;}
function assertSeed(seed){
 if(!assertEnvelope(seed))return false;
 if(seed.fixed_five_deep_research!==true||seed.independent_place_budget!==true||seed.continuation_v2!==true||seed.national_proportional_cohort===true||seed.goal!==5||seed.publication_allowed!==false||!Array.isArray(seed.candidates)||seed.candidates.length>5||!seed.candidates.every(verified))throw Error('Invalid independently country-checked regional fixed-five seed');
 return true;
}
function duplicate(p,rows){const names=new Set(identity.names(p)),urls=new Set(identity.urls(p));return rows.some(x=>identity.names(x).some(n=>names.has(n))||identity.urls(x).some(u=>urls.has(u))||identity.duplicateAssessment(p,x).kind!=='different');}
let lastStart=0;
async function verifyCountry(root,p,{request=pinnedFetch,sleep=ms=>new Promise(r=>setTimeout(r,ms)),now=Date.now}={}){
 if(!candidate(p))return null;
 const file=path.join(root,'luna-regional-country-witnesses.json'),cache=fs.existsSync(file)?read(file):{schema:1,entries:{},publication_allowed:false};
 const key=p.candidate_ref,old=cache.entries[key];
 if(old){if(old.country_code!==p.country_code||old.latitude!==p.latitude||old.longitude!==p.longitude)return null;const cached={...p,regional_country_witness:old.witness};return old.status==='country_matched'&&verified(cached)?cached:null;}
 if(clock.expired())return null;
 const wait=Math.max(0,lastStart+1100-now());if(wait)await sleep(wait);lastStart=now();
 const url=urlFor(p);let result;
 try{const response=await request(url,{method:'GET',headers:{Accept:'application/json','User-Agent':'ROUTE-Research/0.1 (https://github.com/leontattooart)'},signal:AbortSignal.timeout(12000)});if(!response.ok)throw Error('HTTP '+response.status);const raw=await response.text();if(Buffer.byteLength(raw)>100000)throw Error('response too large');result=JSON.parse(raw);}
 catch(e){cache.entries[key]={status:'country_lookup_unavailable',country_code:p.country_code,latitude:p.latitude,longitude:p.longitude,error:String(e.message).slice(0,100)};atomic(file,cache);return null;}
 const country=String(result?.address?.country_code||'').toUpperCase(),matched=country===p.country_code;
 const witness={schema:1,provider:'OpenStreetMap Nominatim reverse',source_url:url,country_code:country,latitude:p.latitude,longitude:p.longitude,coordinates_are_discovery_hypothesis:true,publication_allowed:false,checked_at:new Date().toISOString()};
 cache.entries[key]={status:matched?'country_matched':'country_mismatch',country_code:p.country_code,latitude:p.latitude,longitude:p.longitude,witness};atomic(file,cache);
 return matched?{...p,regional_country_witness:witness}:null;
}
// L24.2: the independent reverse check said the coordinates lie in another country.
function countryMismatch(root,p){
 const file=path.join(root,'luna-regional-country-witnesses.json');
 return fs.existsSync(file)&&read(file).entries?.[p?.candidate_ref]?.status==='country_mismatch';
}
// L24.2: free coordinate correction by NAME (OpenStreetMap Nominatim search,
// bounded to the regional windows and the claimed country). Only an
// unambiguous, name-matching hit near the hypothesis is returned; it is a new
// hypothesis that must pass every unchanged independent check again.
const GENERIC=new Set(['museum','schloss','park','kirche','strand','strandbad','garten','burg','aussichtspunkt','insel','hafen','see','turm','kapelle','kloster','haus','platz','und','der','die','das','am','im','an','auf','bei','von','zum','zur']);
// L24.2b (country areas, e.g. Koh Samui): English/Thai type words and the
// area's own place names never identify a place either.
const GENERIC_INTL=new Set(['beach','temple','waterfall','waterfalls','viewpoint','view','point','island','islands','market','garden','gardens','museum','resort','rock','rocks','cape','mountain','hill','shrine','pagoda','statue','buddha','monastery','village','street','road','walking','night','tour','trail','farm','lake','pier','bay','park','with','from','national','marine','koh','thailand']);
const tokens=(s,extra)=>String(s||'').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/gu,'').replace(/ß/gu,'ss').split(/[^a-z0-9]+/u).filter(t=>t.length>=4&&!GENERIC.has(t)&&!extra?.has(t));
const km=(a,b)=>{const R=6371,r=x=>x*Math.PI/180,dl=r(b.latitude-a.latitude),dn=r(b.longitude-a.longitude);const h=Math.sin(dl/2)**2+Math.cos(r(a.latitude))*Math.cos(r(b.latitude))*Math.sin(dn/2)**2;return 2*R*Math.asin(Math.sqrt(h));};
// `area` (country areas only): bounded to the area's own AND the other
// package's windows (so a place that really lies in the other half is found
// there and stays rejected) and to the area's country. Regional (Bodensee)
// calls pass no area and are byte-identical to L24.2.
function searchUrl(p,area){
 const boxes=area?[...area.boxes,...(area.expansion_boxes||[]),...(area.foreign_package_boxes||[])]:BOXES;
 const u=new URL('https://nominatim.openstreetmap.org/search'),west=Math.min(...boxes.map(b=>b[1])),east=Math.max(...boxes.map(b=>b[3])),south=Math.min(...boxes.map(b=>b[0])),north=Math.max(...boxes.map(b=>b[2]));
 for(const [k,v] of Object.entries({format:'jsonv2',q:[p.local_name||p.name,area?area.city:p.city].filter(Boolean).join(', '),countrycodes:String(area?area.country_code:p.country_code||'').toLowerCase(),limit:5,viewbox:[west,north,east,south].join(','),bounded:1}))u.searchParams.set(k,String(v));
 return u.toString();
}
function chooseRepair(p,results,area){
 const extra=area?new Set([...GENERIC_INTL,...tokens([area.city,area.region,area.country_name].join(' '))]):null;
 const want=new Set([...tokens(p.name,extra),...tokens(p.local_name,extra)]);if(!want.size||!Array.isArray(results))return null;
 const hits=results.map(x=>({x,latitude:Number(x?.lat),longitude:Number(x?.lon)})).filter(h=>Number.isFinite(h.latitude)&&Number.isFinite(h.longitude)&&
  tokens([h.x?.name,String(h.x?.display_name||'').split(',')[0]].join(' '),extra).some(t=>want.has(t)));
 if(!hits.length||hits.some(h=>km(h,hits[0])>2))return null; // no match or ambiguous
 const h=hits[0];
 if(Number.isFinite(p.latitude)&&Number.isFinite(p.longitude)&&km(h,p)>20)return null; // not a correction of THIS hypothesis
 return {latitude:Number(h.latitude.toFixed(5)),longitude:Number(h.longitude.toFixed(5)),osm_name:String(h.x?.name||'').slice(0,120),distance_km:Number(km(h,p).toFixed(2))};
}
async function repairCoordinates(root,p,{area,request=pinnedFetch,sleep=ms=>new Promise(r=>setTimeout(r,ms)),now=Date.now}={}){
 if(area?!(typeof area.country_code==='string'&&/^[A-Z]{2}$/u.test(area.country_code)&&Array.isArray(area.boxes)&&area.boxes.length&&!assertEnvelope(area)):!COUNTRIES.includes(p?.country_code))return null;
 if(typeof p?.name!=='string')return null;
 const file=path.join(root,'luna-regional-coordinate-repairs.json'),cache=fs.existsSync(file)?read(file):{schema:1,entries:{},publication_allowed:false};
 const url=searchUrl(p,area),key=require('node:crypto').createHash('sha256').update(url+'|'+p.latitude+'|'+p.longitude).digest('hex').slice(0,32);
 if(cache.entries[key])return cache.entries[key].repair||null;
 if(clock.expired())return null;
 const wait=Math.max(0,lastStart+1100-now());if(wait)await sleep(wait);lastStart=now();
 let repair=null,status;
 try{const response=await request(url,{method:'GET',headers:{Accept:'application/json','User-Agent':'ROUTE-Research/0.1 (https://github.com/leontattooart)'},signal:AbortSignal.timeout(12000)});if(!response.ok)throw Error('HTTP '+response.status);const raw=await response.text();if(Buffer.byteLength(raw)>200000)throw Error('response too large');
  const pick=chooseRepair(p,JSON.parse(raw),area);status=pick?'unique_name_match':'no_unique_name_match';
  if(pick)repair={...pick,source_url:url,provider:'OpenStreetMap Nominatim search',coordinates_are_discovery_hypothesis:true,publication_allowed:false};}
 catch(e){status='search_unavailable';}
 cache.entries[key]={status,name:p.name.slice(0,120),from:[p.latitude,p.longitude],repair,checked_at:new Date().toISOString()};atomic(file,cache);
 return repair;
}
function inputs({round=7,priorCampaigns=[],partition}={}){
 const parts=ROUND_PARTITIONS[round];
 if(!(parts?parts[partition]:ROUND_AREA[round]&&partition===undefined)||round===7&&priorCampaigns.length)throw Error('Unknown regional round');
 const areaId=parts?parts[partition]:ROUND_AREA[round];
 const base='editorial/',plan=read(base+'route-germany-bodensee-five-category-plan.json'),inventory=read(base+'route-germany-bodensee-known-poi-inventory.json'),history=read(base+'route-germany-bodensee-research-history.json');
 const area={schema:1,area_id:areaId,country_code:ENVELOPE,country_name:'Bodenseeregion (Deutschland, Österreich, Schweiz)',region:'Bodenseeregion',city:'Bodensee (Dreiländerregion)',...fields({regional_scope:SCOPE}),boxes:BOXES,expansion_boxes:[],category_guidance:['Natur und Wasser','Kultur und Geschichte','besondere Aktivitäten','Ortsleben und regionale Kultur'],country_scope:'Land-side attractions around Lake Constance in Germany, Austria or Switzerland. No quota. Exclude uncertain international/offshore sites.',publication_allowed:false,batch_round:round,prior_campaign_exclusion_required:true,
  ...(parts?{partition,package_subareas:PARTITIONS[partition].map(i=>SUBAREAS[i].key),parallel_packages:Object.keys(parts)}:{})};
 let regionalHistory={...history,country_code:ENVELOPE,...fields(area),complete:false,history:history.history.map(p=>({...p,country_code:'DE',reuse_rule:'exclude_until_human_review'}))};
 // L20.3: add every discovered (selected AND unselected) candidate of an
 // earlier regional campaign with its REAL country code. Read-only, no model,
 // no network; an invalid or foreign archive fails closed.
 for(const prior of priorCampaigns)regionalHistory=priorHistory(prior,regionalHistory,round);
 return {area,plan:{...plan,country_code:ENVELOPE,...fields(area)},inventory:{...inventory,country_code:ENVELOPE,...fields(area),complete:false,places:inventory.places.map(p=>({...p,country_code:'DE'}))},history:regionalHistory};
}
function priorHistory(root,history,round){
 // Only a STRICTLY EARLIER regional round can be a prior exclusion archive.
 const earlier=AREA_IDS.filter(id=>roundOf(id)<round);
 const historyDb=require('./route-luna-research-history.cjs');
 const pool=read(path.join(root,'luna-ai-candidate-pool.json')),checkpoint=read(path.join(root,'luna-ai-discovery-checkpoint.json'));
 if(!assertSeed(pool)||!earlier.includes(pool.area_id)||!Array.isArray(checkpoint.found)||!checkpoint.found.length||
    pool.candidates.some(p=>!checkpoint.found.some(q=>q.candidate_ref===p.candidate_ref))||
    checkpoint.found.some(p=>!COUNTRIES.includes(p.country_code)))throw Error('Invalid prior regional campaign archive');
 const before=history.history.length;
 // An adaptive archive (R8+) is read under its exclusive owner lock; the
 // archive is a downloaded copy, never the live campaign.
 const unlock=require('./route-luna-coordinator-mode.cjs').replacementEnabled(pool)?require('../route-area-review.cjs').lock(root):null;
 let file;try{({file}=historyDb.recordCampaign(root,{area_id:pool.area_id},history));}finally{unlock?.();}
 const {schema,country_code,complete,generated_from,auto_published,regional_scope,allowed_country_codes}=read(file);
 const next=historyDb.verify({schema,country_code,complete,generated_from,auto_published,regional_scope,allowed_country_codes,history:read(file).history});
 if(next.history.length<before||checkpoint.found.some(p=>!next.history.some(x=>x.candidate_ref===p.candidate_ref&&x.country_code===p.country_code&&x.reuse_rule!=='approved_revisit')))
  throw Error('Prior regional campaign not fully excluded');
 return {...history,history:next.history};
}
module.exports={AREA_ID_R12_WEST,AREA_ID_R12_EAST,AUTH_R12,countryMismatch,repairCoordinates,chooseRepair,searchUrl,AREA_ID_R11_WEST,AREA_ID_R11_EAST,AUTH_R11,ROUND_PARTITIONS,PARTITIONS,partitionOf,inPartition,roundOf,AREA_ID_R10,AUTH_R10,AREA_ID_R9,AUTH_R9,ROUND_AREA,ROUND_AUTH,SUBAREAS,AREA_ID_R8,AUTH_R8,AREA_IDS,priorHistory,SCOPE,ENVELOPE,COUNTRIES,AREA_ID,AUTH,BOXES,active,assertEnvelope,assertArea,fields,contains,candidate,verified,assertSeed,duplicate,verifyCountry,inputs};

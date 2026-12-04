'use strict';
// ROUTE. Commons image suggestions: metadata ONLY, never auto-approved media.
// Actual scene identity, licensing, privacy/trademark rules and edit rights
// require separate human review at the original Commons File: page.
const crypto=require('node:crypto');
const {normalizeName}=require('./route-discovery-engine.cjs');

const ENDPOINT='https://commons.wikimedia.org/w/api.php';
const ACCEPTED_LICENSE_URLS=new Map([
  ['https://creativecommons.org/publicdomain/zero/1.0/','CC0-1.0'],
  // Older canonical Commons CC licenses are possible candidates too.
  // Every version still requires file-level legal and attribution review.
  ['https://creativecommons.org/licenses/by/2.0/','CC-BY-2.0'],
  ['https://creativecommons.org/licenses/by-sa/2.0/','CC-BY-SA-2.0'],
  ['https://creativecommons.org/licenses/by/2.5/','CC-BY-2.5'],
  ['https://creativecommons.org/licenses/by-sa/2.5/','CC-BY-SA-2.5'],
  ['https://creativecommons.org/licenses/by/3.0/','CC-BY-3.0'],
  ['https://creativecommons.org/licenses/by-sa/3.0/','CC-BY-SA-3.0'],
  ['https://creativecommons.org/licenses/by/4.0/','CC-BY-4.0'],
  ['https://creativecommons.org/licenses/by-sa/4.0/','CC-BY-SA-4.0'],
  ['https://creativecommons.org/publicdomain/mark/1.0/','PDM-1.0'],
]);
const IMAGE_MIME=new Set(['image/jpeg','image/png','image/webp']);
const BAD_TITLES=/(?:\b(?:logo|icon|symbol|poster|diagram|map|floorplan|plan view|illustration|drawing|screenshot|advertisement|flag|banner|watermark)\b|โลโก้|地図|ロゴ)/iu;
// Lab specimens frequently embed the travel destination as collection locality,
// but do not depict the destination experience itself.
const SCIENTIFIC_SPECIMEN_TITLE=/\b(?:MHNT|holotype|paratype|herbarium|pinned specimen|male ventral|male dorsal|female ventral|female dorsal|museum specimen|entomology collection|taxidermy specimen|genitalia preparation)\b/iu;
// A collection locality is not a photograph of the destination itself.
// Apply this only to clear scientific collection wording, not wildlife scenes.
const SPECIMEN_METADATA=/\b(?:holotype|paratype|collected at|collecting locality|type locality|pinned specimen|museum collection specimen|herbarium sheet|taxonomic specimen|genitalia preparation)\b/iu;
// A scientific species label followed by the collection/sighting location is
// not a landscape image. Keep this narrow to scenic landscape destinations.
const TAXON_SCENIC_MISMATCH=/^[A-Z][a-z]{3,}\s+[a-z]{3,}(?:\s+\([^)]{1,60}\))?\s*[-–]\s*/u;
const SCENIC_SUBTYPES=new Set(['mountain','peak','summit','viewpoint','waterfall','trail','national_park','cave']);
function stripMarkup(text,max=240){
  return String(text??'').replace(/<[^>]*>/g,' ')
    .replace(/&nbsp;|&#160;/gi,' ')
    .replace(/&amp;/gi,'&').replace(/&quot;/gi,'"')
    .replace(/&#39;|&apos;/gi,"'")
    .replace(/[\u0000-\u001f\u007f]/g,' ')
    .replace(/\s+/g,' ').trim().slice(0,max);
}
function metaValue(meta,key,max=240){
  return stripMarkup(meta?.[key]?.value??'',max);
}
function safeHttps(input,allowedSuffix=null){
  try{
    const u=new URL(String(input||''));
    if(u.protocol!=='https:'||u.username||u.password||u.port&&u.port!=='443')return null;
    if(!u.hostname.includes('.')||u.href.length>2500)return null;
    if(allowedSuffix&&!u.hostname.toLowerCase().endsWith(allowedSuffix))return null;
    return u.href;
  }catch{return null;}
}
function licenseInfo(meta){
  const raw=metaValue(meta,'LicenseUrl',500).replace(/\/?$/,'/');
  const license=ACCEPTED_LICENSE_URLS.get(raw)||null;
  const short=metaValue(meta,'LicenseShortName',100);
  const author=metaValue(meta,'Artist',300);
  const attribution=metaValue(meta,'Attribution',320)||author;
  const restrictions=metaValue(meta,'Restrictions',180);
  const deletion=metaValue(meta,'DeletionReason',180);
  const nonFree=metaValue(meta,'NonFree',30).toLowerCase()==='true';
  const warning=deletion||nonFree||restrictions;
  const licenseUrl=license?raw:null;
  const attributionOK=license&&license.startsWith('CC-BY-')
    ? Boolean(author||attribution):true;
  return {license,license_url:licenseUrl,
    original_short_license:short||null,
    author:author||null,attribution:attribution||null,
    restrictions:restrictions||null,
    has_rights_warning:Boolean(warning),
    license_metadata_status:license&&attributionOK&&!warning?
      'plausible_license_metadata_needs_human_check':
      'unsupported_or_incomplete_license_metadata'};
}
function queryPlan(place,{maxQueries=2}={}){
  if(!Number.isInteger(maxQueries)||maxQueries<1||maxQueries>5)
    throw Error('maxQueries muss 1–5 sein.');
  if(!place||typeof place.name!=='string'||place.name.trim().length<3)
    throw Error('Bildsuche benötigt eindeutigen Ortsnamen.');
  const name=stripMarkup(place.name,90);
  const rawCity=stripMarkup(place.city,50);
  const region=stripMarkup(place.region,65);
  const unknown=/^(?:unbekannt|unknown|not known|n\/a|unspecified|none|kein ort)$/iu;
  // ROUTE's national Test3 input has city='Unbekannt' for all 30 records.
  // Do not pollute Commons text search with that literal placeholder.
  const city=rawCity&&!unknown.test(rawCity)?rawCity:
    region&&!unknown.test(region)?region:'';
  const local=[place.original_name,...(Array.isArray(place.aliases)?place.aliases:[])]
    // OSM sometimes stores multiple comma-separated names in original_name.
    // Prefer the actual Thai original over a duplicate Romanized name.
    .flatMap(x=>String(x||'').split(/[;,]/))
    .map(x=>stripMarkup(x,90)).find(x=>x.length>3&&!unknown.test(x)&&
      normalizeName(x)!==normalizeName(name));
  // First pass is the readable international name, then the original Thai
  // name / distinct alias. No placeholder, redundant query or random keyword.
  const queries=[name+(city&&!normalizeName(name).includes(normalizeName(city))?' '+city:'')];
  // The second bounded query should try the REAL local spelling. Repeating
  // the Romanized name before it previously wasted the two-query allowance.
  if(local)queries.push(local+
    (city&&!normalizeName(local).includes(normalizeName(city))?' '+city:''));
  queries.push(name);
  if(local)queries.push(local);
  const aliases=(Array.isArray(place.aliases)?place.aliases:[]).slice(0,3);
  for(const alias of aliases)if(String(alias).length>3)queries.push(String(alias));
  const uniq=[...new Set(queries.map(q=>q.slice(0,145)))];
  return uniq.slice(0,maxQueries);
}
function requestUrl(query,{count=12}={}){
  if(typeof query!=='string'||query.trim().length<3||query.length>145||
     !Number.isInteger(count)||count<1||count>25)
    throw Error('Ungültige Wikimedia-Bildsuche.');
  const p=new URLSearchParams({
    action:'query',format:'json',formatversion:'2',
    generator:'search',gsrnamespace:'6',gsrsearch:query,
    gsrlimit:String(count),gsrwhat:'text',
    prop:'imageinfo',iiprop:'url|size|mime|sha1|extmetadata',
    iiurlwidth:'720',maxlag:'5',
  });
  return ENDPOINT+'?'+p.toString();
}
function clientUserAgent(contact){
  const value=String(contact||'').trim();
  if(value.length<10||value.length>180||/[\r\n()]/.test(value)||
    !(/^https:\/\/[^\s]+/i.test(value)||/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)))
    throw Error('ROUTE_WIKIMEDIA_CONTACT benötigt echte Kontakt-URL oder E-Mail (nur serverseitig).');
  return 'ROUTE-Editorial-Media/0.1 ('+value+') NodeJS/22';
}
async function commonsSearch(query,{contact,fetchImpl=fetch,count=12}={}){
  const url=requestUrl(query,{count});
  const ua=clientUserAgent(contact);
  const http=require('./route-luna-free-image-http.cjs');http.check('Commons');
  const response=await fetchImpl(url,{
    method:'GET',redirect:'error',headers:{
      'User-Agent':ua,'Api-User-Agent':ua,'Accept':'application/json',
    },signal:AbortSignal.timeout(25000),
  });
  if(!response.ok)throw http.error('Commons',response);
  const contentLength=Number(response.headers.get('content-length'));
  if(Number.isFinite(contentLength)&&contentLength>1500000)
    throw Error('Commons-Antwort überschreitet Datenlimit.');
  const body=await response.text();
  if(Buffer.byteLength(body,'utf8')>1500000)
    throw Error('Commons-Antwort zu groß.');
  const data=JSON.parse(body);
  http.apiError('Commons',data);
  if(data.batchcomplete===undefined&&!data.query)
    throw Error('Commons lieferte kein erwartetes Abfrageformat.');
  return data;
}
// Preserve the spelling of non-Latin combining marks; the old global
// ASCII-friendly normalizer erases meaning in Thai. Search hints are not proof.
function mediaName(value){
 return String(value||'').normalize('NFKD').toLowerCase()
   .replace(/\p{Script=Latin}\p{M}+/gu,x=>x.normalize('NFD').replace(/\p{M}/gu,''))
   .normalize('NFC').replace(/[^\p{L}\p{N}\p{M}]+/gu,' ').trim().replace(/\s+/gu,' ');
}
function matchSignals(place,title,description=''){
  const name=mediaName(place.name);
  const rawAliases=[place.name,...String(place.original_name||'').split(/[;,]/u),...(place.aliases||[])];
  const aliases=rawAliases.map(mediaName).filter(x=>x.length>=4);
  const text=mediaName(title+' '+description.slice(0,140));
  const filename=mediaName(title);
  const exact=aliases.some(a=>(' '+filename+' ').includes(' '+a+' '));
  const words=name.split(' ').filter(w=>w.length>=3);
  const overlap=words.length?words.filter(w=>filename.split(' ').includes(w)).length/words.length:0;
  const metadata=mediaName(description);
  const filenameLocal=mediaName(title);
  const exactLocal=rawAliases.map(mediaName).filter(a=>a.length>=4)
    .some(a=>(' '+filenameLocal+' ').includes(' '+a+' '));
  // A full specific name in the original file description can be a useful
  // lead even when its filename is DSC_1234. Never infer identity or rights.
  const descriptive=rawAliases.map(mediaName).filter(a=>a.length>=5&&
    !/^(?:museum|temple|garden|park|church|castle|beach|national park|วัด)$/iu.test(a))
    .some(a=>(' '+metadata+' ').includes(' '+a+' '));
  const nameEvidence=exact||exactLocal||descriptive||words.length>=2&&overlap>=0.8;
  const unknown=/^(?:unbekannt|unknown|not known|n\/a|unspecified|none|kein ort)$/iu;
  const locations=[place.city,place.region].map(x=>normalizeName(x))
    .filter(x=>x.length>=3&&!unknown.test(x));
  const regionMatches=locations.some(x=>text.includes(x));
  return {name_in_filename:exact||exactLocal,name_in_description:descriptive,name_overlap:Number(overlap.toFixed(2)),
    city_in_metadata:regionMatches,
    relevance_score:Number((exact||exactLocal?6:descriptive?3:0)+(nameEvidence?2:0)+
      (regionMatches?1:0)+(Math.min(1,overlap)*2)).toFixed(2),
    identity_status:nameEvidence?'name_match_requires_visual_review':
      'weak_or_ambiguous_name_match'};
}
// L24.8: free, metadata-only contradiction checks BEFORE paid visual review.
// Only clear contradictions are reported; uncertain images stay eligible.
function wordsOf(value){return mediaName(value).split(' ').filter(Boolean);}
function placeWords(place){
  return new Set([place.name,place.original_name,place.local_name,place.city,place.region,...(place.aliases||[])]
    .flatMap(x=>wordsOf(String(x||'').replace(/[;,]/gu,' '))));
}
// The full specific name (not just a generic part such as "Seepark") is present.
function fullNameIn(place,text){
  const have=new Set(wordsOf(text));
  const words=wordsOf(place.name).filter(w=>w.length>=3);
  if(words.length&&words.filter(w=>have.has(w)).length/words.length>=0.8)return true;
  const t=' '+wordsOf(text).join(' ')+' ';
  return [place.name,place.original_name,...(place.aliases||[])].map(x=>wordsOf(x).join(' '))
    .some(a=>a.split(' ').length>=2&&t.includes(' '+a+' '));
}
// Capitalised words of a title that are not part of this place's own name,
// city or region: in "Seepark Freiburg" -> ["Freiburg"].
// Disambiguation position only (Commons naming style), not every noun:
// "(Q)" -> ", Q" -> capitalised word after the shared name part -> word before it.
function otherQualifiers(place,title){
  const own=placeWords(place),t=String(title||'').replace(/^Category:/u,'');
  const caps=x=>String(x||'').split(/[^\p{L}\p{N}]+/u).filter(w=>w.length>=4&&/^\p{Lu}/u.test(w)&&!own.has(mediaName(w)));
  const paren=t.match(/\(([^)]+)\)/u);if(paren&&caps(paren[1]).length)return caps(paren[1]).slice(0,3);
  const comma=t.split(',');if(comma.length>1&&caps(comma.at(-1)).length)return caps(comma.at(-1)).slice(0,3);
  const parts=t.split(/[^\p{L}\p{N}]+/u).filter(Boolean),i=parts.findIndex(w=>own.has(mediaName(w)));
  if(i<0)return [];
  const after=parts.slice(i+1).find(w=>!own.has(mediaName(w)));
  if(after&&caps(after).length)return caps(after);
  const before=parts.slice(0,i).reverse().find(w=>!own.has(mediaName(w)));
  return before&&caps(before).length?caps(before):[];
}
// A Commons category is used as an image source only when it carries the full
// specific name or the place's city/region; a generic part alone is not enough.
function specificCategory(place,title){
  const name=String(title||'').replace(/^Category:/u,'');
  const s=matchSignals(place,name);
  if(s.identity_status!=='name_match_requires_visual_review')return {accept:false,reason:'no_name_match',qualifiers:[]};
  if(fullNameIn(place,name)||s.city_in_metadata)return {accept:true,qualifiers:[]};
  return {accept:false,reason:'generic_name_part_names_other_place',qualifiers:otherQualifiers(place,name)};
}
function kmBetween(a,b){const R=6371,r=x=>x*Math.PI/180,dl=r(b[0]-a[0]),dn=r(b[1]-a[1]);const h=Math.sin(dl/2)**2+Math.cos(r(a[0]))*Math.cos(r(b[0]))*Math.sin(dn/2)**2;return 2*R*Math.asin(Math.sqrt(h));}
const CAMERA_FAR_KM=25;
function metadataContradiction(place,c,{qualifiers=[]}={}){
  const text0=[String(c?.file_title||'').replace(/^File:/u,''),c?.object_name_hint,c?.description_hint].filter(Boolean).join(' ');
  // The place's own municipality is named: never a clear contradiction (a region alone is too broad).
  const city=wordsOf(place?.city).find(w=>w.length>=4);
  if(city&&wordsOf(text0).includes(city))return null;
  if(Number.isFinite(c?.camera_latitude)&&Number.isFinite(c?.camera_longitude)&&Number.isFinite(place?.latitude)&&Number.isFinite(place?.longitude)){
    const d=kmBetween([place.latitude,place.longitude],[c.camera_latitude,c.camera_longitude]);
    if(d>CAMERA_FAR_KM)return {kind:'camera_location_far_from_place',distance_km:Number(d.toFixed(1))};
  }
  const text=text0;
  if(fullNameIn(place,text))return null;
  const have=wordsOf(text);
  for(const q of qualifiers){
    const k=mediaName(q);if(k.length<4||placeWords(place).has(k))continue;
    // "Seepark Freiburg", "Freiburger Seepark", "Freiburgs Seepark"
    if(have.some(w=>w===k||w===k+'er'||w===k+'s'))return {kind:'metadata_names_other_same_name_place',qualifier:q};
  }
  return null;
}
function candidateFromPage(page,place,{checkedAt}={}){
  if(!page||page.ns!==6||typeof page.title!=='string'||
    !page.title.startsWith('File:'))return null;
  const info=page.imageinfo?.[0];
  if(!info||!IMAGE_MIME.has(info.mime)||Number(info.width)<1000||
    Number(info.height)<650||!safeHttps(info.url)||!safeHttps(info.thumburl))return null;
  const source=safeHttps(info.descriptionurl,'.wikimedia.org');
  if(!source)return null;
  const name=stripMarkup(page.title.slice(5),220);
  if(BAD_TITLES.test(name)||SCIENTIFIC_SPECIMEN_TITLE.test(name))return null;
  if(SCENIC_SUBTYPES.has(String(place.experience?.sub||'').toLowerCase())&&
     TAXON_SCENIC_MISMATCH.test(name))return null;
  const meta=info.extmetadata||{};
  const lic=licenseInfo(meta);
  const description=metaValue(meta,'ImageDescription',320);
  const objectName=metaValue(meta,'ObjectName',150);
  if(SPECIMEN_METADATA.test(description+' '+objectName))return null;
  const signals=matchSignals(place,name+' '+objectName,description);
  // L24.8: camera location from the SAME already fetched metadata (no request).
  const gps=k=>{const raw=String(meta?.[k]?.value??'').trim();if(!/^-?\d+(?:\.\d+)?$/u.test(raw))return null;const v=Number(raw);return Math.abs(v)<=180?v:null;};
  const camera=place?.capture_camera_location===true&&gps('GPSLatitude')!==null&&gps('GPSLongitude')!==null?
    {camera_latitude:gps('GPSLatitude'),camera_longitude:gps('GPSLongitude')}:{};
  const sha=String(info.sha1||'').toLowerCase();
  const supportedHash=/^[a-z0-9]{20,40}$/.test(sha);
  const id=supportedHash?'commons:'+sha:
    'commons-title:'+crypto.createHash('sha256').update(page.title).digest('hex').slice(0,32);
  const reuseCandidate=Boolean(lic.license&&lic.license_metadata_status===
    'plausible_license_metadata_needs_human_check');
  const risks=[];
  if(!signals.name_in_filename)risks.push('alias_or_partial_name_requires_place_identity_review');
  if(!signals.city_in_metadata)risks.push('geographic_context_not_confirmed_by_metadata');
  if(!description)risks.push('no_image_description');
  return {id,provider:'wikimedia_commons',
    commons_page_id:Number.isInteger(page.pageid)?page.pageid:null,
    file_title:page.title,file_sha1:supportedHash?sha:null,
    source_url:source,asset_url:info.url,preview_url:info.thumburl,
    width:info.width,height:info.height,mime:info.mime,
    description_hint:description||null,object_name_hint:objectName||null,
    ...camera,...lic,...signals,identity_risk_flags:risks,license_status:reuseCandidate?
      'metadata_candidate_not_legally_verified':'metadata_incomplete_or_restricted',
    license_checked:false,place_identity_checked:false,editor_approved:false,
    reviewed_by:null,checked_at:checkedAt||new Date().toISOString(),
    publication_allowed:false,
    notes:'Foto-/Motividentität, Lizenzversion, Urheber, Namensnennung, Bearbeitungen und weitere Rechte vor Verwendung manuell prüfen.'};
}
function fromApi(data,place,{checkedAt}={}){
  const pages=data?.query?.pages;
  if(!Array.isArray(pages))return [];
  const found=[];
  for(const page of pages){
    const candidate=candidateFromPage(page,place,{checkedAt});
    if(candidate)found.push(candidate);
  }
  return found;
}
function shortlist(candidates,{target=5,usedIds=new Set(),place=null}={}){
  if(!Number.isInteger(target)||target<3||target>5)
    throw Error('Zielauswahl muss zwischen 3 und 5 Fotos liegen.');
  const unique=new Map();
  for(const c of candidates){
    if(!c||typeof c.id!=='string'||usedIds.has(c.id))continue;
    const before=unique.get(c.id);
    if(!before||c.relevance_score>before.relevance_score)unique.set(c.id,c);
  }
  const motif=require('./route-luna-image-motif.cjs');
  const pool=[...unique.values()].sort((a,b)=>
    Number(Boolean(b.license))-Number(Boolean(a.license))||
    Number(Boolean(a.has_rights_warning))-Number(Boolean(b.has_rights_warning))||
    (motif.score(b,place||{})??0)-(motif.score(a,place||{})??0)||
    (motif.profileScore(b,place||{})-motif.profileScore(a,place||{}))||
    b.relevance_score-a.relevance_score||
    a.id.localeCompare(b.id));
  const picked=[],writers=new Map(),additional=[];
  for(const c of pool){
    if(picked.length>=target)break;
    if(c.license_metadata_status!=='plausible_license_metadata_needs_human_check'||
      !c.license||c.has_rights_warning||
       !['name_match_requires_visual_review','wikidata_associated_photo_requires_visual_review','openverse_indexed_original_commons_requires_visual_review',
        'human_matched_external_requires_visual_review'].includes(c.identity_status))continue;
    const author=(c.author||'unknown').toLowerCase();
    if((writers.get(author)||0)>=2){
      additional.push(c);
      continue;
    }
    picked.push(c);writers.set(author,(writers.get(author)||0)+1);
  }
  // A single local contributor may document an entire place. Keep those
  // candidates available for visual review when other contributors run out.
  picked.push(...additional.slice(0,target-picked.length));
  return {shortlist:picked,alternatives:pool.filter(x=>!picked.some(p=>p.id===x.id)),
    count:picked.length,needs_more:picked.length<3,
    availability:'candidates_not_downloaded_not_approved'};
}
module.exports={specificCategory,metadataContradiction,otherQualifiers,fullNameIn,CAMERA_FAR_KM,ENDPOINT,ACCEPTED_LICENSE_URLS,IMAGE_MIME,stripMarkup,
  licenseInfo,queryPlan,requestUrl,clientUserAgent,commonsSearch,
  mediaName,matchSignals,candidateFromPage,fromApi,shortlist};

'use strict';
// L31: the regional PHOTO ATLAS (user decision, 2026-12-03).
//
// Before Luna buys any research for an area, this module maps WHERE free,
// licensed photographs already exist inside the area's own windows
// (area.boxes, the same geometry every Luna area file already carries).
//
// Free sources only, no model, no paid call:
//  - Wikimedia Commons files with coordinates (GeoData geosearch, quadtree tiles)
//  - Wikidata items with coordinates (the place backbone: labels in every
//    language, aliases, P18 image, P373 Commons category, P31 type)
//  - Commons categories with coordinates (places without a Wikidata item)
//  - all files of each place's Commons category (not only the 12 the per-place
//    screen used to read) plus name-specific subcategories
//  - geotagged files near a place whose title names it
//
// Every photo keeps the exact Luna Commons record (route-commons-media
// candidateFromPage): same size, MIME, logo/specimen and license filters. An
// atlas link is an ASSOCIATION, never a visual or legal verification. Photos
// enter the unchanged paid visual review with the identity statuses Luna
// already knows (wikidata_associated / name_match / anchor).
//
// The atlas is built once per area (any country, any region), stored as a
// JSON file and reused by every later campaign in that area.
const crypto=require('node:crypto'),fs=require('node:fs'),path=require('node:path');
const commons=require('./route-commons-media.cjs');
const VERSION='route-luna-photo-atlas-v1';
const FILE='luna-photo-atlas.json',REF_FILE='luna-photo-atlas-ref.json';
const COMMONS='https://commons.wikimedia.org/w/api.php',WIKIDATA='https://www.wikidata.org/w/api.php';
const GEO_LIMIT=500,MAX_RADIUS_M=10000,START_CELL_DEG=0.08,MIN_CELL_DEG=0.005;
const LANGUAGES=['de','en','th','fr','it','es','nl','ja','zh','ko','ru','pt','pl','cs'];
const TIERS=Object.freeze({RICH:'rich',SUFFICIENT:'sufficient',THIN:'thin',NONE:'none'});
// Links in descending strength. P18 and Commons category are community
// associations; geo_name is a geotagged file within the place radius whose
// title or description names the place; commons_name is a Commons file
// without coordinates whose TITLE names the place and the area ("Chaweng Noi
// Beach, Koh Samui (48107254731).jpg", the R13 premium photos that no
// geosearch or category reaches); geo_anchor is location only.
const LINKS=Object.freeze(['wikidata_P18','atlas_category','atlas_geo_name','atlas_commons_name','atlas_geo_anchor','atlas_geo_pool','atlas_flickr_name']);
const STRONG=new Set(['wikidata_P18','atlas_category','atlas_geo_name','atlas_commons_name']);
const MAX_STRONG_PER_PLACE=80,MAX_POOL_PER_PLACE=40,MAX_ANCHORS_WITHOUT_VISION=8,ANCHOR_RADIUS_M=150;
// P31 types that are never visitor places (or never photo subjects of one).
const EXCLUDED_TYPES=new Set(['Q5','Q4167410','Q13406463','Q79007','Q34442','Q953806','Q3914','Q9842','Q27686',
 'Q4830453','Q783794','Q16917','Q1248784','Q55488','Q1021645','Q13226383','Q56061','Q15640612','Q2221906',
 'Q7889','Q11424','Q482994','Q7366','Q17537576','Q2334719','Q1311958','Q3241045']);
// Large-footprint subjects: photos far from the item coordinate still show it.
const NATURE_TYPES=new Set(['Q40080','Q39594','Q34038','Q8502','Q23397','Q46831','Q4022','Q22698',
 'Q46169','Q207326','Q185113','Q1107656','Q167346','Q35509','Q54050','Q131681','Q12323','Q47521','Q2080521',
 'Q1640628','Q473972','Q179049','Q1595289','Q15324','Q166735','Q194195','Q12280','Q3240715','Q1078333']);
const SETTLEMENT_TYPES=new Set(['Q486972','Q532','Q3957','Q515','Q15284','Q262166','Q1549591','Q747074','Q70208',
 'Q667509','Q1637706','Q5084','Q123705','Q1115575','Q42744322','Q116457956','Q253019','Q1076486']);
// Area-scale subjects (whole islands, archipelagos, districts): photo-rich but
// never a single visitor place; no discovery lead, no core-name match.
const AREA_TYPES=new Set(['Q23442','Q33837','Q50231','Q1077333','Q15240466','Q1620908','Q82794','Q3624078']);
const RADIUS_M=Object.freeze({nature:2500,settlement:1500,site:450,area:1500});
// Generic type words in the languages Luna works in. Removed only to compare
// the distinctive CORE of two names ("Hat Lipa Noi" = "Lipa Noi Beach").
const TYPE_WORDS=new Set(['beach','hat','ao','bay','wat','temple','koh','ko','island','viewpoint','view','point','waterfall',
 'namtok','nam','tok','museum','park','garden','gardens','market','pier','village','ban','khao','laem','cape','shrine','pagoda',
 'chedi','hill','lake','strand','strandbad','kirche','kapelle','museum','burg','schloss','see','insel','aussichtspunkt','hafen',
 'park','garten','markt','dorf','the','of','and','und','der','die','das','am','im','an','de','la','le']);

// ---------- geometry ----------
const rad=x=>x*Math.PI/180;
function km(a,b){const dl=rad(b[0]-a[0]),dn=rad(b[1]-a[1]);const h=Math.sin(dl/2)**2+Math.cos(rad(a[0]))*Math.cos(rad(b[0]))*Math.sin(dn/2)**2;return 2*6371*Math.asin(Math.sqrt(h));}
function checkBoxes(boxes){
 if(!Array.isArray(boxes)||!boxes.length||boxes.length>64)throw Error('Photo atlas needs 1-64 area windows');
 for(const b of boxes)if(!Array.isArray(b)||b.length!==4||!b.every(Number.isFinite)||b[0]>=b[2]||b[1]>=b[3]||b[0]<-90||b[2]>90||b[1]<-180||b[3]>180)
  throw Error('Invalid photo atlas window (expected [south, west, north, east])');
 return boxes.map(b=>b.map(Number));
}
const inBox=(lat,lon,[s,w,n,e])=>lat>=s&&lat<=n&&lon>=w&&lon<=e;
const inAny=(lat,lon,boxes)=>boxes.some(b=>inBox(lat,lon,b));
// Grid cells covering every window; the cell's circumscribed circle is one
// geosearch request (radius <= 10 km, the GeoData maximum).
function cellsFor(boxes,deg=START_CELL_DEG){
 const out=new Map();
 for(const [s,w,n,e] of checkBoxes(boxes))
  for(let a=Math.floor(s/deg)*deg;a<n;a+=deg)for(let o=Math.floor(w/deg)*deg;o<e;o+=deg){
   const c=[+a.toFixed(6),+o.toFixed(6),+(a+deg).toFixed(6),+(o+deg).toFixed(6)];
   if(c[2]<=s||c[0]>=n||c[3]<=w||c[1]>=e)continue;
   out.set(c.join(','),c);
  }
 return [...out.values()];
}
function circle([s,w,n,e]){
 const lat=(s+n)/2,lon=(w+e)/2,r=Math.ceil(km([lat,lon],[n,e])*1000)+1;
 if(r>MAX_RADIUS_M)throw Error('Photo atlas cell exceeds the 10 km geosearch radius');
 return {lat:+lat.toFixed(6),lon:+lon.toFixed(6),radius:r};
}
function split([s,w,n,e]){const a=(s+n)/2,o=(w+e)/2;return [[s,w,a,o],[s,o,a,e],[a,w,n,o],[a,o,n,e]];}

// ---------- request builders (pure) ----------
// Read-only requests carry no maxlag: maxlag protects replication from bot
// WRITES; on an overloaded Wikidata it turned every read into a wait (R-build 2).
function apiUrl(endpoint,params){
 const u=new URL(endpoint);
 for(const [k,v] of Object.entries({format:'json',formatversion:'2',...params}))u.searchParams.set(k,String(v));
 return u.toString();
}
function geoUrl(endpoint,cell,namespace){
 const c=circle(cell);
 return apiUrl(endpoint,{action:'query',list:'geosearch',gscoord:c.lat+'|'+c.lon,gsradius:c.radius,
  gslimit:GEO_LIMIT,gsnamespace:namespace,gsprimary:'all'});
}
function entitiesUrl(ids,languages=LANGUAGES){
 if(!ids.length||ids.length>50)throw Error('Wikidata entity batch must hold 1-50 ids');
 return apiUrl(WIKIDATA,{action:'wbgetentities',ids:ids.join('|'),props:'labels|aliases|claims|sitelinks',languages:languages.join('|')});
}
function membersUrl(category,type='file|subcat'){
 return apiUrl(COMMONS,{action:'query',list:'categorymembers',cmtitle:category,cmtype:type,cmlimit:500});
}
const EXTMETA='LicenseUrl|LicenseShortName|Artist|Attribution|Restrictions|DeletionReason|NonFree|ImageDescription|ObjectName|GPSLatitude|GPSLongitude';
// Up to 50 titles per request, but the URL stays below the server limit
// (Bodensee 2026-12-03: 50 long titles gave HTTP 414 and lost the batch).
const MAX_URL=7000;
function imageInfoBatches(titles){
 const out=[];let cur=[];
 for(const t of titles){
  if(cur.length&&(cur.length>=50||imageInfoUrl([...cur,t]).length>MAX_URL)){out.push(cur);cur=[];}
  cur.push(t);
 }
 if(cur.length)out.push(cur);
 return out;
}
function imageInfoUrl(titles){
 if(!titles.length||titles.length>50)throw Error('Commons imageinfo batch must hold 1-50 titles');
 return apiUrl(COMMONS,{action:'query',prop:'imageinfo',titles:titles.join('|'),iiprop:'url|size|mime|sha1|extmetadata',
  iiurlwidth:'720',iiextmetadatafilter:EXTMETA});
}

// ---------- names ----------
const norm=x=>commons.mediaName(String(x||'').replace(/^(?:File|Category):/u,'').replace(/\.(?:jpe?g|png|webp|tiff?)$/iu,''));
function namesOf(p){
 const raw=[p.name,p.label,p.original_name,p.local_name,...(p.aliases||[]),...Object.values(p.labels||{})].filter(x=>typeof x==='string');
 const out=[];
 for(const r of raw){
  // "Secret Buddha Garden (Tarnim Magic Garden)" -> both names; "A / B" -> both.
  out.push(r.replace(/\([^)]*\)/gu,' '));
  for(const m of r.matchAll(/\(([^)]+)\)/gu))out.push(m[1]);
  for(const part of r.split(/\s+[\/–-]\s+|;/u))if(part!==r)out.push(part);
 }
 return [...new Set(out.map(norm).filter(x=>x.length>=4&&!/^(?:bezeichnung vor ort pr[uü]fen)$/u.test(x)))];
}
function core(n){return n.split(' ').filter(w=>!TYPE_WORDS.has(w)).join(' ');}
// Free-text search terms of a place, best first: its Latin-script names and,
// for local beach/bay prefixes ("Haad Chaweng Noi", "Hat Lipa Noi"), the
// English form people write in photo titles ("Chaweng Noi Beach"). The
// Openverse search for "Haad Chaweng Noi" found nothing, "Chaweng Noi" 38.
const LOCAL_PREFIX=Object.freeze({haad:'Beach',hat:'Beach',had:'Beach',ao:'Bay'});
const LOCAL_FORM=/^(haad|hat|had|ao)\s+(.+)$/iu;
function searchTerms(p,{max=3}={}){
 const raw=[p.label,p.name,...Object.values(p.labels||{}),...(p.aliases||[])].filter(x=>typeof x==='string');
 const out=[];
 const add=t=>{
  t=String(t).replace(/\([^)]*\)/gu,' ').replace(/\s+/gu,' ').trim();
  if(t.length<4||!/^[\p{Script=Latin}\p{N}\s'’&.,-]+$/u.test(t))return;
  const n=norm(t);if(!core(n)||(n.split(' ').length<2&&n.length<6))return;
  if(!out.some(o=>norm(o)===n))out.push(t);
 };
 for(const r of raw){const m=LOCAL_FORM.exec(r.trim());if(m)add(m[2]+' '+LOCAL_PREFIX[m[1].toLowerCase()]);add(r);}
 return out.slice(0,max);
}
// Commons files whose title names a place AND the area, for files without
// coordinates and category. Only multi-word names with a distinctive core
// ("Seepark" alone could be Seepark Freiburg, R11).
function commonsSearchUrl(term){
 return apiUrl(COMMONS,{action:'query',list:'search',srnamespace:6,srsearch:'intitle:"'+String(term).replace(/"/gu,'')+'"',srlimit:50});
}
const AREA_TEXT=(text,areaWords)=>areaWords.some(a=>{const n=norm(a);return n.length>=4&&text.includes(' '+n+' ');});
function commonsNameHits(rows,term,areaWords){
 const n=norm(term);
 if(n.split(' ').length<2||!core(n)||!areaWords?.length)return [];
 return (rows||[]).map(r=>r?.title).filter(t=>typeof t==='string'&&t.startsWith('File:')&&!t.includes('|')).filter(t=>{
  const text=' '+norm(t)+' ';return text.includes(' '+n+' ')&&AREA_TEXT(text,areaWords);});
}
// Name agreement between a Luna candidate and an atlas place.
// 3 = identical full name; 2 = one full multi-word name inside the other;
// 1 = identical distinctive core (type words removed); 0 = none.
function nameScore(a,b){
 const A=namesOf(a),B=namesOf(b);let best=0;
 for(const x of A)for(const y of B){
  if(x===y){best=3;break;}
  const [s,l]=x.length<y.length?[x,y]:[y,x];
  if(s.split(' ').length>=2&&(' '+l+' ').includes(' '+s+' '))best=Math.max(best,2);
  const cx=core(x),cy=core(y);
  if(cx.length>=4&&cx===cy)best=Math.max(best,1);
 }
 return best;
}

// ---------- Wikidata places ----------
function claimValues(entity,prop){
 return (entity?.claims?.[prop]||[]).filter(c=>c?.rank!=='deprecated').map(c=>c?.mainsnak?.datavalue?.value).filter(v=>v!==undefined&&v!==null);
}
function kindOf(types){
 if(types.some(t=>AREA_TYPES.has(t)))return 'area';
 if(types.some(t=>SETTLEMENT_TYPES.has(t)))return 'settlement';
 if(types.some(t=>NATURE_TYPES.has(t)))return 'nature';
 return 'site';
}
function placeFromEntity(entity,geo){
 if(!entity?.id||!/^Q\d+$/u.test(entity.id))return null;
 const types=claimValues(entity,'P31').map(v=>v?.id).filter(Boolean);
 if(types.some(t=>EXCLUDED_TYPES.has(t)))return null;
 const labels=Object.fromEntries(Object.entries(entity.labels||{}).map(([k,v])=>[k,v?.value]).filter(([,v])=>typeof v==='string'&&v.length>=2));
 const label=labels.de||labels.en||Object.values(labels)[0];
 if(!label)return null;
 const aliases=[...new Set(Object.values(entity.aliases||{}).flatMap(v=>Array.isArray(v)?v.map(x=>x?.value):[]).filter(x=>typeof x==='string'&&x.length>=3))].slice(0,16);
 const files=claimValues(entity,'P18').filter(v=>typeof v==='string').map(v=>'File:'+v.replace(/_/gu,' ')).slice(0,4);
 const sitelinks=entity.sitelinks||{};
 const commonsCat=typeof sitelinks.commonswiki?.title==='string'&&sitelinks.commonswiki.title.startsWith('Category:')?[sitelinks.commonswiki.title]:[];
 const categories=[...new Set([...claimValues(entity,'P373').filter(v=>typeof v==='string').map(v=>'Category:'+v.replace(/_/gu,' ')),...commonsCat])].slice(0,3);
 return {atlas_place_id:'wd:'+entity.id,qid:entity.id,label,labels,aliases,latitude:geo.lat,longitude:geo.lon,
  kind:kindOf(types),types:types.slice(0,6),sitelinks:Object.keys(sitelinks).length,
  wikivoyage:Object.keys(sitelinks).some(k=>k.endsWith('wikivoyage')),heritage:claimValues(entity,'P1435').length>0,
  files,categories};
}
function placeFromCategory(geo){
 const title=String(geo.title||'');
 if(!title.startsWith('Category:'))return null;
 const label=title.slice(9).trim();
 if(label.length<4)return null;
 return {atlas_place_id:'cat:'+label,qid:null,label,labels:{},aliases:[],latitude:geo.lat,longitude:geo.lon,
  kind:'site',types:[],sitelinks:0,wikivoyage:false,heritage:false,files:[],categories:[title]};
}
const radiusOf=p=>RADIUS_M[p.kind]||RADIUS_M.site;
const stubOf=p=>({name:p.label,original_name:Object.values(p.labels||{}).find(x=>x!==p.label)||null,
 aliases:[...new Set([...Object.values(p.labels||{}),...(p.aliases||[]),...searchTerms(p)])].slice(0,14),city:null,region:null,capture_camera_location:true});

// ---------- linking (pure) ----------
// Distance from a file to a place: to its OSM footprint rectangle when known
// (a beach or park is an area, not a point), else to its coordinate.
function distanceM(p,lat,lon){
 if(Array.isArray(p.footprint)){const [s,w,n,e]=p.footprint;return km([Math.min(n,Math.max(s,lat)),Math.min(e,Math.max(w,lon))],[lat,lon])*1000;}
 return km([p.latitude,p.longitude],[lat,lon])*1000;
}
// Unnamed geotagged files ("Samui, Mai 2013") within this distance form the
// place's location POOL. Pool files are never trusted by position alone: they
// need the local visual match against the place's named photos (phase 2).
const POOL_M=Object.freeze({site:250,nature:600});
const poolRadiusOf=p=>['settlement','area'].includes(p.kind)?0:Array.isArray(p.footprint)?150:(POOL_M[p.kind]||POOL_M.site);
const nameRadiusOf=p=>Array.isArray(p.footprint)?Math.max(500,radiusOf(p)/2):radiusOf(p);
// Assign geotagged files to places. A file that names several nearby places
// goes only to the most specific one (longest matching name): "Chaweng Noi
// Beach" photos never count for "Chaweng Beach". Unnamed files go to the
// pool of every place they lie in or near (atlas_geo_anchor <= 150 m,
// atlas_geo_pool beyond).
function linkGeoFiles(places,geoFiles){
 const links=new Map(places.map(p=>[p.atlas_place_id,[]]));
 const prepared=places.map(p=>({p,names:namesOf({...p,name:p.label}),radius:nameRadiusOf(p),pool:poolRadiusOf(p)}));
 // Grid index (0.05 deg > largest radius 2.5 km): only nearby places are tested.
 const G=0.05,key=(a,o)=>Math.floor(a/G)+':'+Math.floor(o/G),grid=new Map();
 for(const x of prepared){const k=key(x.p.latitude,x.p.longitude);if(!grid.has(k))grid.set(k,[]);grid.get(k).push(x);}
 const nearby=f=>{const a=Math.floor(f.lat/G),o=Math.floor(f.lon/G),out=[];
  for(let i=-1;i<=1;i++)for(let j=-1;j<=1;j++)out.push(...(grid.get((a+i)+':'+(o+j))||[]));return out;};
 for(const f of geoFiles){
  const text=' '+norm(f.title)+' ';
  let best=null,pooled=[];
  for(const {p,names,radius,pool} of nearby(f)){
   const d=distanceM(p,f.lat,f.lon);
   if(d>Math.max(radius,pool))continue;
   // Multi-word names also written together: "Samui, ChawengNoi (2014)".
   const hit=d<=radius&&names.filter(n=>{const words=n.split(' ');if(!(words.length>=2||n.length>=6))return false;
    if(text.includes(' '+n+' '))return true;if(words.length<2)return false;
    const k=core(n).split(' ').filter(Boolean);
    return [words.join(''),k.length>=2?k.join(''):''].some(c=>c.length>=8&&text.includes(' '+c+' '));})
    .sort((a,b)=>b.length-a.length)[0];
   if(hit){if(!best||hit.length>best.len||hit.length===best.len&&d<best.d)best={p,len:hit.length,d};}
   else if(d<=pool)pooled.push({p,d});
  }
  if(best)links.get(best.p.atlas_place_id).push({title:f.title,link:'atlas_geo_name',distance_m:Math.round(best.d)});
  else for(const a of pooled)links.get(a.p.atlas_place_id).push({title:f.title,link:a.d<=ANCHOR_RADIUS_M?'atlas_geo_anchor':'atlas_geo_pool',distance_m:Math.round(a.d)});
 }
 return links;
}
function strongRecord(photo){
 return Boolean(photo&&photo.license&&!photo.has_rights_warning&&photo.license_metadata_status==='plausible_license_metadata_needs_human_check');
}
const authorKey=p=>commons.mediaName(p?.author||p?.attribution||'unknown').slice(0,40)||'unknown';
function tierOf(strong,authors){
 if(strong>=8&&authors>=3)return TIERS.RICH;
 if(strong>=3&&authors>=2)return TIERS.SUFFICIENT;
 if(strong>=1)return TIERS.THIN;
 return TIERS.NONE;
}
// Flickr name links (Openverse) count only with a local visual match, like the pool.
const POOL_LINKS=new Set(['atlas_geo_anchor','atlas_geo_pool','atlas_flickr_name']);
// Strong = named association (P18, category, name near the place). A pool
// file counts only when the local visual pass matched it to the place's named
// photos of at least two different contributors (visual_match).
function scorePlace(place,photos){
 const usable=l=>strongRecord(photos[l.id])&&photos[l.id]?.atlas_visual?.junk!==true&&!photos[l.id]?.atlas_visual?.near_duplicate_of;
 const strong=place.links.filter(l=>STRONG.has(l.link)&&usable(l));
 const matched=place.links.filter(l=>POOL_LINKS.has(l.link)&&l.visual_match===true&&usable(l));
 const authors=new Set([...strong,...matched].map(l=>authorKey(photos[l.id])));
 return {...place,strong_photos:strong.length,visual_matches:matched.length,distinct_authors:authors.size,
  pool_photos:place.links.filter(l=>POOL_LINKS.has(l.link)&&strongRecord(photos[l.id])).length,
  tier:tierOf(strong.length+matched.length,authors.size)};
}

// ---------- OpenStreetMap footprints and places (pure) ----------
// One Overpass request per area window: named visitor features with their
// centre and bounding box. A footprint replaces the fixed radius (a beach is
// an area); OSM-only places (no Wikidata, no Commons category) are added.
const OVERPASS='https://overpass-api.de/api/interpreter';
// Public mirrors with the same API: a window is lost only when all fail
// (2026-12-04: overpass-api.de 'fetch failed' cost the north-east of Samui).
const OVERPASS_ENDPOINTS=Object.freeze([OVERPASS,'https://overpass.private.coffee/api/interpreter','https://overpass.kumi.systems/api/interpreter']);
const OSM_FILTERS=['["tourism"~"^(attraction|museum|viewpoint|zoo|theme_park|gallery|artwork|aquarium)$"]',
 '["natural"~"^(beach|bay|cape|peak|waterfall|cave_entrance|cliff|hot_spring)$"]','["waterway"="waterfall"]',
 '["historic"~"^(castle|ruins|monument|archaeological_site|city_gate|fort|manor|church|monastery|tower|palace|ship|building)$"]',
 '["amenity"="place_of_worship"]','["leisure"~"^(park|garden|nature_reserve)$"]','["man_made"~"^(lighthouse|pier)$"]','["boundary"="national_park"]'];
// L41 inside Luna (user decision 2026-12-09): bookable activities enter the
// atlas like any other OSM place. They become leads only with enough free
// photos (same tiers as every place) and then pass ALL normal Luna checks;
// there is no separate experience pipeline and no card without photos.
// Cafés stay out (free photos almost never exist). Clubs/teams/schools are
// for members, not travellers, and never enter the atlas as activities.
const EXPERIENCE_OSM=Object.freeze({
 escape_room:['["leisure"="escape_game"]'],lasertag:['["sport"="laser_tag"]','["leisure"="laser_tag"]'],padel:['["sport"="padel"]'],
 climbing:['["sport"="climbing"]["leisure"="sports_centre"]','["sport"="climbing"]["building"]'],karting:['["sport"="karting"]'],
 trampoline:['["leisure"="trampoline_park"]'],bowling:['["leisure"="bowling_alley"]'],minigolf:['["leisure"="miniature_golf"]'],
 combat_sports:['["leisure"="stadium"]["sport"="muay_thai"]','["leisure"="stadium"]["sport"="boxing"]','["leisure"="stadium"]["sport"="kickboxing"]'],
 paddling:['["sport"="canoe"]','["sport"="rafting"]','["sport"="stand_up_paddleboarding"]','["amenity"="boat_rental"]'],
 water_park:['["leisure"="water_park"]'],theme_park:['["tourism"="theme_park"]'],zoo:['["tourism"~"^(zoo|aquarium)$"]'],
});
const EXPERIENCE_FILTERS=[...new Set(Object.values(EXPERIENCE_OSM).flat())].filter(f=>!f.startsWith('["tourism"'));
const EXPERIENCE_MEMBER_ONLY=/\b(e\.\s?v\.?|ev|verein|abteilung|abt\.|tsv|sv|vfb|vfl|turngemeinde|sportgemeinschaft|ortsgruppe|sektion|team|dojo|kampfsportschule|karateschule|budo|akademie|club)\b/iu;
// Category key, null (no activity) or false (an activity for members only: dropped).
function experienceOf(t){
 const has=f=>[...f.matchAll(/\["([^"]+)"(?:(=|~)"([^"]+)")?\]/gu)].every(([,k,op,v])=>v===undefined?k in t:op==='~'?new RegExp(v,'u').test(String(t[k]??'')):t[k]===v);
 const key=Object.keys(EXPERIENCE_OSM).find(k=>EXPERIENCE_OSM[k].some(has));
 if(!key)return null;
 if(EXPERIENCE_MEMBER_ONLY.test(String(t.name||''))||['private','members','customers'].includes(t.access)||t.club)return false;
 return key;
}
function overpassUrl([s,w,n,e],endpoint=OVERPASS){
 const q='[out:json][timeout:170];('+[...OSM_FILTERS,...EXPERIENCE_FILTERS].map(f=>'nwr["name"]'+f+'('+[s,w,n,e].join(',')+');').join('')+');out tags center bb qt;';
 return endpoint+'?data='+encodeURIComponent(q);
}
const OSM_NATURE=t=>/^(beach|bay|cape|peak|waterfall|cave_entrance|cliff|hot_spring)$/u.test(t.natural||'')||t.waterway==='waterfall'||
 /^(park|garden|nature_reserve)$/u.test(t.leisure||'')||t.boundary==='national_park';
function commonsRefs(t){
 const files=[],categories=[];
 for(const v of [t.wikimedia_commons,t.image].filter(x=>typeof x==='string')){
  const m=v.match(/(?:^|commons\.wikimedia\.org\/wiki\/)((?:File|Category):[^|#?]+)$/u);
  if(!m)continue;const title=decodeURIComponent(m[1]).replace(/_/gu,' ');
  (title.startsWith('File:')?files:categories).push(title);
 }
 return {files,categories};
}
function osmFeature(el){
 const t=el?.tags||{};
 if(typeof t.name!=='string'||t.name.length<3)return null;
 // Ways/relations: 'out ... bb' returns only bounds (no center) - beaches,
 // castles and parks are mostly areas, so the centre comes from the bounds
 // (all ways were dropped before, found by the Koh Samui replay 2026-12-04).
 const b0=el.bounds,mid=(x,y)=>Number.isFinite(x)&&Number.isFinite(y)?(x+y)/2:undefined;
 const lat=el.type==='node'?el.lat:el.center?.lat??mid(b0?.minlat,b0?.maxlat),lon=el.type==='node'?el.lon:el.center?.lon??mid(b0?.minlon,b0?.maxlon);
 if(!Number.isFinite(lat)||!Number.isFinite(lon))return null;
 let footprint=null;
 if(el.bounds&&[el.bounds.minlat,el.bounds.minlon,el.bounds.maxlat,el.bounds.maxlon].every(Number.isFinite)){
  const b=[el.bounds.minlat,el.bounds.minlon,el.bounds.maxlat,el.bounds.maxlon];
  // A huge area (national park, long coast) is not one camera position.
  if(km([b[0],b[1]],[b[2],b[3]])<=4)footprint=b.map(x=>+x.toFixed(6));
 }
 const labels=Object.fromEntries(Object.entries(t).filter(([k,v])=>/^name:[a-z]{2}$/u.test(k)&&typeof v==='string').map(([k,v])=>[k.slice(5),v]));
 const experience=experienceOf(t);
 if(experience===false)return null;
 const refs=commonsRefs(t);
 return {...(experience?{experience}:{}),osm_id:'osm:'+el.type+'/'+el.id,name:t.name,labels,aliases:[t.alt_name,t.old_name,t.int_name].filter(x=>typeof x==='string'),
  wikidata:/^Q\d+$/u.test(t.wikidata||'')?t.wikidata:null,latitude:+lat.toFixed(6),longitude:+lon.toFixed(6),footprint,
  kind:OSM_NATURE(t)?'nature':'site',files:refs.files,categories:refs.categories};
}
// Attach OSM features to atlas places (Wikidata tag first, then name within
// 1 km); unmatched features become OSM places of their own.
function mergeOsm(places,features){
 const byQid=new Map(places.filter(p=>p.qid).map(p=>[p.qid,p]));
 let attached=0,added=0;
 for(const f of features){
  let target=f.wikidata?byQid.get(f.wikidata):null;
  if(!target)target=places.find(p=>!['settlement','area'].includes(p.kind)&&nameScore({name:f.name,aliases:f.aliases,labels:f.labels},{...p,name:p.label})>=2&&
   km([p.latitude,p.longitude],[f.latitude,f.longitude])<=1);
  if(target){
   if(f.footprint&&!target.footprint){target.footprint=f.footprint;target.latitude=+((f.footprint[0]+f.footprint[2])/2).toFixed(6);target.longitude=+((f.footprint[1]+f.footprint[3])/2).toFixed(6);}
   // OSM names complete Wikidata: e.g. Wikidata 'หาดละไม' has no English
   // label, OSM carries name:en 'Lamai Beach'. Missing languages + aliases only.
   target.labels={...(f.labels||{}),...(target.labels||{})};
   target.aliases=[...new Set([...(target.aliases||[]),...[f.name,...(f.aliases||[])].filter(n=>n&&n!==target.label)])].slice(0,12);
   target.osm_ids=[...new Set([...(target.osm_ids||[]),f.osm_id])].slice(0,4);
   target.files=[...new Set([...target.files,...f.files])].slice(0,6);
   target.categories=[...new Set([...target.categories,...f.categories])].slice(0,4);
   if(f.experience&&!target.experience)target.experience=f.experience;
   attached++;continue;
  }
  const p={...(f.experience?{experience:f.experience}:{}),atlas_place_id:f.osm_id,qid:f.wikidata,label:f.name,labels:f.labels,aliases:f.aliases,latitude:f.latitude,longitude:f.longitude,
   ...(f.footprint?{footprint:f.footprint}:{}),kind:f.kind,types:[],sitelinks:0,wikivoyage:false,heritage:false,files:f.files,categories:f.categories,osm_ids:[f.osm_id]};
  places.push(p);if(f.wikidata)byQid.set(f.wikidata,p);added++;
 }
 return {attached,added};
}

// ---------- network (injectable) ----------
// Patient, polite client for a one-off area build (not for live campaigns):
// strictly serial, a minimum gap per host, a contact User-Agent, and on 429 /
// 5xx / maxlag it WAITS (Retry-After, else exponential up to 5 min) and
// retries the same request instead of losing the cell. A total wait budget
// (per host: one blocked host never uses up the others' budget, 2026-12-04
// Bodensee geosearch lost to Overpass waits) keeps a blocked build finite; anything still failing is counted as an
// error, so the atlas is marked incomplete (criterion K6).
function retryAfterMs(response){
 const h=response?.headers?.get?.('retry-after');if(!h)return null;
 const n=Number(h);if(Number.isFinite(n)&&n>=0)return n*1000;
 const t=Date.parse(h);return Number.isFinite(t)?Math.max(0,t-Date.now()):null;
}
// Overpass may compute up to its own query timeout (170 s); aborting after
// 45 s lost a whole Bodensee window on every retry (2026-12-03).
const timeoutFor=url=>OVERPASS_ENDPOINTS.some(e=>String(url).startsWith(e))?190000:45000;
function makeGetter({fetchImpl=(...a)=>fetch(...a),sleep=ms=>new Promise(r=>setTimeout(r,ms)),log=()=>{},maxRequests=8000,
 gapMs=500,maxWaitTotalMs=20*60000,maxAttempts=9,contact=process.env.ROUTE_WIKIMEDIA_CONTACT||'https://github.com/leontattooart'}={}){
 const stats={requests:0,errors:[],waited_ms:0,retries:0};
 const next=new Map();
 const ua='ROUTE-Luna-Photo-Atlas/1.0 ('+contact+') NodeJS/'+process.versions.node.split('.')[0];
 const phaseWaited=new Map();
 const wait=async(ms,host)=>{const w=phaseWaited.get(host)||0;
  if(w+ms>maxWaitTotalMs)throw Object.assign(Error('Photo atlas wait budget of this phase exhausted ('+host+')'),{code:'ATLAS_WAIT_BUDGET'});
  phaseWaited.set(host,w+ms);stats.waited_ms+=ms;await sleep(ms);};
 async function get(url,{attempts=maxAttempts}={}){
  const host=new URL(url).hostname;
  for(let attempt=0;;attempt++){
   if(stats.requests>=maxRequests)throw Object.assign(Error('Photo atlas request budget exhausted'),{code:'ATLAS_REQUEST_BUDGET'});
   const due=(next.get(host)||0)-Date.now();if(due>0)await sleep(due);
   next.set(host,Date.now()+gapMs);
   stats.requests++;
   if(stats.requests%200===0)log('atlas requests: '+stats.requests+', waited '+Math.round(stats.waited_ms/1000)+'s');
   let response;
   try{response=await fetchImpl(url,{headers:{'User-Agent':ua,'Api-User-Agent':ua,Accept:'application/json'},signal:AbortSignal.timeout(timeoutFor(url))});}
   catch(e){if(attempt+1>=attempts)throw e;stats.retries++;await wait(Math.min(120000,4000*2**attempt),host);continue;}
   if([429,502,503,504].includes(response.status)){
    if(attempt+1>=attempts)throw Error('HTTP '+response.status+' after '+attempts+' attempts');
    stats.retries++;await wait(Math.min(300000,Math.max(retryAfterMs(response)??0,15000*2**attempt)),host);continue;
   }
   if(!response.ok)throw Error('HTTP '+response.status);
   const data=await response.json();
   const code=data?.error?String(data.error.code||'unknown'):null;
   if(code&&['maxlag','ratelimited','readonly','internal_api_error_DBQueryTimeoutError',...require('./route-luna-free-image-http.cjs').TRANSIENT_API_CODES].includes(code)&&attempt+1<attempts){
    stats.retries++;await wait(Math.min(120000,Math.max(retryAfterMs(response)??0,5000*(attempt+1))),host);continue;
   }
   if(code)throw Object.assign(Error('API '+code),{api_code:code});
   return data;
  }
 }
 return {get,stats,phase:()=>{phaseWaited.clear();}};
}
// Quadtree geosearch: a cell that returns the 500-hit maximum is split until
// it is complete (or the minimum cell size is reached, recorded as saturated).
async function geoScan({endpoint,namespace,boxes,get,stats}){
 const found=new Map(),queue=cellsFor(boxes);let saturated=0,failed=0;
 while(queue.length){
  const cell=queue.shift();
  let rows;
  try{const data=await get(geoUrl(endpoint,cell,namespace));rows=data?.query?.geosearch||[];}
  catch(e){if(e.code==='ATLAS_REQUEST_BUDGET')throw e;failed++;stats.errors.push(('geosearch '+namespace+' '+cell.join(',')+': '+e.message).slice(0,200));continue;}
  if(rows.length>=GEO_LIMIT&&cell[2]-cell[0]>MIN_CELL_DEG){queue.push(...split(cell));continue;}
  if(rows.length>=GEO_LIMIT)saturated++;
  for(const r of rows){
   if(!Number.isFinite(r?.lat)||!Number.isFinite(r?.lon)||typeof r.title!=='string')continue;
   if(!inBox(r.lat,r.lon,cell)||!inAny(r.lat,r.lon,boxes))continue;
   const key=r.title+'|'+(r.primary===undefined?'s':'p');
   if(!found.has(key))found.set(key,{title:r.title,lat:r.lat,lon:r.lon,pageid:r.pageid,primary:r.primary!==undefined});
  }
 }
 return {rows:[...found.values()],saturated,failed};
}
// world: category entries from the world tiles (route-luna-world-cats.cjs):
// the same answer as the API for categories with at most 500 members; any
// category not in the tiles (or larger) is asked from the API.
async function categoryFiles(place,{get,stats,maxSubcategories=4,world=null}){
 const files=new Set(),W=world&&require('./route-luna-world-cats.cjs');
 const fromTiles=(cat,type)=>{const m=W?W.members(world.entries,cat,type):null;if(m)world.hits++;return m;};
 for(const cat of place.categories){
  let members=fromTiles(cat,'file|subcat');
  // Which subcategories are read depends on their order; tiles without exact
  // order go to the API when more qualify than are read.
  if(members&&!world.exact_order&&members.filter(m=>m.ns===14&&commons.specificCategory(stubOf(place),m.title).accept).length>maxSubcategories){members=null;world.hits--;world.order_checks=(world.order_checks||0)+1;}
  if(!members){
   let data;
   try{data=await get(membersUrl(cat));}catch(e){if(e.code==='ATLAS_REQUEST_BUDGET')throw e;stats.errors.push(('members '+cat+': '+e.message).slice(0,200));continue;}
   members=data?.query?.categorymembers||[];
  }
  members.filter(m=>m.ns===6).forEach(m=>files.add(m.title));
  // Subcategories only when they carry this place's specific name (the
  // R11 Seepark Kressbronn -> Seepark Freiburg crawl must never repeat).
  const subs=members.filter(m=>m.ns===14&&commons.specificCategory(stubOf(place),m.title).accept).slice(0,maxSubcategories);
  for(const s of subs){
   const local=fromTiles(s.title,'file');if(local){local.filter(m=>m.ns===6).forEach(m=>files.add(m.title));continue;}
   try{const d=await get(membersUrl(s.title,'file'));(d?.query?.categorymembers||[]).filter(m=>m.ns===6).forEach(m=>files.add(m.title));}
   catch(e){if(e.code==='ATLAS_REQUEST_BUDGET')throw e;stats.errors.push(('members '+s.title+': '+e.message).slice(0,200));}
  }
 }
 return [...files];
}
async function fileRecords(titles,{get,stats,checkedAt}){
 const out=new Map(),list=[...new Set(titles)].filter(t=>t.startsWith('File:')&&!t.includes('|'));
 for(const batch of imageInfoBatches(list)){
  let data;
  try{data=await get(imageInfoUrl(batch));}catch(e){if(e.code==='ATLAS_REQUEST_BUDGET')throw e;stats.errors.push(('imageinfo: '+e.message).slice(0,200));continue;}
  for(const page of data?.query?.pages||[]){
   // Neutral stub: identity is decided per Luna candidate when served.
   const rec=commons.candidateFromPage(page,{name:'',aliases:[],capture_camera_location:true},{checkedAt});
   if(rec)out.set(page.title,rec);
  }
 }
 return out;
}
const MATCH_FIELDS=['name_in_filename','name_in_description','name_overlap','city_in_metadata','relevance_score','identity_status','identity_risk_flags'];
function storeRecord(rec,geo){
 const r={...rec};for(const k of MATCH_FIELDS)delete r[k];
 if(geo){r.atlas_latitude=geo.lat;r.atlas_longitude=geo.lon;}
 return r;
}
// Unlinked dense spots: many geotagged files sharing a distinctive title word
// but no Wikidata/Commons place. Discovery hints for lesser-known places only.
function clusters(geoFiles,linkedTitles,{cell=0.003,minFiles=6}={}){
 const groups=new Map();
 for(const f of geoFiles){
  if(linkedTitles.has(f.title))continue;
  const k=Math.floor(f.lat/cell)+':'+Math.floor(f.lon/cell);
  if(!groups.has(k))groups.set(k,[]);groups.get(k).push(f);
 }
 const out=[];
 for(const files of groups.values()){
  if(files.length<minFiles)continue;
  const count=new Map();
  for(const f of files)for(const w of new Set(norm(f.title).split(' ')))
   if(w.length>=4&&!/^\d+$/u.test(w)&&!TYPE_WORDS.has(w)&&!/^(?:img|dsc|dscn|dscf|jpg|jpeg|photo|panorama|view|from|with|near|sunset|sunrise)$/u.test(w))count.set(w,(count.get(w)||0)+1);
  const [word,n]=[...count.entries()].sort((a,b)=>b[1]-a[1])[0]||[];
  if(!word||n<Math.max(4,files.length*0.4))continue;
  out.push({label_hint:word,latitude:+(files.reduce((s,f)=>s+f.lat,0)/files.length).toFixed(5),
   longitude:+(files.reduce((s,f)=>s+f.lon,0)/files.length).toFixed(5),geotagged_files:files.length,sharing_word:n,
   status:'unverified_photo_cluster_discovery_hint'});
 }
 return out.sort((a,b)=>b.geotagged_files-a.geotagged_files).slice(0,200);
}

// Commons title search for visitor places that still have few named photos.
// Terms in turn until one finds files; a file naming several places goes to
// the longest (most specific) name only.
async function commonsNameSearch(places,assoc,{get,stats,areaWords,maxSearches=600,guard=fn=>fn(),stopped=()=>false}){
 const out={searches:0,files:0,places:0};
 if(!areaWords?.length)return out;
 // Only places with fewer than 3 named photos so far (the gap this search closes).
 const todo=places.filter(p=>!['settlement','area'].includes(p.kind)&&assoc.get(p.atlas_place_id).length<3);
 const best=new Map();
 let blocked=false;
 for(const p of todo){
  if(blocked)break;
  for(const term of searchTerms(p,{max:2})){
   if(out.searches>=maxSearches||stopped())break;
   if(norm(term).split(' ').length<2)continue;
   let data;out.searches++;
   try{data=await guard(()=>get(commonsSearchUrl(term)));}
   catch(e){stats.errors.push(('commons search '+term+': '+e.message).slice(0,200));
    // The host keeps refusing: one error, not one per remaining place.
    if(e.code==='ATLAS_WAIT_BUDGET'){blocked=true;out.stopped='wait_budget';break;}continue;}
   const hits=commonsNameHits(data?.query?.search,term,areaWords);
   for(const t of hits){const o=best.get(t);if(!o||norm(term).length>o.len)best.set(t,{p,len:norm(term).length});}
   if(hits.length)break;
  }
 }
 const have=new Map(places.map(p=>[p.atlas_place_id,new Set(assoc.get(p.atlas_place_id).map(l=>l.title))]));
 const touched=new Set();
 for(const [title,{p}] of best){
  if(have.get(p.atlas_place_id).has(title))continue;
  assoc.get(p.atlas_place_id).push({title,link:'atlas_commons_name'});have.get(p.atlas_place_id).add(title);out.files++;touched.add(p.atlas_place_id);
 }
 out.places=touched.size;
 return out;
}
// areaWords: names of the area ("samui", "bodensee"); a Commons title search
// hit counts only when its title names the place AND one of them.
async function build({boxes,areaId,languages=LANGUAGES,get:getImpl,fetchImpl,sleep,log=()=>{},maxRequests=8000,vision=null,flickr=null,
 areaWords=flickr?.areaWords||[],maxNameSearches=600,now=()=>new Date().toISOString(),worldGeo=null,worldCats=null}={}){
 boxes=checkBoxes(boxes);
 if(typeof areaId!=='string'||!/^[a-z0-9][a-z0-9._-]{2,120}$/u.test(areaId))throw Error('Photo atlas needs a lowercase area id');
 const getter=getImpl?(()=>{const stats={requests:0,errors:[]};return {stats,get:async u=>{
  if(stats.requests>=maxRequests)throw Object.assign(Error('Photo atlas request budget exhausted'),{code:'ATLAS_REQUEST_BUDGET'});
  stats.requests++;return getImpl(u);},phase:()=>{}};})():makeGetter({...(fetchImpl?{fetchImpl}:{}),...(sleep?{sleep}:{}),log,maxRequests});
 const {stats,get}=getter,phase=name=>{getter.phase();log(name);};
 const checkedAt=now();let budgetStop=false;
 const guard=async fn=>{try{return await fn();}catch(e){if(e.code==='ATLAS_REQUEST_BUDGET'){budgetStop=true;return null;}throw e;}};
 // Phases 1, 2 and 2b talk to three different hosts (Commons, Wikidata,
 // Overpass): they run side by side, each host still strictly serial.
 phase('1-2b/5 Commons files + categories | Wikidata places | OpenStreetMap (parallel per host)');
 const commonsStream=(async()=>{
  // World tiles (public Commons dumps, see route-luna-world-geo.cjs): the
  // same file rows without thousands of geosearch requests. A missing tile
  // falls back to the geosearch for the whole build (never fewer photos).
  let files=null;
  if(worldGeo){const w=require('./route-luna-world-geo.cjs').geoRows(worldGeo,boxes);
   if(w.missing_tiles.length)log('   world tiles missing '+w.missing_tiles.join(',')+' -> geosearch');
   else{files={rows:w.rows,saturated:0,failed:0,source:'world_tiles'};stats.world_geo={rows:w.rows.length};}}
  if(!files)files=await guard(()=>geoScan({endpoint:COMMONS,namespace:6,boxes,get,stats}))||{rows:[],saturated:0,failed:0};
  log('   '+files.rows.length+' geotagged file positions');
  const cats=await guard(()=>geoScan({endpoint:COMMONS,namespace:14,boxes,get,stats}))||{rows:[],saturated:0,failed:0};
  return {files,cats};
 })();
 const wikidataStream=(async()=>{
  const items=await guard(()=>geoScan({endpoint:WIKIDATA,namespace:0,boxes,get,stats}))||{rows:[],saturated:0,failed:0};
  const geoByQid=new Map();
  for(const r of items.rows)if(/^Q\d+$/u.test(r.title)&&!geoByQid.has(r.title))geoByQid.set(r.title,r);
  const found=[],qids=[...geoByQid.keys()];
  for(let i=0;i<qids.length&&!budgetStop;i+=50){
   const data=await guard(()=>get(entitiesUrl(qids.slice(i,i+50),languages)).catch(e=>{if(e.code==='ATLAS_REQUEST_BUDGET')throw e;stats.errors.push(('entities: '+e.message).slice(0,200));return null;}));
   for(const id of qids.slice(i,i+50)){const p=placeFromEntity(data?.entities?.[id],geoByQid.get(id));if(p)found.push(p);}
  }
  log('   '+found.length+' Wikidata places');
  return {items,geoByQid,found};
 })();
 const osmStream=(async()=>{
  const features=[];let failed=0;
  for(const box of boxes){
   if(budgetStop)break;
   // Mirrors in turn (4 attempts each); the window counts as failed only when all fail.
   const data=await guard(async()=>{const errs=[];
    for(const endpoint of OVERPASS_ENDPOINTS){
     try{return await get(overpassUrl(box,endpoint),endpoint===OVERPASS?{}:{attempts:4});}
     catch(e){if(e.code==='ATLAS_REQUEST_BUDGET')throw e;errs.push(new URL(endpoint).hostname+': '+e.message);}
    }
    failed++;stats.errors.push(('overpass '+box.join(',')+': '+errs.join(' | ')).slice(0,200));return null;});
   for(const el of data?.elements||[]){const f=osmFeature(el);if(f&&inAny(f.latitude,f.longitude,boxes))features.push(f);}
  }
  return {features,failed};
 })();
 const [{files,cats},{items,geoByQid,found},osm]=await Promise.all([commonsStream,wikidataStream,osmStream]);
 const places=[...found];
 const knownCats=new Set(places.flatMap(p=>p.categories));
 for(const c of cats.rows){if(knownCats.has(c.title))continue;const p=placeFromCategory(c);if(p){places.push(p);knownCats.add(c.title);}}
 log('   '+places.length+' places');
 const osmFeatures=osm.features,osmFailed=osm.failed;
 const osmMerge=mergeOsm(places,[...new Map(osmFeatures.map(f=>[f.osm_id,f])).values()]);
 log('   '+osmFeatures.length+' OSM features: '+osmMerge.attached+' attached, '+osmMerge.added+' new places');
 phase('3/5 Commons categories of every place');
 const assoc=new Map(places.map(p=>[p.atlas_place_id,[]]));
 // World category tiles: the categories of all places and their direct
 // subcategories read once from the tiles; a missing tile -> API as before.
 let catWorld=null;
 if(worldCats){const WC=require('./route-luna-world-cats.cjs');
  const first=await WC.lookup(worldCats,boxes,places.flatMap(p=>p.categories));
  if(first.missing_tiles.length)log('   category tiles missing '+first.missing_tiles.join(',')+' -> API');
  else{const subs=[...first.entries.values()].flatMap(e=>e.large?[]:e.subcats).filter(t=>!first.entries.has(WC.key(t)));
   const second=await WC.lookup(worldCats,boxes,subs);for(const [k,e] of second.entries)first.entries.set(k,e);
   catWorld={entries:first.entries,hits:0,exact_order:first.exact_order};log('   '+first.entries.size+' categories from the world tiles');}}
 for(const p of places){
  if(budgetStop)break;
  for(const t of p.files)assoc.get(p.atlas_place_id).push({title:t,link:'wikidata_P18'});
  if(p.categories.length){const list=await guard(()=>categoryFiles(p,{get,stats,world:catWorld}));for(const t of list||[])assoc.get(p.atlas_place_id).push({title:t,link:'atlas_category'});}
 }
 getter.phase();
 const nameSearch=await commonsNameSearch(places,assoc,{get,stats,areaWords,maxSearches:maxNameSearches,guard,stopped:()=>budgetStop});
 if(nameSearch.searches)log('   Commons title search: '+nameSearch.searches+' searches, '+nameSearch.files+' files for '+nameSearch.places+' places');
 log('4/5 geotagged files near places');
 // One position per file: the primary one (camera/object of the file), the
 // same whichever source (geosearch or world tiles) delivered the rows.
 const geoByTitle=new Map();
 for(const r of files.rows){const was=geoByTitle.get(r.title);if(!was||(!was.primary&&r.primary))geoByTitle.set(r.title,r);}
 const geoUnique=[...geoByTitle.values()].sort((a,b)=>a.title<b.title?-1:a.title>b.title?1:0);
 const geoLinks=linkGeoFiles(places,geoUnique);
 // Within the per-place cap the nearest geotagged files come first (stable
 // order: the result no longer depends on the order the rows arrived in).
 for(const list of geoLinks.values())list.sort((a,b)=>(a.distance_m-b.distance_m)||(a.title<b.title?-1:a.title>b.title?1:0));
 const geoOf=new Map(geoUnique.map(r=>[r.title,r]));
 const wanted=new Set();
 for(const p of places){
  const seen=new Set(),merged=[];
  for(const l of [...assoc.get(p.atlas_place_id),...geoLinks.get(p.atlas_place_id)]){if(seen.has(l.title))continue;seen.add(l.title);merged.push(l);}
  const strong=merged.filter(l=>STRONG.has(l.link)).slice(0,MAX_STRONG_PER_PLACE);
  // Location pool only where named photos exist to compare against.
  const pool=strong.length?merged.filter(l=>POOL_LINKS.has(l.link)).sort((a,b)=>a.distance_m-b.distance_m).slice(0,MAX_POOL_PER_PLACE):[];
  p._links=[...strong,...pool];p._links.forEach(l=>wanted.add(l.title));
 }
 phase('5/5 license and size metadata of '+wanted.size+' linked files');
 const records=budgetStop?new Map():await guard(()=>fileRecords([...wanted],{get,stats,checkedAt}))||new Map();
 const photos={};
 for(const [title,rec] of records)photos[rec.id]=storeRecord(rec,geoOf.get(title));
 const idOf=new Map([...records].map(([t,r])=>[t,r.id]));
 let scored=places.map(p=>{
  const links=p._links.filter(l=>idOf.has(l.title)).map(l=>({id:idOf.get(l.title),link:l.link,...(l.distance_m!==undefined?{distance_m:l.distance_m}:{})}));
  const {_links,...rest}=p;return {...rest,links};
 }).filter(p=>p.links.length||!['settlement','area'].includes(p.kind));
 let flickrSummary=null;
 if(flickr){
  log('5b/6 Flickr photos through Openverse (free registered client)');
  scored=scored.map(p=>scorePlace(p,photos));
  const F=require('./route-luna-photo-atlas-flickr.cjs');
  try{flickrSummary=await F.apply(scored,photos,{...flickr,get:flickr.get||F.makeGetter({log}).get,stubOf,termsOf:p=>searchTerms(p),log,now});log('   '+JSON.stringify(flickrSummary));}
  catch(e){flickrSummary={failed:true,error:String(e.message).slice(0,200)};}
 }
 let visionSummary=null;
 if(vision){
  log('6/6 local visual pass (free, local model)');
  try{visionSummary=await require('./route-luna-photo-atlas-vision.cjs').apply(scored,photos,{...vision,log});}
  catch(e){stats.errors.push(('local vision: '+e.message).slice(0,200));visionSummary={failed:true,error:String(e.message).slice(0,200)};}
 }
 scored=scored.map(p=>scorePlace(p,photos));
 const linkedTitles=new Set(places.flatMap(p=>(p._links||[]).map(l=>l.title)));
 const atlas={schema:1,version:VERSION,area_id:areaId,boxes,built_at:checkedAt,
  complete:!budgetStop&&stats.errors.length===0&&files.failed===0&&items.failed===0&&cats.failed===0&&osmFailed===0,
  vision:visionSummary,flickr:flickrSummary,commons_name_search:nameSearch,
  stats:{requests:stats.requests,retries:stats.retries||0,waited_seconds:Math.round((stats.waited_ms||0)/1000),errors:stats.errors.slice(0,60),error_count:stats.errors.length,request_budget_exhausted:budgetStop,
   commons_geotagged_positions:files.rows.length,...(stats.world_geo?{world_geo:stats.world_geo}:{}),...(catWorld?{world_cats:{categories:catWorld.entries.size,answers_from_tiles:catWorld.hits,exact_order:!!catWorld.exact_order,api_for_subcategory_order:catWorld.order_checks||0}}:{}),saturated_cells:files.saturated+items.saturated+cats.saturated,
   wikidata_items_with_coordinates:geoByQid.size,commons_place_categories:cats.rows.length,osm_features:osmFeatures.length,osm_attached:osmMerge.attached,osm_new_places:osmMerge.added,places:scored.length,
   footprints:scored.filter(p=>p.footprint).length,pool_photos:scored.reduce((n,p)=>n+p.pool_photos,0),visual_matches:scored.reduce((n,p)=>n+p.visual_matches,0),
   photos:Object.keys(photos).length,flickr_photos:Object.values(photos).filter(x=>x.provider==='openverse_flickr').length,
   tiers:Object.fromEntries(Object.values(TIERS).map(t=>[t,scored.filter(p=>p.tier===t).length]))},
  places:scored.sort((a,b)=>(b.strong_photos+b.visual_matches)-(a.strong_photos+a.visual_matches)||a.atlas_place_id.localeCompare(b.atlas_place_id)),
  photos,clusters:clusters(geoUnique,linkedTitles),
  publication_allowed:false,
  notes:'Associations only. Every photo still needs the unchanged Luna visual identity review, file-level license check and attribution.'};
 return atlas;
}

// Parallel build: one area split into windows, each built on its own runner
// (own address, own polite request budget), then merged here. A place seen in
// two overlapping windows keeps the union of its links; photo records keep
// the one with a local visual result.
function merge(parts,{areaId}={}){
 if(!Array.isArray(parts)||!parts.length)throw Error('Nothing to merge');
 for(const a of parts)verify(a);
 const photos={},places=new Map();
 for(const a of parts)for(const [id,rec] of Object.entries(a.photos))if(!photos[id]||(!photos[id].atlas_visual&&rec.atlas_visual))photos[id]=rec;
 for(const a of parts)for(const p of a.places){
  const old=places.get(p.atlas_place_id);
  if(!old){places.set(p.atlas_place_id,{...p,links:[...p.links]});continue;}
  const have=new Map(old.links.map(l=>[l.id,l]));
  for(const l of p.links){const o=have.get(l.id);if(!o||(l.visual_match&&!o.visual_match)||(l.consensus||0)>(o.consensus||0))have.set(l.id,l);}
  places.set(p.atlas_place_id,{...old,...(p.footprint&&!old.footprint?{footprint:p.footprint}:{}),links:[...have.values()]});
 }
 const scored=[...places.values()].map(p=>scorePlace(p,photos));
 const sum=k=>parts.reduce((n,a)=>n+(Number(a.stats?.[k])||0),0);
 return {schema:1,version:VERSION,area_id:areaId||parts[0].area_id,boxes:parts.flatMap(a=>a.boxes),built_at:parts.map(a=>a.built_at).sort().at(-1),
  complete:parts.every(a=>a.complete),merged_parts:parts.length,flickr:parts.map(a=>a.flickr||null),
  vision:parts.some(a=>a.vision&&!a.vision.failed)?{parts:parts.map(a=>a.vision),embedded:parts.reduce((n,a)=>n+(a.vision?.embedded||0),0),failed:parts.some(a=>!a.vision||a.vision.failed)}:null,
  stats:{requests:sum('requests'),retries:sum('retries'),waited_seconds:sum('waited_seconds'),errors:parts.flatMap(a=>a.stats?.errors||[]).slice(0,60),
   error_count:sum('error_count'),request_budget_exhausted:parts.some(a=>a.stats?.request_budget_exhausted),
   commons_geotagged_positions:sum('commons_geotagged_positions'),wikidata_items_with_coordinates:sum('wikidata_items_with_coordinates'),
   osm_features:sum('osm_features'),places:scored.length,footprints:scored.filter(p=>p.footprint).length,photos:Object.keys(photos).length,
   pool_photos:scored.reduce((n,p)=>n+p.pool_photos,0),visual_matches:scored.reduce((n,p)=>n+p.visual_matches,0),
   flickr_photos:Object.values(photos).filter(x=>x.provider==='openverse_flickr').length,
   tiers:Object.fromEntries(Object.values(TIERS).map(t=>[t,scored.filter(p=>p.tier===t).length]))},
  places:scored.sort((a,b)=>(b.strong_photos+b.visual_matches)-(a.strong_photos+a.visual_matches)||a.atlas_place_id.localeCompare(b.atlas_place_id)),
  photos,clusters:parts.flatMap(a=>a.clusters||[]).slice(0,300),publication_allowed:false,notes:parts[0].notes};
}
// ---------- use inside Luna ----------
function verify(atlas){
 if(atlas?.schema!==1||atlas.version!==VERSION||!Array.isArray(atlas.places)||typeof atlas.photos!=='object'||atlas.publication_allowed!==false)
  throw Error('Invalid photo atlas');
 checkBoxes(atlas.boxes);
 return true;
}
function sha256(text){return crypto.createHash('sha256').update(text).digest('hex');}
// Freeze one atlas into a campaign workdir (before any paid call). The
// reference file pins its hash; a changed atlas fails closed on load.
function install(root,file){
 const text=fs.readFileSync(file,'utf8'),atlas=JSON.parse(text);verify(atlas);
 fs.mkdirSync(root,{recursive:true});
 fs.writeFileSync(path.join(root,FILE),text);
 fs.writeFileSync(path.join(root,REF_FILE),JSON.stringify({schema:1,version:VERSION,area_id:atlas.area_id,sha256:sha256(text),
  places:atlas.places.length,photos:Object.keys(atlas.photos).length,complete:atlas.complete,publication_allowed:false},null,1));
 return atlas;
}
// Start of a NEW campaign: ROUTE_LUNA_PHOTO_ATLAS=<marker> plus
// ROUTE_LUNA_PHOTO_ATLAS_FILE=<built atlas>. Idempotent on resume.
function installFromEnv(root,env=process.env){
 const mode=require('./route-luna-coordinator-mode.cjs');
 if(env[mode.PHOTO_ATLAS_ENV]===undefined)return null;
 if(env[mode.PHOTO_ATLAS_ENV]!==mode.PHOTO_ATLAS_POLICY)throw Error('Unknown photo atlas marker in '+mode.PHOTO_ATLAS_ENV);
 if(fs.existsSync(path.join(root,REF_FILE)))return load(root);
 if(!env.ROUTE_LUNA_PHOTO_ATLAS_FILE)throw Error('L31 photo atlas campaign requires ROUTE_LUNA_PHOTO_ATLAS_FILE');
 return install(root,env.ROUTE_LUNA_PHOTO_ATLAS_FILE);
}
// Every corner of every campaign window must lie inside the atlas windows.
function covers(atlas,boxes){
 return checkBoxes(boxes).every(([s,w,n,e])=>[[s,w],[s,e],[n,w],[n,e]].every(([a,o])=>inAny(a,o,atlas.boxes)));
}
const loaded=new Map();
function load(root){
 const file=path.join(root,FILE),ref=path.join(root,REF_FILE);
 if(!fs.existsSync(file)||!fs.existsSync(ref))throw Error('L31 photo atlas policy requires an installed photo atlas in the campaign workdir');
 const text=fs.readFileSync(file,'utf8'),pin=JSON.parse(fs.readFileSync(ref,'utf8')),hash=sha256(text);
 if(pin.sha256!==hash)throw Error('Installed photo atlas changed after it was pinned');
 if(loaded.has(hash))return loaded.get(hash);
 const atlas=JSON.parse(text);verify(atlas);loaded.set(hash,atlas);return atlas;
}
// Atlas of a campaign, or null when its immutable manifest has no L31 marker.
function forCampaign(root){
 if(!root)return null;
 const mode=require('./route-luna-coordinator-mode.cjs');
 const manifest=require('./route-luna-budget-policy.cjs').readCampaignBudget(root);
 return mode.photoAtlas(manifest)?load(root):null;
}
// Best atlas place for a Luna candidate: the name must agree; distance only
// decides between equal names. An identical name may correct a discovery
// coordinate up to 8 km away (Chaweng Noi: the model's point was 3.6 km off).
function lookup(atlas,candidate){
 const has=Number.isFinite(candidate?.latitude)&&Number.isFinite(candidate?.longitude);
 let best=null;
 for(const p of atlas.places){
  const s=nameScore(candidate,{...p,name:p.label});
  if(!s)continue;
  if(s===1&&['settlement','area'].includes(p.kind))continue;
  const d=has?km([candidate.latitude,candidate.longitude],[p.latitude,p.longitude]):null;
  const limit=s===3?8:s===2?5:3;
  if(d!==null&&d>limit)continue;
  // Same name score: the place with more photos wins, distance only breaks a
  // photo tie (R13: Wikidata 'Choeng Mon' 0.4 km away with 0 photos beat the
  // OSM beach 'Choeng Mon Beach' with its 2 named photos).
  const n=x=>(x.strong_photos||0)+(x.visual_matches||0);
  if(!best||s>best.score||s===best.score&&(n(p)>n(best.place)||n(p)===n(best.place)&&(d??0)<(best.distance_km??0)))
   best={place:p,score:s,distance_km:d===null?null:+d.toFixed(2)};
 }
 return best;
}
const STATUS={wikidata_P18:'wikidata_associated_photo_requires_visual_review',atlas_category:'wikidata_associated_photo_requires_visual_review',
 atlas_geo_name:'name_match_requires_visual_review',atlas_commons_name:'name_match_requires_visual_review',atlas_geo_anchor:'anchor_requires_visual_review',atlas_geo_pool:'anchor_requires_visual_review',
 atlas_flickr_name:'name_match_requires_visual_review'};
const visionOn=atlas=>Boolean(atlas.vision&&!atlas.vision.failed&&atlas.vision.embedded>0);
// Which atlas links of a place are served to Luna, best first.
// With the local visual pass: clear junk and near-duplicates are left out,
// pool files only when they visually match named photos of >= 2 contributors,
// order by link strength + contributor consensus + scenic score.
// Without it: named links, plus at most 8 location anchors within 150 m.
function servedLinks(atlas,place){
 const vis=visionOn(atlas),V=require('./route-luna-photo-atlas-vision.cjs');
 const keep=place.links.filter(l=>{
  const rec=atlas.photos[l.id];if(!rec)return false;
  if(vis&&(rec.atlas_visual?.junk===true||rec.atlas_visual?.near_duplicate_of))return false;
  if(!POOL_LINKS.has(l.link))return true;
  return vis?l.visual_match===true:l.link==='atlas_geo_anchor';
 });
 const ordered=vis?keep.sort((a,b)=>V.rank(b,atlas.photos)-V.rank(a,atlas.photos)):
  keep.sort((a,b)=>LINKS.indexOf(a.link)-LINKS.indexOf(b.link));
 if(vis)return ordered;
 let anchors=0;return ordered.filter(l=>l.link!=='atlas_geo_anchor'||anchors++<MAX_ANCHORS_WITHOUT_VISION);
}
// The atlas photos of a candidate in exact Luna record form, best first and
// contributor-diverse, ready for the existing free screen.
function photosForCandidate(atlas,candidate,{max=60}={}){
 const match=lookup(atlas,candidate);
 if(!match)return {match:null,photos:[]};
 const place={...candidate,capture_camera_location:true};
 const perAuthor=new Map(),first=[],later=[];
 for(const l of servedLinks(atlas,match.place)){
  const rec=atlas.photos[l.id];
  const a=authorKey(rec),n=perAuthor.get(a)||0;perAuthor.set(a,n+1);
  (n<3?first:later).push({l,rec});
 }
 const photos=[...first,...later].slice(0,max).map(({l,rec})=>{
  const {atlas_visual,...plain}=rec;
  const signals=commons.matchSignals(place,plain.file_title||'',plain.description_hint||'');
  const status=l.link==='atlas_flickr_name'?STATUS.atlas_flickr_name:POOL_LINKS.has(l.link)?STATUS.atlas_geo_anchor:
   signals.identity_status==='name_match_requires_visual_review'?signals.identity_status:STATUS[l.link];
  return {...plain,...signals,identity_status:status,discovery_origin:'photo_atlas_'+l.link,
   atlas_place_id:match.place.atlas_place_id,atlas_link:l.link,
   ...(atlas_visual?{atlas_local_visual:{scenic:atlas_visual.scenic,consensus:l.consensus??null,visual_match:l.visual_match??null,reference_similarity:l.reference_similarity??null}}:{}),
   ...(status==='anchor_requires_visual_review'?{identity_anchors:['photo_atlas_geo:'+(l.distance_m??'?')+'m'+(l.visual_match?':local_visual_match':'')]}:{}),
   identity_risk_flags:[...new Set([...(signals.identity_risk_flags||[]),...(plain.provider==='openverse_flickr'?['flickr_licence_from_openverse_index_record']:[]),'photo_atlas_association_not_a_visual_verification'])],
   place_identity_checked:false,license_checked:false,editor_approved:false,publication_allowed:false};
 });
 return {match:{atlas_place_id:match.place.atlas_place_id,label:match.place.label,qid:match.place.qid,name_score:match.score,
  distance_km:match.distance_km,atlas_latitude:match.place.latitude,atlas_longitude:match.place.longitude,
  ...(match.place.footprint?{atlas_footprint:match.place.footprint}:{}),
  tier:match.place.tier,strong_photos:match.place.strong_photos,visual_matches:match.place.visual_matches||0,distinct_authors:match.place.distinct_authors},photos};
}
// Compact discovery leads: photo-rich visitor places inside a window that are
// not already known. Prompt hints only; every lead still needs a cited source.
// A lead is a photo-ready visitor place (shared by the package prompt and the
// campaign window pre-assignment, so both see the same places).
// Not a visitor place although photo-rich: administrative units (Swiss canton,
// Thai district and subdistrict), borders, Commons collection categories
// ("Bridges in ...", "Interior of ..."; the place itself is in the atlas) and
// rivers longer than one window (many sitelinks). Lead rule only: the atlas,
// its links and lookup stay unchanged.
const NOT_A_LEAD_TYPES=new Set(['Q23058','Q475061','Q1368879','Q12413618','Q15104814']);
const COLLECTION=/^(?:(?:interior|exterior|details?|views?|aerial views?|night views?|panoramas?|history|maps?)\s+(?:of|from)\s|(?:[\p{L}-]+\s){0,3}[\p{L}-]+s\s+(?:in|of|on|at|from)\s)/iu;
function isLead(p,{sameAsTown=null}={}){
 if(['settlement','area'].includes(p.kind)||![TIERS.RICH,TIERS.SUFFICIENT].includes(p.tier))return false;
 if((p.types||[]).some(t=>NOT_A_LEAD_TYPES.has(t)))return false;
 if(!p.qid&&COLLECTION.test(p.label))return false;
 if((p.types||[]).includes('Q4022')&&(p.sitelinks||0)>=40)return false;
 return !sameAsTown||!sameAsTown(p);
}
// Places whose name only repeats a settlement or area of the same atlas ("Ko Samui" as beach).
function townNames(atlas){
 const names=new Set(atlas.places.filter(p=>['settlement','area'].includes(p.kind)).map(p=>core(norm(p.label))).filter(Boolean));
 return p=>names.has(core(norm(p.label)));
}
const leadScore=p=>(p.strong_photos+(p.visual_matches||0))*Math.log2((p.sitelinks||0)+2);
const isExcluded=(exclude,p)=>exclude.some(x=>typeof x==='string'&&(x===p.qid||nameScore({name:x},{...p,name:p.label})>=2));
// Activities get a fixed share of the leads (they rarely have many sitelinks
// and would otherwise always rank behind churches and lakes). Without any
// activity in the atlas the result is exactly the old list.
const EXPERIENCE_SHARE=0.2;
function promptLeads(atlas,{window=null,exclude=[],limit=20}={}){
 const sameAsTown=townNames(atlas);
 const ranked=atlas.places.filter(p=>isLead(p,{sameAsTown})&&(!window||inBox(p.latitude,p.longitude,window))&&!isExcluded(exclude,p))
  .sort((a,b)=>leadScore(b)-leadScore(a));
 const activities=new Set(ranked.filter(p=>p.experience).slice(0,Math.ceil(limit*EXPERIENCE_SHARE)));
 const rest=new Set(ranked.filter(p=>!activities.has(p)).slice(0,limit-activities.size));
 return ranked.filter(p=>activities.has(p)||rest.has(p)).map(p=>({name:p.label,...(p.experience?{experience:p.experience}:{}),...(p.labels.en&&p.labels.en!==p.label?{name_en:p.labels.en}:{}),
   ...(Object.entries(p.labels).find(([k])=>!['de','en'].includes(k))?{local_name:Object.entries(p.labels).find(([k])=>!['de','en'].includes(k))[1]}:{}),
   latitude:+p.latitude.toFixed(4),longitude:+p.longitude.toFixed(4),free_photos:p.strong_photos+(p.visual_matches||0),...(p.qid?{wikidata:p.qid}:{})}));
}
function summary(atlas){
 return {area_id:atlas.area_id,version:atlas.version,complete:atlas.complete,...atlas.stats,
  vision:atlas.vision,flickr:atlas.flickr||null,top_places:atlas.places.slice(0,25).map(p=>({label:p.label,kind:p.kind,tier:p.tier,strong:p.strong_photos,visual_matches:p.visual_matches,pool:p.pool_photos,flickr:p.links.filter(l=>l.link==='atlas_flickr_name').length,authors:p.distinct_authors,footprint:Boolean(p.footprint)})),
  clusters:atlas.clusters.length};
}
module.exports={stubOf,EXPERIENCE_OSM,EXPERIENCE_FILTERS,EXPERIENCE_SHARE,experienceOf,timeoutFor,imageInfoBatches,OVERPASS,OVERPASS_ENDPOINTS,searchTerms,commonsSearchUrl,commonsNameHits,commonsNameSearch,overpassUrl,osmFeature,mergeOsm,commonsRefs,distanceM,poolRadiusOf,POOL_LINKS,VERSION,FILE,REF_FILE,TIERS,LINKS,STRONG,COMMONS,WIKIDATA,GEO_LIMIT,km,checkBoxes,cellsFor,circle,split,
 geoUrl,entitiesUrl,membersUrl,imageInfoUrl,namesOf,core,nameScore,placeFromEntity,placeFromCategory,kindOf,linkGeoFiles,
 tierOf,scorePlace,strongRecord,makeGetter,clusters,geoScan,build,merge,verify,install,installFromEnv,covers,load,forCampaign,lookup,servedLinks,photosForCandidate,isLead,townNames,leadScore,isExcluded,promptLeads,summary};

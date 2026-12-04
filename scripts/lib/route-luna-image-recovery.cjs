'use strict';
// Reuse only original-file metadata from this exact venue's search journal.
// No provider calls, invented aliases, rights promotion or publication.
const fs=require('node:fs'),path=require('node:path');
const commons=require('./route-commons-media.cjs'),proof=require('./route-luna-evidence-proof.cjs');
const memory=require('./route-luna-place-search-memory.cjs'),cache=require('./route-luna-source-cache.cjs'),policy=require('./route-luna-site-policy.cjs');
const norm=commons.mediaName;
const words=s=>new Set(norm(s).split(' ').filter(x=>x.length>=4));
const STOP=new Set('file jpeg jpg png wikimedia commons photo foto image bild bilder copyright own work author quelle lizenz attribution deutschland germany bodensee historical historic historische historic city town stadt durch eine einer eines diese diesem with from view picture their über uber stadtrundgang stadtfuhrung stadtführung guided tour museum park garden zoo gallery castle temple church schloss burg wasser natur strand beach market markt'.split(' '));
const tour=p=>p.primary_category==='activities'&&/\b(?:stadtf[uü]hrung|guided walk|walking tour|altstadtrundgang)\b/iu.test([p.name,p.original_name].join(' '));
function originals(p,records){return (records||[]).filter(r=>cache.supportedRecord(r)&&policy.titleRelevant(r,p));}
function passages(r){return (r.evidence||[]).filter(e=>e.source_url===r.source_url&&e.context_region!=='ancillary_page_text'&&typeof e.snippet==='string').map(e=>e.snippet);}
function context(p,records){
 return originals(p,records).slice(0,4).map(r=>({source_url:r.source_url,page_sha256:r.page_sha256,title:r.title,
  excerpts:passages(r).filter(x=>!/^Zum Hauptinhalt|^Navigation\s/i.test(x)).slice(0,8).map(x=>x.slice(0,500))}));
}
function localities(p,r){
 const names=words([p.name,p.original_name].join(' '));
 const source=norm([r.title,...passages(r)].join(' '));
 return [...names].map(x=>x.endsWith('s')?x.slice(0,-1):x).filter(x=>x.length>=5&&!STOP.has(x)&&!/(?:altstadt|schatz|schatze|fuhrung|historisch)/u.test(x)&&(' '+source+' ').includes(' '+x+' '));
}
function routeEvidence(p,photo,r){
 const filename=words(photo.file_title),text=norm([photo.file_title,photo.description_hint,photo.object_name_hint].filter(Boolean).join(' '));
 const towns=localities(p,r),locality=towns.find(x=>(' '+text+' ').includes(' '+x+' '));
 if(!locality)return null;
 // Only a named scene in a genuine route description, not navigation,
 // nearby unrelated landmarks or a generic city name. No claim that a
 // photo shows an actual tour group. Prefer precise evidence excerpts.
 for(const excerpt of passages(r)){
  if(!/\b(?:altstadt|sehensw[uü]rdigkeiten|rundgang|f[uü]hrung|stationen|guided|walking tour)\b/iu.test(excerpt))continue;
  const evidence=' '+norm(excerpt)+' ';
  const scene=[...filename].find(x=>x!==locality&&!STOP.has(x)&&evidence.includes(' '+x+' ')&&
    (x==='altstadt'||!words([p.name,p.original_name].join(' ')).has(x)));
  if(scene)return {excerpt,matched_terms:[locality,scene],representative_scene_only:true};
 }
 return null;
}
function exactCompoundEvidence(p,photo,r){
 // Hyphenation, spaces and apostrophes often differ from the original name.
 // Require the complete distinctive name in the original file and verified
 // original passage; NEVER treat a shared word or nearby bridge as proof.
 const aliases=[p.name,p.original_name,...(p.aliases||[])].map(norm).filter(x=>x.length>=8);
 const text=norm([photo.file_title,photo.description_hint,photo.object_name_hint].filter(Boolean).join(' '));
 const fileWords=text.split(' '),joins=new Set(fileWords);
 for(let i=0;i<fileWords.length;i++)for(let n=2;n<=4&&i+n<=fileWords.length;n++)joins.add(fileWords.slice(i,i+n).join(''));
 for(const alias of aliases){
  if(alias.split(' ').every(x=>STOP.has(x)))continue;
  const compact=alias.replace(/ /g,'');if(compact.length<8||!joins.has(compact))continue;
  for(const excerpt of passages(r)){
   const t=' '+norm(excerpt)+' ';
   if(t.includes(' '+alias+' ')||t.includes(' '+compact+' '))return {excerpt,matched_terms:[alias],representative_scene_only:false};
  }
 }
 return null;
}
// A named constituent of a visitor experience is not a generic motif.
// Require a named item in a genuinely named original page, an explicit
// relationship in that passage, and independent file metadata matching
// both the item and its role plus venue/locality. Visual review still vetoes.
const ROLES=[
 {kind:'vessel',role:/\b(?:wasserbus|fähre|faehre|schiff|fahrgastschiff|ausflugsschiff|boot|ferry|waterbus|water bus|boat|vessel)\b/iu,relation:/\b(?:fahrt|verkehrt|fährt|faehrt|befördert|anreise|anleger|tour|route|operates|sails|cruise|ride)\b/iu},
 {kind:'architecture',role:/\b(?:bauwerk|gebäude|gebaeude|tor|turm|kapelle|kirche|brücke|bruecke|building|gate|tower|chapel|bridge)\b/iu,relation:/\b(?:besuch|besichtigen|anlage|zugang|eingang|gehört|gehoert|befindet|teil|visit|entrance|part|within)\b/iu},
 {kind:'exhibit',role:/\b(?:gemälde|gemaelde|skulptur|exponat|kunstwerk|ausstellungsstück|ausstellungsstueck|painting|sculpture|exhibit|artwork)\b/iu,relation:/\b(?:zeigt|ausgestellt|sammlung|ausstellung|museum|präsentiert|praesentiert|displayed|collection|exhibition|features)\b/iu}
];
function namedComponents(p,r){
 const names=words([p.name,p.original_name].join(' '));
 const townTokens=localities(p,r).filter(t=>!ROLES.some(x=>x.role.test(t))&&!/(?:wasserbus|museum|schloss|kloster)/iu.test(t));
 const siteTokens=[...names,...words(p.city)].filter(t=>t.length>=5&&!STOP.has(t)&&!ROLES.some(x=>x.role.test(t))&&!/(?:fahrt|historisch|städtisch|stadtisch)/iu.test(t));
 const originalText=' '+norm([r.title,...passages(r)].join(' '))+' ';
 const anchors=[...new Set([...townTokens,...siteTokens])].filter(t=>originalText.includes(' '+t+' '));
 if(!anchors.length)return [];
 const out=[];
 for(const excerpt of passages(r)){
  if(/^Zum Hauptinhalt|^Navigation\s/i.test(excerpt))continue;
  for(const spec of ROLES){
   if(!spec.role.test(excerpt)||!spec.relation.test(excerpt))continue;
   const named=[...excerpt.matchAll(/[„“"«]([^„“"»”]{4,90})[“"»”]/gu),...excerpt.matchAll(/\b(?:namens|called|named)\s+([\p{Lu}][\p{L}\d'-]{3,}(?:\s+[\p{Lu}][\p{L}\d'-]{2,}){0,2})/gu),...(spec.kind==='vessel'?[...excerpt.matchAll(/\b(?:MS|MV|M\/S|M\/V)\s+([\p{Lu}][\p{L}\d'-]{3,})\b/gu)]:[])];
   for(const m of named){
    const name=norm(m[1]);
    if(name.length<5||name.split(' ').every(t=>STOP.has(t))||anchors.includes(name)||spec.role.test(name))continue;
    if(!/\p{Lu}/u.test(m[1]))continue;
    out.push({name,kind:spec.kind,excerpt,anchors});
   }
  }
 }
 return out;
}
function componentEvidence(p,photo,r){
 const title=' '+norm(photo.file_title)+' ';
 const rawMetadata=[photo.file_title,photo.description_hint,photo.object_name_hint].filter(Boolean).join(' ');
 const metadata=' '+norm(rawMetadata)+' ';
 for(const comp of namedComponents(p,r)){
  const spec=ROLES.find(x=>x.kind===comp.kind);
  const anchor=comp.anchors.find(x=>metadata.includes(' '+x+' '));
  if(!anchor||!title.includes(' '+comp.name+' ')||!spec.role.test(rawMetadata))continue;
  return {excerpt:comp.excerpt,matched_terms:[anchor,comp.name],representative_scene_only:true,component_kind:comp.kind};
 }
 return null;
}
function reviewKey(photo){
 const g=photo?.grounded_context;
 if(!g?.source_url||typeof g.excerpt!=='string'||!Array.isArray(g.matched_terms)||!g.matched_terms.length)return null;
 // Page version is independently checked by bound(); only a changed
 // substantive context (not a timestamp or a refreshed page hash) changes
 // the visual review input.
 return require('node:crypto').createHash('sha256').update(JSON.stringify([photo.id,photo.file_sha1,g.source_url,g.excerpt,g.matched_terms,g.component_kind|| (g.representative_scene_only?'representative_scene':'exact_name')])).digest('hex');
}
function lead(p,photo,records){
 if(!proof.licenseClaim(photo)||!proof.commonsFile(photo.source_url)||photo.identity_status!=='weak_or_ambiguous_name_match')return null;
 for(const original of originals(p,records)){
  const match=(tour(p)?routeEvidence(p,photo,original):exactCompoundEvidence(p,photo,original))||componentEvidence(p,photo,original);
  if(!match)continue;
  const candidate={...photo,identity_status:'source_context_requires_independent_visual_review',
    grounded_context:{source_url:original.source_url,page_sha256:original.page_sha256,...match,publication_allowed:false},
    identity_risk_flags:[...(photo.identity_risk_flags||[]),'source_context_requires_independent_venue_identity'],
    publication_allowed:false};
  candidate.context_review_key=reviewKey(candidate);
  return candidate;
 }
 return null;
}
function bound(photo,p,records){
 const g=photo?.grounded_context;
 if(!g||g.publication_allowed!==false||!Array.isArray(g.matched_terms)||!g.matched_terms.length)return false;
 const matches=lead(p,{...photo,identity_status:'weak_or_ambiguous_name_match'},(records||[]).filter(r=>r.source_url===g.source_url&&r.page_sha256===g.page_sha256));
 return Boolean(matches&&JSON.stringify(matches.grounded_context)===JSON.stringify(g)&&(!photo.context_review_key&&!g.component_kind||photo.context_review_key===reviewKey(photo)));
}
// Quarantine a contextual file whose original witness has disappeared.
// Retain metadata and review history, but do not pay for a stale input.
function quarantineStale(media,p,records){
 let n=0;
 for(const list of [media.photo_candidates||[],media.alternatives||[]])for(let i=0;i<list.length;i++){
  const photo=list[i];
  if(photo?.identity_status!=='source_context_requires_independent_visual_review'||bound(photo,p,records))continue;
  const fresh=lead(p,{...photo,identity_status:'weak_or_ambiguous_name_match'},records);
  list[i]=fresh?.context_review_key?fresh:{...photo,identity_status:'source_context_stale_pending_original',context_review_key:photo.context_review_key||reviewKey(photo)};
  n++;
 }
 return n;
}
function recover(root,p,records,media={}, {includeMatched=false}={}){
 const base=memory.venue(root,p),dir=base?path.join(base,'image'):null;
 const existing=[...(media.photo_candidates||[]),...(media.alternatives||[])];
 const known=new Set(existing.flatMap(x=>[x.id,x.file_sha1,x.source_url]).filter(Boolean)),found=[];
 for(const old of existing){
  if(!['weak_or_ambiguous_name_match','source_context_requires_independent_visual_review','source_context_stale_pending_original'].includes(old.identity_status))continue;
  if(old.identity_status==='source_context_requires_independent_visual_review'&&bound(old,p,records))continue;
  const fresh=lead(p,{...old,identity_status:'weak_or_ambiguous_name_match'},records);
  if(fresh&&fresh.context_review_key)found.push(fresh);
 }
 if(!dir||!fs.existsSync(dir))return found;
 for(const n of fs.readdirSync(dir).sort()){
  if(!/^[a-f0-9]{64}$/.test(n))continue;
  const file=path.join(dir,n,'luna-search-operation.json');let j;
  try{j=JSON.parse(fs.readFileSync(file,'utf8'));}catch{continue;}
  if(j.status!=='settled'||j.compacted)continue;
  const photos=Array.isArray(j.result)?j.result:commons.fromApi(j.result,p);
  for(const x of photos){
   if(!x?.id||[x.id,x.file_sha1,x.source_url].some(k=>k&&known.has(k)))continue;
   const candidate=lead(p,x,records)||((includeMatched&&proof.licenseClaim(x)&&proof.commonsFile(x.source_url)&&['name_match_requires_visual_review','wikidata_associated_photo_requires_visual_review','openverse_indexed_original_commons_requires_visual_review'].includes(x.identity_status))?x:null);
   if(candidate){found.push(candidate);for(const k of [x.id,x.file_sha1,x.source_url])if(k)known.add(k);}
  }
 }
 return found;
}
// Source-derived, free and distinct: search route landmarks as ORIGINAL
// file-description metadata, not the long marketing title. Exact queries
// have one durable intent. Reuse earlier raw results and never re-fetch them.
function freeQueries(p,records){
 const result=new Map();
 if(p.gallery_requirements){
  for(const a of galleryAreas(p,records).areas){const query=a.query;result.set(memory.textKey(query),{query,source_url:a.source_url,page_sha256:a.page_sha256});}
  for(const a of documentedAliases(p,records)){const query=[a.alias,p.city].filter(Boolean).join(' ').slice(0,140);result.set(memory.textKey(query),{query,source_url:a.source_url,page_sha256:a.page_sha256});}
 }
 for(const r of originals(p,records)){
  for(const comp of namedComponents(p,r)){
   const query=(comp.anchors[0]+' '+comp.name).slice(0,140);
   if(!result.has(memory.textKey(query)))result.set(memory.textKey(query),{query,source_url:r.source_url,page_sha256:r.page_sha256});
  }
  if(!tour(p))continue;
  const towns=localities(p,r);if(!towns.length)continue;
  const town=towns[0];
  for(const excerpt of passages(r)){
   if(!/\b(?:altstadt|sehensw[uü]rdigkeiten|rundgang|f[uü]hrung|stationen|guided|walking tour)\b/iu.test(excerpt))continue;
   // Terms must actually occur in this ORIGINAL route passage. Capitalized
   // names are hypotheses, never new place identities. Exclude generic nouns.
   for(const m of excerpt.matchAll(/\b[\p{Lu}][\p{L}-]{4,}(?:\s+St\.\s+[\p{Lu}][\p{L}-]+)?/gu)){
    const term=norm(m[0]);
    if(STOP.has(term)||term.includes(town)||/(?:stadtführung|fuhrung|rundgang|sehenswurdigkeit|geschichte|tourist|bodensee|entdecken|erfahren|historisch|angebot|besucher|kontakt|wichtig|diese|lernen|teilnehmer)/iu.test(term))continue;
    if(!/altstadt|kirche|munster|rathaus|ratssaal|brunnen|platz|museum|tor|turm|gasse|strasse|greth|kornhaus|landungsplatz|market|cathedral|square|street|hall/u.test(term)&&!/\sSt\./u.test(m[0]))continue;
    const query=(town+' '+term).slice(0,140);
    if(!result.has(memory.textKey(query)))result.set(memory.textKey(query),{query,source_url:r.source_url,page_sha256:r.page_sha256});
   }
  }
 }
 return [...result.values()];
}
function freeWork(root,p,records,media={}){
 const completed=new Set(media.context_free_queries_completed||[]);
 return freeQueries(p,records).filter(x=>!completed.has(memory.textKey(x.query))&&memory.freeMetadataWork(root,p,memory.textKey(x.query))==='open');
}
async function searchFree(root,p,records,media,{search=commons.commonsSearch,maxPerPass=3}={}){
 const time=require('./route-luna-time-budget.cjs'),completed=new Set(media.context_free_queries_completed||[]);
 let processed=0;const leads=[];
 for(const x of freeWork(root,p,records,media)){
  if(time.expired()||processed>=maxPerPass)break;
  const key=memory.textKey(x.query);
  try{
   const raw=await memory.metadata(root,p,'image',key,()=>search(x.query,{contact:process.env.ROUTE_WIKIMEDIA_CONTACT,count:25}),{allowFreeImageRetry:true});
   for(const photo of commons.fromApi(raw,p)){
    const candidate=lead(p,photo,records);
    if(candidate)leads.push(candidate);
    else if(proof.licenseClaim(photo)&&photo.identity_status==='name_match_requires_visual_review')leads.push(photo);
   }
   completed.add(key);processed++;
  }catch(e){
   if(memory.freeMetadataWork(root,p,key)==='done'){completed.add(key);processed++;}
   media.context_free_query_errors=[...(media.context_free_query_errors||[]),{query:x.query,reason:String(e.code||e.message).slice(0,120)}].slice(-30);
   if(e.code==='FREE_IMAGE_PROVIDER_BACKOFF')break;
  }
 }
 media.context_free_queries_completed=[...completed];
 return {leads,processed};
}
// Source-derived aliases require an explicit naming statement for this
// venue, not a city synonym, title paraphrase or a model-suggested term.
function documentedAliases(p,records){
 const names=[p.name,p.original_name,...(p.aliases||[])].map(norm).filter(x=>x.length>=4);
 const out=new Map();
 for(const r of originals(p,records))for(const excerpt of passages(r)){
   const t=norm(excerpt);
   if(!names.some(n=>(' '+t+' ').includes(' '+n+' ')))continue;
   for(const m of excerpt.matchAll(/(?:auch\s+(?:bekannt|bezeichnet|genannt)\s+als|auch\s+genannt|also\s+known\s+as|also\s+called|local\s+name(?:\s+is)?|örtlich\s+bekannt\s+als)\s*[:–-]?\s*[„“"«]([^„“"»”]{4,90})[“"»”]/giu)){
     const prefix=norm(excerpt.slice(0,m.index));
     if(!names.some(n=>[n,n+' is',n+' ist',n+' wird'].some(x=>(' '+prefix).endsWith(' '+x))))continue;
     const alias=m[1].trim(),k=norm(alias);
     if(!k||names.includes(k)||k===norm(p.city)||k.split(' ').every(x=>STOP.has(x)))continue;
     if(!out.has(k))out.set(k,{alias,source_url:r.source_url,page_sha256:r.page_sha256});
   }
 }
 return [...out.values()].sort((a,b)=>a.alias.localeCompare(b.alias)).slice(0,6);
}
// H4: only actual named visitor AREAS, not individual paintings, generic
// objects, unrelated regional sights, or a changing search yield. The
// discovery profile is immutable; these are current research-only leads.
function galleryAreas(p,records){
 const areas=new Map(),compact=[];
 if(p.experience_scope!=='fixed_venue')return {areas:[],compact};
 const nameKeys=[p.name,p.original_name,...(p.aliases||[])].map(norm).filter(x=>x.length>=4);
 for(const r of originals(p,records)){
   for(const excerpt of passages(r)){
     if(/^Zum Hauptinhalt|^Navigation\s/i.test(excerpt))continue;
     const t=' '+norm(excerpt)+' ';
     const namedVenue=nameKeys.some(x=>t.includes(' '+x+' '));
     // An explicit venue-bound one-room statement is evidence to correct
     // an overestimated discovery target. Absence of pictures is not.
     if(namedVenue&&/\b(?:besteht aus (?:nur )?(?:einem einzigen|einem) (?:ausstellungsraum|besucherraum)|consists of (?:just |only )?(?:a single|one) (?:exhibition room|visitor room)|has only one (?:exhibition room|visitor room))\b/iu.test(excerpt))
       compact.push({source_url:r.source_url,page_sha256:r.page_sha256,excerpt:excerpt.slice(0,500)});
     if(!namedVenue||!/\b(?:besucherbereiche|ausstellungsräume|ausstellungsraeume|ausstellungshallen|galerieräume|galerieraeume|besucher zugängliche bereiche|visitor areas|exhibition rooms|exhibition halls|gallery rooms|visitor-accessible areas)\b/iu.test(excerpt))continue;
     if(!/\b(?:umfasst|bietet|gehören|gehoeren|besuchen|zugänglich|zugaenglich|includes|comprises|contains|visit|accessible|features)\b/iu.test(excerpt)||/\b(?:geplant(?:e[rmns]?)?|zukünftig(?:e[rmns]?)?|geschlossen(?:e[rmns]?)?|nicht zugänglich(?:e[rmns]?)?|planned|future|closed|not accessible)\b/iu.test(excerpt))continue;
     const list=[...excerpt.matchAll(/[„“"«]([^„“"»”]{4,90})[“"»”]/gu)];
     // A single quoted title is insufficient to infer multiple areas.
     if(list.length<2)continue;
     for(const m of list){
       const name=m[1].trim(),k=norm(name);
       if(k.length<4||nameKeys.includes(k)||k.split(' ').every(x=>STOP.has(x)))continue;
       if(!areas.has(k))areas.set(k,{name,query:[p.original_name||p.name,name,p.city].filter(Boolean).join(' ').slice(0,140),source_url:r.source_url,page_sha256:r.page_sha256,excerpt:excerpt.slice(0,500)});
     }
   }
 }
 return {areas:[...areas.values()].sort((a,b)=>a.name.localeCompare(b.name)).slice(0,5),compact:compact.slice(0,3)};
}
function selectionScore(p,image,source){
 // Soft positive evidence preference only; an outage or no photos is neutral.
 const named=Number(image?.motif_focused_candidates??image?.name_matched_license_records??0);
 return Math.min(3,named)*.6+(source?.status==='named_original_source'?1:0);
}
module.exports={lead,recover,context,bound,reviewKey,namedComponents,documentedAliases,galleryAreas,quarantineStale,selectionScore,freeQueries,freeWork,searchFree};

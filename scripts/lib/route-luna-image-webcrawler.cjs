'use strict';
// B11 optional targeted free crawler. It shares B4/B5 original-source
// requests and B4 Commons metadata, never creates a paid call or approval.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {read,atomic}=require('../route-area-review.cjs');
const hints=require('./route-luna-image-crawl-hints.cjs');
const preflight=require('./route-luna-source-preflight.cjs');
const memory=require('./route-luna-place-search-memory.cjs');
const cache=require('./route-luna-source-cache.cjs');
const policy=require('./route-luna-site-policy.cjs');
const learning=require('./route-luna-source-observations.cjs');
const broad=require('./route-free-media-v3.cjs');
const commons=require('./route-commons-media.cjs');
const proof=require('./route-luna-evidence-proof.cjs');
const time=require('./route-luna-time-budget.cjs');
const failures=require('./route-source-failure.cjs');
const {fileIdentity}=require('./route-photo-assignment.cjs');
const motif=require('./route-luna-image-motif.cjs');
const galleryPlan=require('./route-luna-gallery-free-plan.cjs');
const VERSION='route-luna-image-webcrawler-v1';
const MAX_PAGES=6,MAX_DEPTH=2,MAX_COMMONS=6,MAX_LEADS=60,MAX_WINDOW_MS=18000;
const digest=v=>crypto.createHash('sha256').update(String(v)).digest('hex');
function ownRecord(record,p){
 return cache.supportedRecord(record)&&policy.sourceAssessment([record],p).name_matched_pages>0;
}
function verifiedReserveAlias(p,records){
 if(p?.experience?.sub!=='nature_reserve'||!records.some(r=>safeHints(r)&&ownRecord(r,p)))return null;
 const m=String(p.name||'').trim().match(/^(?:Naturschutzgebiet|Naturreservat|Nature Reserve|National Nature Reserve)\s+(.+)$/iu);
 if(!m)return null;
 const short=m[1].trim(),tokens=commons.mediaName(short).split(' ').filter(x=>x.length>=3);
 // Keep a specific multi-word name; never strip arbitrary words or infer a new place.
 return short.length>=8&&short.length<=100&&tokens.length>=2&&!/^(?:am|im|in|bei|the|of)\b/iu.test(short)?short:null;
}
function safeHints(record){
 const h=record?.image_crawl_hints;
 if(h?.schema!==1||h.page_url!==record.source_url||h.page_sha256!==record.page_sha256||h.publication_allowed!==false)return null;
 return h;
}
function priority(item,p){
 const imageRating=learning.disposition(p,item.url,{kind:'image'});
 const rating=imageRating==='neutral'?learning.disposition(p,item.url,{kind:'information'}):imageRating;
 return (item.kind==='commons_file'?0:item.kind==='commons_category'?1:item.kind==='sitemap'?5:3)
  -(hints.matchesPlace(item.anchor+' '+item.url,p)?1:0)+(rating==='negative'?4:rating==='positive'?-0.25:0)+item.depth*.2-.5*galleryPlan.motifScore(p,item.anchor+' '+item.url);
}
function statusFor(p){return {schema:1,engine:VERSION,candidate_ref:p.candidate_ref,source_url:p.source_url,
  pages_read:0,original_pages_reused:0,common_metadata_batches:0,raw_image_leads:0,
  license_metadata_candidates:0,unverified_external_images:[],errors:[],paid_eur:0,publication_allowed:false};}
function journalFile(root,p){
 const base=memory.venue(root,p);return base?path.join(base,'image-crawler-result.json'):null;
}
function previous(root,p){
 const f=journalFile(root,p);if(!f||!fs.existsSync(f))return null;
 const r=read(f);return r?.engine===VERSION&&r.candidate_ref===p.candidate_ref&&r.source_url===p.source_url?r:null;
}
function commonsWorkKey(item){
 const ref=hints.commonsRef(item.url);
 if(!ref||ref.kind!==item.kind)return null;
 const url=ref.kind==='commons_file'?broad.metadataUrl({titles:ref.title}):
   broad.metadataUrl({generator:'categorymembers',gcmtitle:ref.title,gcmtype:'file',gcmlimit:25});
 return digest('commons:'+memory.normalizeUrl(url));
}
function originalParent(root,p,item,records,archivedRecords=[]){
 const exact=r=>r?.source_url===item.parent_url&&r.page_sha256===item.parent_sha256&&ownRecord(r,p);
 return [...records,...archivedRecords].find(exact)||
   [cache.findUrl(root,item.parent_url,p),
    memory.recordOf(memory.lookup(root,p,'information',memory.sourceKey(item.parent_url))?.result)].find(exact)||null;
}
function pendingWork(root,p,records=[],existingPhotos=[],archivedRecords=[]){
 const old=previous(root,p),pages=new Set(old?.processed_page_keys||[]),
   common=new Set(old?.processed_commons_keys||[]);
 const originals=new Set((old?.original_page_proofs||[]).map(x=>x.source_url+'|'+x.page_sha256));
 const existing=new Set(existingPhotos.map(x=>x.file_sha1||fileIdentity(x.source_url)||x.id));
 return {
   links:(old?.pending_links||[]).filter(x=>x?.key&&originalParent(root,p,x,records,archivedRecords)&&
     (['commons_file','commons_category'].includes(x.kind)?!common.has(commonsWorkKey(x)):!pages.has(digest(x.key))))
     .map(x=>x.key).sort(),
   new_originals:records.filter(r=>safeHints(r)&&ownRecord(r,p)&&
     (safeHints(r).links?.length||safeHints(r).unverified_images?.length)&&
     !originals.has(r.source_url+'|'+r.page_sha256)).map(r=>r.source_url+'|'+r.page_sha256).sort(),
   saved_photos:(old?.photos||[]).filter(x=>proof.licenseClaim(x)&&
      !existing.has(x.file_sha1||fileIdentity(x.source_url)||x.id)).map(x=>x.id).sort()
 };
}
async function crawl(root,p,{records=[],archivedRecords=[],existingPhotos=[],excludeIds=[],visualGap=false,galleryPictures=null,probe,
  getCommons=broad.getCommons,readMap=require('./route-luna-image-sitemap.cjs').readMap,now=Date.now,windowMs=MAX_WINDOW_MS}={}){
 const old=previous(root,p),report=statusFor(p);
 report.total_pages_attempted=old?.total_pages_attempted||0;
 report.total_commons_batches=old?.total_commons_batches||0;
 const photos=new Map(),leads=new Map(),queue=new Map(),processed=new Set();
 const priorPages=new Set(old?.processed_page_keys||[]),priorCommons=new Set(old?.processed_commons_keys||[]);
 const pageKeys=new Set(priorPages),commonsKeys=new Set(priorCommons);
 const excluded=new Set(excludeIds);
 const photoKey=x=>x.file_sha1||fileIdentity(x.source_url)||x.id;
 for(const item of existingPhotos)if(item?.id)photos.set(photoKey(item),item);
 const originalKeys=new Set(photos.keys());
 const addPhoto=x=>{
  if(!proof.licenseClaim(x)||!['name_match_requires_visual_review','wikidata_associated_photo_requires_visual_review','openverse_indexed_original_commons_requires_visual_review'].includes(x.identity_status))return;
  const k=photoKey(x);if(!photos.has(k))photos.set(k,x);
 };
 for(const x of old?.photos||[])addPhoto(x);
 function lead(x){
  if(x?.commercial_use_cleared!==false||x?.publication_allowed!==false||!hints.safe(x.asset_url,x.original_page_url)||
    !hints.safe(x.original_page_url,x.original_page_url)||! /^[a-f0-9]{64}$/iu.test(x.original_page_sha256||''))return;
  if(leads.size<MAX_LEADS&&!leads.has(x.asset_url))leads.set(x.asset_url,x);
 }
 for(const x of old?.unverified_external_images||[]){try{lead(x);}catch(e){report.errors.push({kind:'invalid_saved_image_lead',status:String(e.code||e.message).slice(0,120)});}}
 const started=now(),hardDeadline=time.deadline();
 const canWork=()=>!time.expired()&&now()-started<windowMs&&(hardDeadline===null||now()+6000<hardDeadline);
 // In a real visual gap, existing metadata cannot satisfy this FREE
 // supplementation pass. Only new usable leads count for this pass's
 // existing positive completion target. Never reject the old alternatives.
 const freshCount=()=>[...photos.entries()].filter(([key,x])=>
   proof.licenseClaim(x)&&!excluded.has(x.id)&&motif.focused(x,p)&&
   (!visualGap||!originalKeys.has(key))).length;
 const profilePlan=galleryPlan.plan(p,{expand:true,pictures:galleryPictures});
 const buffer=profilePlan?.crawler_buffer_target??5,desired=profilePlan?.metadata_target??3;
 const enough=()=>freshCount()>=buffer;
 if(profilePlan)report.gallery_free_plan=profilePlan;
 report.visual_gap_mode=visualGap===true;
 const errors=report.errors;
 const originalProofs=new Map(),unresolvedParents=new Map(),deferredItems=new Map();
 function push(x,record,depth){
  if(!x||depth>MAX_DEPTH+(['commons_file','commons_category'].includes(x.kind)?1:0))return;
  const safeUrl=hints.safe(x.url,record.source_url);
  if(!safeUrl){errors.push({kind:'invalid_link',status:'unsafe_or_invalid_url'});return;}
  x={...x,url:safeUrl};
  if(x.kind==='image_asset')return;
  if(!['media_page','commons_file','commons_category','sitemap'].includes(x.kind))return;
  let u,src;try{u=new URL(x.url);src=new URL(record.source_url);}catch{errors.push({kind:'invalid_link',status:'invalid_original_or_target_url'});return;}
  // Cross-site gallery/photographer links must be venue-named. Same-site
  // galleries can be followed from a verified named source, but the target
  // must independently identify the venue before it supplies new links.
  if(x.kind==='media_page'&&u.origin!==src.origin&&!hints.matchesPlace(x.anchor+' '+x.url,p))return;
  if(x.kind==='sitemap'&&u.origin!==src.origin)return;
  const key=memory.normalizeUrl(x.url);
  if(!key||processed.has(key)||queue.has(key))return;
  if(['commons_file','commons_category'].includes(x.kind)?commonsKeys.has(commonsWorkKey(x)):pageKeys.has(digest(key)))return;
  queue.set(key,{...x,key,depth,parent_url:record.source_url,parent_sha256:record.page_sha256});
 }
 function collect(record,depth){
  if(!ownRecord(record,p))return;
  const h=safeHints(record);if(!h)return;
  const key=memory.normalizeUrl(record.source_url);
  // A new version of an original source can reveal new links. Existing
  // completed target URLs keep their own unchanged deduplication keys.
  const version=key+'|'+record.page_sha256;
  if(!key||processed.has(version))return;
  processed.add(version);processed.add(key);report.original_pages_reused++;
  originalProofs.set(version,{source_url:record.source_url,page_sha256:record.page_sha256});
  for(const x of (h.unverified_images||[]).slice(0,MAX_LEADS)){
   if(!x||typeof x.asset_url!=='string')continue;
   const ref=hints.commonsRef(x.asset_url);
   if(ref?.kind==='commons_file')push({url:'https://commons.wikimedia.org/wiki/'+encodeURIComponent(ref.title.replace(/ /gu,'_')),kind:'commons_file',anchor:x.caption_hint||''},record,depth+1);
   else lead(x);
  }
  for(const x of (h.links||[]).slice(0,60)){try{push(x,record,depth+1);}catch(e){errors.push({kind:'individual_link',status:String(e.code||e.message).slice(0,120)});}}
  let origin;try{origin=new URL(record.source_url).origin;}catch{errors.push({kind:'invalid_original_url',status:'invalid_url'});return;}
  const robots=preflight.robotCache(root).get(origin);
  if(typeof robots==='string')for(const m of robots.matchAll(/^\s*Sitemap:\s*(\S+)\s*$/gimu))
    push({url:m[1],kind:'sitemap',anchor:'Declared robots sitemap'},record,depth+1);
 }
 for(const record of records){try{collect(record,0);}catch(e){errors.push({kind:'original_collection',status:String(e.code||e.message).slice(0,120)});}}
 for(const item of old?.pending_links||[]){
  if(!item?.parent_url||! /^[a-f0-9]{64}$/iu.test(item.parent_sha256||''))continue;
  let parent;try{parent=originalParent(root,p,item,records,archivedRecords);}catch(e){errors.push({kind:'pending_parent',status:String(e.code||e.message).slice(0,120)});if(item.key)unresolvedParents.set(item.key,item);continue;}
  if(parent){try{push(item,parent,item.depth);}catch(e){errors.push({kind:'pending_link',status:String(e.code||e.message).slice(0,120)});}}
  else if(item.key)unresolvedParents.set(item.key,item); // keep lead, but never fetch without its exact original proof
 }
 function save(){
  report.raw_image_leads=leads.size;report.unverified_external_images=[...leads.values()];
  report.original_page_proofs=[...new Map([...(old?.original_page_proofs||[]),...originalProofs.values()].map(x=>[x.source_url+'|'+x.page_sha256,x])).values()];
  report.photos=[...photos.entries()].filter(([key])=>!originalKeys.has(key)).map(([,x])=>x).slice(0,50);
  report.license_metadata_candidates=report.photos.length;
  report.processed_page_keys=[...pageKeys];
  report.processed_commons_keys=[...commonsKeys];
  report.pending_links=[...new Map([...unresolvedParents,...deferredItems,...queue]).values()];
  report.elapsed_ms=Math.max(0,now()-started);
  report.deferred_due_to_time=!canWork()&&queue.size>0&&!enough();
  report.more_free_links_available=queue.size>0||deferredItems.size>0;
  if(unresolvedParents.size)report.pending_parent_proofs_unavailable=unresolvedParents.size;
  const file=journalFile(root,p);if(file)atomic(file,report);
 }
 // Exact full category first, independently evaluate each file using the
 // verified name's specific short form. B4 reuses previously fetched metadata.
 const short=verifiedReserveAlias(p,records);
 const matchedPlace=short?{...p,aliases:[...new Set([...(p.aliases||[]),short])]}:p;
 if(short&&freshCount()<desired&&canWork()){
  const title=broad.safeCommonsTitle('Category:'+p.name,'Category');
  if(title&&report.common_metadata_batches<MAX_COMMONS){
   const url=broad.metadataUrl({generator:'categorymembers',gcmtitle:title,gcmtype:'file',gcmlimit:25});
   const key='commons:'+memory.normalizeUrl(url);
   if(!commonsKeys.has(digest(key))){
    report.common_metadata_batches++;report.total_commons_batches++;
    try{
     const raw=await memory.metadata(root,p,'image',key,()=>getCommons(url,{contact:process.env.ROUTE_WIKIMEDIA_CONTACT}),{allowFreeImageRetry:true});
     commonsKeys.add(digest(key));
     report.verified_short_name=short;report.exact_category_files_seen=raw?.query?.pages?.length||0;
     const before=photos.size;
     for(const x of commons.fromApi(raw,matchedPlace))addPhoto({...x,discovery_origin:'verified_reserve_name_exact_commons_category'});
     report.exact_category_candidates_added=photos.size-before;
    }catch(e){errors.push({kind:'verified_reserve_exact_category',status:String(e.code||e.message).slice(0,120)});}
    save();
   }
  }
 }
 while(queue.size&&!enough()&&canWork()){
  const item=[...queue.values()].sort((a,b)=>priority(a,p)-priority(b,p)||a.key.localeCompare(b.key))[0];
  queue.delete(item.key);
  if(processed.has(item.key))continue;
  if(item.kind==='commons_file'||item.kind==='commons_category'){
   if(report.common_metadata_batches>=MAX_COMMONS){queue.set(item.key,item);break;}
   const ref=hints.commonsRef(item.url);
   if(!ref||ref.kind!==item.kind)continue;
   if(ref.kind==='commons_category'&&!hints.matchesPlace(ref.title,p))continue;
   const url=ref.kind==='commons_file'?broad.metadataUrl({titles:ref.title}):
     broad.metadataUrl({generator:'categorymembers',gcmtitle:ref.title,gcmtype:'file',gcmlimit:25});
   const key='commons:'+memory.normalizeUrl(url);
   if(commonsKeys.has(digest(key)))continue;
   report.common_metadata_batches++;report.total_commons_batches++;
   try{
    const raw=await memory.metadata(root,p,'image',key,()=>getCommons(url,{contact:process.env.ROUTE_WIKIMEDIA_CONTACT}),{allowFreeImageRetry:true});
    commonsKeys.add(digest(key));
    const found=commons.fromApi(raw,matchedPlace);
    for(const x of found){
      if(ref.kind==='commons_file'&&x.file_title.replace(/_/gu,' ')!==ref.title)continue;
      // File title/description must independently match the place. Merely
      // appearing in a publisher gallery does NOT establish a photo's identity.
      addPhoto({...x,discovery_origin:'publisher_webcrawler_commons_original',
        crawler_parent_url:item.parent_url,crawler_parent_sha256:item.parent_sha256});
      const id=fileIdentity(x.source_url);
      if(id&&memory.reserve(root,p,'image','file:'+id,{kind:'original_file_metadata'}))
        memory.finish(root,p,'image','file:'+id,'settled',{result:[x]});
    }
   }catch(e){
    errors.push({kind:item.kind,status:String(e.code||e.message).slice(0,120)});
    if(memory.freeMetadataWork(root,p,key)!=='done')deferredItems.set(item.key,item);
   }
   save();continue;
  }
  if(pageKeys.has(digest(item.key)))continue;
  if(report.pages_read>=MAX_PAGES){queue.set(item.key,item);break;}
  if(item.kind==='sitemap'){
   // XML sitemaps are not general HTML sources. Only explicitly declared
   // same-origin maps, checked by the same safe transport, are supported.
   try{
    report.pages_read++;report.total_pages_attempted++;
    const map=await readMap(root,p,item.url);
    pageKeys.add(digest(item.key));
    const parent={source_url:item.parent_url,page_sha256:item.parent_sha256};
    for(const link of map.urls||[])if(hints.matchesPlace(link,p)&&hints.MEDIA.test(link))
       push({url:link,kind:'media_page',anchor:link},parent,item.depth);
    for(const link of map.maps||[])push({url:link,kind:'sitemap',anchor:'Declared nested sitemap'},parent,item.depth+1);
   }catch(e){errors.push({kind:item.kind,status:String(e.code||e.message).slice(0,120)});if(e.code==='HTTP_REQUEST_BUDGET_EXHAUSTED')deferredItems.set(item.key,item);else pageKeys.add(digest(item.key));}
   save();continue;
  }
  try{
   const decision=preflight.inspect(root,p,item.url);
   if(decision.action==='fetch'){report.pages_read++;report.total_pages_attempted++;}
   const fn=probe||require('./route-luna-prospect-ranker.cjs').probeSourcePage;
   const result=await preflight.original(root,p,item.url,async(beforeRedirect,robotCache)=>({
      probe:await fn(item.url,p,{beforeRedirect:next=>{
        if(!hints.safe(next,next))throw Error('Unsafe crawler redirect');
        return beforeRedirect(next);
      },robotCache})}));
   pageKeys.add(digest(item.key));
   const record=memory.recordOf(result);
   if(record&&ownRecord(record,p)){
    // The source journal owns original records. Only independently named
    // records enter the same shared cache as the normal information path.
    cache.ingest(root,[record],{origin:'free_image_crawler_named_original'});
    collect(record,item.depth);
   }
  }catch(e){
   if(e.code==='HTTP_REQUEST_BUDGET_EXHAUSTED')deferredItems.set(item.key,item);
   else pageKeys.add(digest(item.key));
   errors.push({kind:item.kind,status:failures.classify(e)});
  }
  save();
 }
 // Only if still short: a bounded caption-guided Commons lookup. Existing
 // original metadata and name gates remain mandatory; external files stay leads.
 if(freshCount()<desired&&canWork()&&report.common_metadata_batches<MAX_COMMONS){
  const captions=[...new Set([...leads.values()].map(x=>String(x.caption_hint||'').trim()).filter(x=>x.length>=12&&x.length<=100&&!/©|copyright|\blogo\b/iu.test(x)))];
  if(profilePlan)captions.sort((a,b)=>galleryPlan.motifScore(p,b)-galleryPlan.motifScore(p,a));
  for(const caption of captions.slice(0,2)){
   if(enough()||!canWork()||report.common_metadata_batches>=MAX_COMMONS)break;
   const query=((short||p.name)+' '+caption).slice(0,145),key=memory.textKey(query);
   if(root&&memory.lookup(root,p,'image',key))continue;
   report.common_metadata_batches++;report.total_commons_batches++;
   try{
    const raw=await memory.metadata(root,p,'image',key,()=>getCommons(commons.requestUrl(query,{count:25}),{contact:process.env.ROUTE_WIKIMEDIA_CONTACT}),{allowFreeImageRetry:true});
    for(const x of commons.fromApi(raw,matchedPlace))addPhoto({...x,discovery_origin:'publisher_caption_commons_search'});
   }catch(e){errors.push({kind:'caption_commons_search',status:String(e.code||e.message).slice(0,120)});}
   save();
  }
 }
 save();return report;
}
// Merge into the existing metadata pool. No parallel photo pipeline and no
// gate based on crawler success. All original external leads stay unapproved.
function merge(entry,result,p){
 const screen=require('./route-luna-free-image-screen.cjs');
 const photos=screen.checkedPhotos([...(entry.photos||[]),...(entry.alternatives||[]),...(result.photos||[])]);
 const next=screen.stateFor(p,photos,entry.queries||[],entry.provider_errors||[],
   (entry.free_requests_succeeded||0)+result.common_metadata_batches,{methods:[...new Set([...(entry.discovery_methods||[]),'targeted_webcrawler'])],
     openverse:entry.unverified_openverse_leads,nearby:entry.nearby_commons_geotagged_leads});
 return {...entry,...next,expanded_free_search:entry.expanded_free_search===true,
   image_webcrawler:{...result,photos:undefined,processed_page_keys:undefined,processed_commons_keys:undefined,pending_links:undefined},
   publication_allowed:false};
}
async function enrichBatch({root,candidates,images,sources,crawlFn=crawl}){
 const screen=require('./route-luna-free-image-screen.cjs');
 const file=path.join(root,'luna-free-image-screen.json');
 // Existing mocked/legacy preflights and frozen pools retain their exact
 // checkpoint contract. New marked scans only, with actual source hints.
 if(!fs.existsSync(file)||fs.existsSync(path.join(root,'luna-ai-candidate-pool.json')))return images;
 for(const p of candidates){
  const entry=images.entries[p.candidate_ref],src=sources.entries[p.candidate_ref];
  if(!entry?.expanded_free_search||entry.source_url!==p.source_url||src?.source_url!==p.source_url||
    (screen.good(entry)&&(p.gallery_requirements?screen.checkedPhotos([...(entry.photos||[]),...(entry.alternatives||[])]):[...(entry.photos||[]),...(entry.alternatives||[])]).filter(x=>motif.focused(x,p)).length>=(galleryPlan.plan(p)?.target_images??screen.MIN_IMAGES))||time.expired())continue;
  const records=(src.original_source_records||[]).filter(r=>safeHints(r));
  if(!records.length)continue;
  try{
   const result=await crawlFn(root,p,{records,existingPhotos:[...(entry.photos||[]),...(entry.alternatives||[])]});
   images.entries[p.candidate_ref]=merge(entry,result,p);
   const saved=read(file);
   saved.entries[p.candidate_ref]=images.entries[p.candidate_ref];
   atomic(file,saved);
  }catch(e){
   // Optional: keep previously found photos and information intact.
   entry.image_webcrawler_warning=String(e.message||e).slice(0,140);
  }
 }
 images.summary={...images.summary,...screen.report(root,candidates,images.entries)};
 atomic(path.join(root,'luna-free-image-summary.json'),images.summary);
 return images;
}
module.exports={VERSION,MAX_PAGES,MAX_DEPTH,MAX_COMMONS,MAX_WINDOW_MS,crawl,merge,enrichBatch,previous,safeHints,verifiedReserveAlias,pendingWork};

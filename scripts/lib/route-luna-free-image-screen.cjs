'use strict';
// Free, evidence-based Wikimedia metadata screen for Luna candidates.
// No paid model and no automatic photo clearance. Insufficient media -> Luna
// replacement discovery; provider outages must NOT be mistaken for poor photos.
const fs=require('node:fs'),path=require('node:path');
const {atomic,read}=require('../route-area-review.cjs');
const freeWork=require('./route-luna-bounded-free-work.cjs');
const commons=require('./route-commons-media.cjs');
const broad=require('./route-free-media-v3.cjs');
const expansion=require('./route-luna-free-image-expansion.cjs');
const proof=require('./route-luna-evidence-proof.cjs');
const licensed=require('./route-luna-licensed-media-import.cjs');
const memory=require('./route-luna-place-search-memory.cjs');
const {fileIdentity}=require('./route-photo-assignment.cjs');
const motif=require('./route-luna-image-motif.cjs');
const galleryPlan=require('./route-luna-gallery-free-plan.cjs');
const VERSION='route-luna-free-image-screen-v2', MIN_IMAGES=3;
// L26.1 (new campaigns only): a licensed Commons file whose NAME does not
// identify the place, but which has an independent anchor (camera geotag near
// the place, or a partial name match), is no longer discarded. It becomes a
// candidate for the paid visual identity review, which decides from the
// visible scene. It never counts as fresh name-matched material.
const ANCHOR='anchor_requires_visual_review',MAX_GEO_ANCHORS=8,MAX_FLICKR=12,MAX_PIXABAY=6;
const flickrLane=require('./route-luna-openverse-flickr.cjs');
const TYPE_WORDS=/\b(?:beach|bay|temple|viewpoint|view point|waterfalls?|garden|gardens|market|village|pier|museum|park|cape|island|shrine|pagoda|hill|lake|trail|point)\b/giu;
function spellingVariants(place){
 const out=[],city=String(place?.city||'').trim(),cityAlt=city.replace(/\bKoh\b/gu,'Ko');
 const names=[place?.name,place?.original_name].filter(x=>typeof x==='string'&&/[a-z]/iu.test(x));
 const inner=names.flatMap(n=>[...n.matchAll(/\(([^)]+)\)/gu)].map(m=>m[1]));
 for(const n of [...names,...inner]){
  const core=n.replace(/\([^)]*\)/gu,' ').replace(/[&]/gu,' ').replace(TYPE_WORDS,' ').replace(/\b(?:of|the|and)\b/giu,' ').replace(/\s+/gu,' ').trim();
  if(core.length<4||core.toLowerCase()===n.toLowerCase().trim())continue;
  out.push(core+(cityAlt&&!core.toLowerCase().includes(cityAlt.toLowerCase())?' '+cityAlt:''));
  out.push(core);
 }
 return [...new Set(out)].slice(0,3);
}
function anchored(p,anchor){return {...p,identity_status:ANCHOR,identity_anchors:[...new Set([...(p.identity_anchors||[]),anchor])],
 identity_risk_flags:[...new Set([...(p.identity_risk_flags||[]),'file_name_does_not_identify_place_visual_identity_required'])]};}
function checkedPhotos(photos){
  const seen=new Set(),found=[];
  for(const p of photos||[]){
    if(!proof.licenseClaim(p)||
      !['name_match_requires_visual_review','wikidata_associated_photo_requires_visual_review','openverse_indexed_original_commons_requires_visual_review',
        'human_matched_external_requires_visual_review',ANCHOR].includes(p.identity_status))continue;
    const id=p.file_sha1||p.source_url;
    if(seen.has(id))continue;
    seen.add(id);found.push(p);
  }
  return found;
}
function stateFor(place,photos,queries,errors,successful,extras={}){
  const all=checkedPhotos(photos),anchors=all.filter(x=>x.identity_status===ANCHOR),viable=all.filter(x=>x.identity_status!==ANCHOR);
  // L28.1: Flickr (Openverse lane) never displaces Commons: the shortlist is
  // built from Commons files, name-matched Flickr files follow, anchors last.
  // L29: Pixabay follows the same rule (after Flickr).
  const flickrViable=[...viable.filter(x=>x.provider===flickrLane.PROVIDER),...viable.filter(x=>x.provider==='pixabay')];
  const picks=commons.shortlist(flickrViable.length?viable.filter(x=>x.provider!==flickrLane.PROVIDER&&x.provider!=='pixabay'):viable,{target:5,place});
  if(flickrViable.length)picks.alternatives=[...picks.alternatives,...flickrViable];
  // L26.1: anchored files follow the name-matched ones (never displace them).
  if(anchors.length)picks.alternatives=[...picks.alternatives,...anchors];
  const plan=galleryPlan.plan(place,{pictures:extras.galleryPictures||null});
  // One promising metadata candidate may satisfy the preliminary threshold
  // in L20.1; it never satisfies visual/cover/rights proof. Target is separate.
  const minimum=plan?.minimum_verified_images??MIN_IMAGES;
  const status=viable.length>=minimum?
    'sufficient_unverified_commons_metadata':
    successful>0&&errors.length===0?'insufficient_commons_metadata':
    'temporarily_unavailable_or_incomplete';
  return {schema:1,candidate_ref:place.candidate_ref,name:place.name,
    checked_at:new Date().toISOString(),status,
    metadata_sufficient:status==='sufficient_unverified_commons_metadata',
    name_matched_license_records:viable.length,
    ...(anchors.length?{anchor_candidates_for_visual_review:anchors.length}:{}),
    motif_focused_candidates:viable.filter(x=>motif.focused(x,place)).length,
    official_photo_rights_cleared:0,visually_verified:0,
    source_url:place.source_url,
    ...(plan?{gallery_metadata_target:plan.target_images,gallery_metadata_target_met:viable.length>=plan.target_images,
      gallery_metadata_minimum_candidate_goal:minimum,
      gallery_progress:require('./route-luna-adaptive-images.cjs').galleryProgress(place,{...(extras.galleryPictures||{}),media_candidates:viable.length},extras.galleryPictures?.gallery_research_sources||[])}:{}),
    queries,provider_errors:errors,
    free_requests_succeeded:successful,paid_eur:0,
    discovery_methods:extras.methods||[],
    unverified_openverse_leads:extras.openverse||[],
    nearby_commons_geotagged_leads:extras.nearby||[],
    candidate_images_still_need_visual_and_license_review:true,
    photos:picks.shortlist,alternatives:picks.alternatives,
    publication_allowed:false};
}
async function scanOne(place,{search=commons.commonsSearch,
  contact=process.env.ROUTE_WIKIMEDIA_CONTACT||'https://github.com/leontattooart',
  resolveEntity=broad.resolveEntity,
  getCommons=broad.getCommons,
  getOpenverse=broad.getOpenverse,getWiki=expansion.getWiki,getPixabay=process.env.PIXABAY_API_KEY?require('./route-luna-pixabay.cjs').getPixabay:null,previous=null,root=null,expand=false,excludeIds=[],continuationV2=false,galleryPictures=null}={}){
  // The first test used TWO Commons text searches and missed 16/19 venues.
  // Now inspect individual Thai spelling and transliteration first, then
  // identity+location-matched Wikidata P18/P373 Commons files/categories.
  // Openverse is a free fallback LEAD only: its aggregated rights metadata
  // cannot pass the strict original Commons file-level legal gate.
  // Resume only the same venue; keep earlier successful candidates.
  const same=previous?.candidate_ref===place.candidate_ref&&
    previous?.source_url===place.source_url?previous:null;
  // L24.8: new campaigns read the camera location from the same metadata and
  // drop clear metadata contradictions before any paid visual review.
  const resilient=Boolean(root)&&require('./route-luna-coordinator-mode.cjs').scaleResilience(require('./route-luna-budget-policy.cjs').readCampaignBudget(root));
  if(resilient)place={...place,capture_camera_location:true};
  const open=Boolean(root)&&require('./route-luna-coordinator-mode.cjs').openEvidence(require('./route-luna-budget-policy.cjs').readCampaignBudget(root));
  const ovSearch=open&&require('./route-luna-coordinator-mode.cjs').openverseSearch(require('./route-luna-budget-policy.cjs').readCampaignBudget(root));
  const pixabaySearch=ovSearch&&require('./route-luna-coordinator-mode.cjs').photoMirror(require('./route-luna-budget-policy.cjs').readCampaignBudget(root))&&Boolean(getPixabay);
  const otherPlaceQualifiers=new Set(same?.other_same_name_place_qualifiers||[]);
  const photos=[],seen=new Set(),errors=[],methods=[...(same?.discovery_methods||[])];
  let actualRequests=0;
  const runProvider=async fn=>{try{const result=await fn();actualRequests++;return result;}catch(e){if(e.code!=='FREE_IMAGE_PROVIDER_BACKOFF')actualRequests++;throw e;}};
  const queryOnce=(query,options)=>memory.metadata(root,place,'image',memory.textKey(query),()=>runProvider(()=>search(query,options)),{allowFreeImageRetry:true});
  const commonsOnce=(url,options)=>memory.metadata(root,place,'image','commons:'+memory.normalizeUrl(url),()=>runProvider(()=>getCommons(url,options)),{allowFreeImageRetry:true});
  const openverseOnce=url=>memory.metadata(root,place,'image','openverse:'+memory.normalizeUrl(url),()=>runProvider(()=>getOpenverse(url)),{allowFreeImageRetry:true});
  const completed=new Set(same?.completed_query_keys||[]);
  const excluded=new Set(excludeIds);
  // A buffer of five independent promising files plus alternatives. Stop
  // expanding only when there is enough fresh material, not at three hits.
  const freshCount=()=>checkedPhotos(photos).filter(x=>x.identity_status!==ANCHOR&&!excluded.has(x.id)&&motif.focused(x,place)&&
    !(resilient&&commons.metadataContradiction(place,x,{qualifiers:[...otherPlaceQualifiers]}))).length;
  const profilePlan=galleryPlan.plan(place,{expand,pictures:galleryPictures});
  const desired=profilePlan?.metadata_target??MIN_IMAGES;
  const buffer=profilePlan?.scout_buffer_target??(expand?5:8);
  const enough=()=>freshCount()>=buffer;
  let entity=null;const roots=[],continuations=[];
  let retryAfter=0,successful=Number(same?.free_requests_succeeded||0);
  function providerError(prefix,error){
    if(error?.code==='LOCAL_SEARCH_ALREADY_ATTEMPTED'&&!error.retry_at)return;
    errors.push((prefix+':'+String(error?.message||error)).slice(0,180));
    const when=Date.parse(error?.retry_at||'');
    if(Number.isFinite(when))retryAfter=Math.max(retryAfter,when);
  }
  function add(p,method){
    if(open&&p?.identity_status==='weak_or_ambiguous_name_match'&&proof.licenseClaim(p))p=anchored(p,'partial_name_match:'+method);
    const id=p.file_sha1||p.source_url;
    const file=fileIdentity(p.source_url);
    if(file&&root&&memory.reserve(root,place,'image','file:'+file,{kind:'original_file_metadata'}))
      memory.finish(root,place,'image','file:'+file,'settled',{result:[p]});
    if(!id||seen.has(id)||file&&seen.has('commons:'+file))return;
    seen.add(id);if(file)seen.add('commons:'+file);photos.push(p);methods.push(method);
  }
  for(const item of checkedPhotos([...(same?.photos||[]),...(same?.alternatives||[])]))
    add(item,item.discovery_origin||'reused_free_metadata');
  // L31: the place's photos from the area's photo atlas come first. They were
  // fetched once for the whole area (no request here), keep the exact Commons
  // record and the known identity statuses, and still need the unchanged paid
  // visual review. A rich atlas place fills the buffer, so the per-place
  // provider searches below are skipped. Absent marker = historical.
  const atlasLib=require('./route-luna-photo-atlas.cjs'),atlasData=root?atlasLib.forCampaign(root):null;
  let atlasMatch=null;
  if(atlasData){
    const served=atlasLib.photosForCandidate(atlasData,place);atlasMatch=served.match;
    for(const p of served.photos)add(p,'photo_atlas');
  }
  let matchedAliases=[...(same?.matched_entity_aliases||[])];
  // Entity-bound files/categories before text searches; association is
  // not proof of either image identity or legal rights.
  try{
    if(!profilePlan||!enough())entity=await memory.metadata(root,place,'image','wikidata:entity',()=>runProvider(()=>resolveEntity(place)));
    if(entity){
      const hints=broad.entityHints(place,entity);roots.push(...hints.images.categories);
      matchedAliases=[...new Set([...hints.aliases,...matchedAliases])].slice(0,12);
      for(const call of broad.commonsPlan(hints.images,{maxCategories:2}).slice(0,3)){
        if(enough()||!expansion.canWork())break;
        const key='commons:'+call.url;
        if(completed.has(key)){
          const prior=root&&memory.lookup(root,place,'image','commons:'+memory.normalizeUrl(call.url));
          if(prior?.result?.continue)continuations.push({url:call.url,raw:prior.result,origin:call.kind});
          continue;
        }
        try{
          const raw=await commonsOnce(call.url,{contact});
          successful++;completed.add(key);
          if(raw?.continue)continuations.push({url:call.url,raw,origin:call.kind});
          for(const p of broad.directCandidates(raw,place,call.kind))add(p,call.kind);
        }catch(error){providerError(call.kind,error);}
      }
    }
  }catch(error){providerError('wikidata',error);}
  const enriched={...place,aliases:[...new Set([...(place.aliases||[]),...matchedAliases,...broad.sourceAliasVariants(place)])]};
  const aliases=[...broad.sourceAliasVariants(enriched),...(enriched.aliases||[])];
  const modelTerms=Array.isArray(place.photo_search_terms)?
    place.photo_search_terms.filter(x=>typeof x==='string'&&x.length>=3).slice(0,3):[];
  const planned=commons.queryPlan(enriched,{maxQueries:4});
  const queries=[...new Map([
    ...motif.prioritizeQueries(place,planned,modelTerms,[...matchedAliases,...aliases])
  ].map(x=>String(x).normalize('NFKC').trim().slice(0,145)).filter(x=>x.length>=3)
    .map(x=>[x.toLowerCase().replace(/\s+/gu,' '),x])).values()].slice(0,expand?12:6);
  // L26.2: Commons titles often use another spelling (Ko/Koh) and omit the
  // type word ("Taling Ngam, Ko Samui" for "Taling Ngam Beach"). Up to two
  // extra FREE variants, new campaigns only.
  if(open){const have=new Set(queries.map(x=>x.toLowerCase().replace(/\s+/gu,' ')));
   for(const v of spellingVariants(place))if(!have.has(v.toLowerCase())){queries.splice(Math.min(1,queries.length),0,v);have.add(v.toLowerCase());}}
  const allQueries=[...new Set([...(same?.queries||[]),...queries])];
  for(const query of queries){
    const key='text:'+query.toLowerCase().replace(/\s+/gu,' ');
    if(enough()||!expansion.canWork())break;
    const url=commons.requestUrl(query,{count:25});
    if(completed.has(key)){
      const prior=root&&memory.lookup(root,place,'image',memory.textKey(query));
      if(prior?.result?.continue)continuations.push({url,raw:prior.result,origin:'commons_text'});
      continue;
    }
    try{
      const data=await queryOnce(query,{contact,count:25});
      successful++;completed.add(key);
      if(data?.continue)continuations.push({url,raw:data,origin:'commons_text'});
      for(const p of commons.fromApi(data,enriched))
        add({...p,discovery_origin:'commons_text_search'},'commons_text');
    }catch(error){providerError('commons_text',error);}
  }
  // Use alternative free origins before repeating a broad text query.
  const request=async(url,origin)=>{
    if(!expansion.canWork())return null;
    const key='expanded:'+memory.normalizeUrl(url);
    if(completed.has(key)&&!root)return null;
    try{const data=await commonsOnce(url,{contact});successful++;completed.add(key);return data;}
    catch(e){providerError(origin,e);return null;}
  };
  const addBatch=(raw,origin)=>{
    const found=origin==='commons_text'?commons.fromApi(raw,enriched):
      broad.directCandidates(raw,enriched,origin==='commons_subcategory_files'||origin==='wikipedia_commons_original'||origin==='osm_commons_file_lead'?'wikidata_P373_category':origin);
    for(const item of found)add({...item,discovery_origin:origin},origin);
  };
  if(!enough()&&expansion.canWork()){
    for(const link of expansion.siteLinks(place,entity)){
      if(enough()||!expansion.canWork())break;
      try{
        const url=expansion.wikiUrl(link);
        const doc=await memory.metadata(root,place,'image','wikipedia:'+memory.normalizeUrl(url),()=>runProvider(()=>getWiki(url,{contact})),{allowFreeImageRetry:true});
        successful++;
        const titles=expansion.articleFiles(doc);
        for(let i=0;i<titles.length&&!enough()&&expansion.canWork();i+=12){
          const raw=await request(broad.metadataUrl({titles:titles.slice(i,i+12).join('|')}),'wikipedia_commons_original');
          if(raw)addBatch(raw,'wikipedia_commons_original');
        }
      }catch(e){providerError('wikipedia',e);}
    }
    const tagged=expansion.taggedCommons(place);
    if(tagged.files.length&&!enough()){
      const raw=await request(broad.metadataUrl({titles:tagged.files.join('|')}),'osm_commons_file_lead');
      if(raw)addBatch(raw,'osm_commons_file_lead');
    }
    await expansion.expandCategories(roots,{request,add:addBatch,enough});
    await expansion.expandCategories(tagged.categories.filter(x=>!roots.includes(x)),{request,add:addBatch,enough,rootFilesAlready:false});
    // If Wikidata has no matching entity/category, search the Commons
    // category index itself, using full names rather than guessing URLs.
    if(!roots.length&&!enough()){
      const discovered=[];
      for(const term of [place.name,place.original_name].filter(Boolean).slice(0,2)){
        if(enough()||!expansion.canWork())break;
        const raw=await request(broad.metadataUrl({generator:'search',gsrnamespace:14,gsrsearch:String(term).slice(0,145),gsrlimit:12}),'commons_category_search');
        for(const page of raw?.query?.pages||[]){
          if(page.ns!==14||typeof page.title!=='string')continue;
          if(resilient){
            // L24.8: a generic name part alone ("Seepark") never selects another
            // place's category; its disambiguating qualifier is remembered.
            const verdict=commons.specificCategory(enriched,page.title);
            if(verdict.accept)discovered.push(page.title);else verdict.qualifiers.forEach(q=>otherPlaceQualifiers.add(q));
          }else if(commons.matchSignals(enriched,page.title.slice(9)).identity_status==='name_match_requires_visual_review')
            discovered.push(page.title);
        }
      }
      await expansion.expandCategories(discovered.slice(0,4),{request,add:addBatch,enough,rootFilesAlready:false});
    }
    for(const x of continuations){if(enough()||!expansion.canWork())break;await expansion.paginate(x.url,x.raw,{request,add:addBatch,origin:x.origin,enough});}
  }
  const nearby=[...(same?.nearby_commons_geotagged_leads||[])];
  // Commons geotagged photos in a small neighborhood. The model's
  // coordinates are UNVERIFIED, so a nearby file alone is NOT venue proof.
  // Keep files with weak names as optional human leads; only independent
  // name-matched photos can pass the automated photo preflight.
  if(!enough()&&expansion.canWork()&&
    Number.isFinite(place.latitude)&&Number.isFinite(place.longitude)){
    for(const radius of expansion.georadii(place)){
    if(enough()||!expansion.canWork())break;
    try{
      const geoUrl=broad.metadataUrl({
        generator:'geosearch',
        ggscoord:place.latitude+'|'+place.longitude,
        ggsradius:radius,ggsnamespace:6,ggslimit:25
      });
      const raw=await commonsOnce(geoUrl,{contact});
      successful++;
      for(const p of commons.fromApi(raw,enriched)){
        if(p.identity_status==='name_match_requires_visual_review'){
          add({...p,discovery_origin:'commons_geotagged_name_match'},
            'commons_geotagged_named');
        }else if(open&&proof.licenseClaim(p)&&photos.filter(x=>x.discovery_origin==='commons_geotag_anchor').length<MAX_GEO_ANCHORS){
          add(anchored({...p,discovery_origin:'commons_geotag_anchor'},'commons_geotag_within_'+radius+'m'),'commons_geotag_anchor');
        }else if(proof.licenseClaim(p)&&nearby.length<12&&!nearby.some(x=>x.source_url===p.source_url)){
          nearby.push({provider:'wikimedia_commons',
            source_url:p.source_url,file_title:p.file_title,
            identity_status:'geographically_near_but_place_unproven',
            license_status:'metadata_not_legally_verified',
            human_visual_identity_required:true});
        }
      }
    }catch(error){providerError('commons_geo',error);}
    }
  }
  const openverse=[...(same?.unverified_openverse_leads||[])];
  if(freshCount()<desired&&expansion.canWork()){
    // L28 (new campaigns): spelling variants and name + area, a second page
    // when page one held the place, query-anchored results kept for review.
    const area=place.city||place.region||'';
    const terms=ovSearch?[...new Set([place.name,...spellingVariants(place),
      area&&!String(place.name||'').toLowerCase().includes(String(area).toLowerCase())?place.name+' '+area:null,
      ...(profilePlan?.motif_queries||[]),...aliases])].filter(Boolean).slice(0,expand?5:4):
      [...new Set([place.name,...(profilePlan?.motif_queries||[]),...aliases])].filter(Boolean).slice(0,expand?3:2);
    const ovQueue=terms.map(term=>({term,page:1}));
    for(let ovIndex=0;ovIndex<ovQueue.length;ovIndex++){
    const {term,page}=ovQueue[ovIndex];
    if(freshCount()>=desired||!expansion.canWork())break;
    try{
      const raw=await openverseOnce(page===1?broad.openverseUrl(term):broad.openverseUrl(term,{page}));
      successful++;
      const indexed=broad.openverseCandidates(raw,enriched,ovSearch?{queryAnchor:term}:{}).slice(0,20);
      if(ovSearch&&page===1&&Number(raw?.page_count)>1&&indexed.some(x=>x.identity_status!==ANCHOR))ovQueue.push({term,page:2});
      // L28.1 (user decision): Flickr photos with the Openverse licence record
      // become review candidates; Commons stays preferred (stateFor order).
      if(ovSearch)for(const p of indexed){
        if(!flickrLane.photoId(p.source_url))continue;
        const rec=(raw?.results||[]).find(r=>'openverse:'+r.id===p.id);
        const photo=flickrLane.fromOpenverse(p,rec,{retrievedAt:new Date().toISOString()});
        if(photo&&photos.filter(x=>x.provider===flickrLane.PROVIDER).length<MAX_FLICKR)add(photo,photo.discovery_origin);
      }
      const anchorTitles=new Set();
      for(const p of indexed){
        if(openverse.some(x=>x.source_url===p.source_url)||openverse.length>=40)continue;
        openverse.push({provider:p.provider,source_url:p.source_url,
          file_title:p.file_title,license:p.license,license_url:p.license_url,
          needs_original_rights_and_venue_identity_verification:true});
      }
      // Openverse indexes original Commons pages with alternate labels and
      // tags. Resolve those ORIGINAL file records in one bounded Commons API
      // batch. Never trust aggregate licensing by itself.
      const titleSet=new Set();
      for(const p of indexed){
        try{
          const u=new URL(p.source_url);
          if(u.hostname!=='commons.wikimedia.org'||!u.pathname.startsWith('/wiki/File:'))
            continue;
          const title=decodeURIComponent(u.pathname.slice('/wiki/'.length))
            .replace(/_/gu,' ');
          if(title.length<=190&&/^File:/u.test(title)){titleSet.add(title);if(p.identity_status===ANCHOR)anchorTitles.add(title.toLowerCase());}
        }catch{}
      }
      // L28: Commons originals listed by page id (?curid=N), one bounded batch.
      const pageIds=ovSearch?[...new Set(indexed.filter(x=>x.commons_pageid).map(x=>x.commons_pageid))].slice(0,16):[];
      if(pageIds.length&&freshCount()<desired&&expansion.canWork()){
        try{
          const byId=new Map(indexed.filter(x=>x.commons_pageid).map(x=>[x.commons_pageid,x]));
          const fileDoc=await commonsOnce(broad.metadataUrl({pageids:pageIds.join('|')}),{contact});
          successful++;
          const ids=new Map((fileDoc?.query?.pages||[]).map(pg=>[String(pg.title||'').toLowerCase(),String(pg.pageid)]));
          for(const item of commons.fromApi(fileDoc,place)){
            const lead=byId.get(ids.get(item.file_title.toLowerCase()));
            if(!lead)continue;
            if(lead.identity_status===ANCHOR&&item.identity_status!=='name_match_requires_visual_review'){
              add(anchored({...item,discovery_origin:'openverse_query_anchor_commons_original'},'openverse_query:'+String(term).slice(0,120)),'openverse_query_anchor');
              continue;
            }
            add({...item,discovery_origin:'openverse_commons_original_reverified',
              identity_status:item.identity_status==='name_match_requires_visual_review'?item.identity_status:'openverse_indexed_original_commons_requires_visual_review',
              identity_risk_flags:[...(item.identity_risk_flags||[]),'openverse_search_tag_needs_independent_visual_venue_identity']},'openverse_original_commons_checked');
          }
        }catch(error){providerError('openverse_original_commons',error);}
      }
      if(titleSet.size){
        try{
          const allTitles=[...titleSet];
          for(let offset=0;offset<allTitles.length&&freshCount()<desired&&expansion.canWork();offset+=8){
          const titles=allTitles.slice(offset,offset+8);
          const fileDoc=await commonsOnce(broad.metadataUrl({
            titles:titles.join('|')}),{contact});
          successful++;
          const allowed=new Set(titles.map(x=>x.toLowerCase()));
          for(const item of commons.fromApi(fileDoc,place)){
            if(!allowed.has(item.file_title.toLowerCase()))continue;
            // L28: a Commons original reached only through the query (no
            // name in Openverse title/tags) stays an anchor unless the
            // original Commons record itself names the place.
            if(anchorTitles.has(item.file_title.toLowerCase())&&item.identity_status!=='name_match_requires_visual_review'){
              add(anchored({...item,discovery_origin:'openverse_query_anchor_commons_original'},'openverse_query:'+String(term).slice(0,120)),'openverse_query_anchor');
              continue;
            }
            add({...item,discovery_origin:'openverse_commons_original_reverified',
              identity_status:item.identity_status==='name_match_requires_visual_review'?
                item.identity_status:
                'openverse_indexed_original_commons_requires_visual_review',
              identity_risk_flags:[...(item.identity_risk_flags||[]),
                'openverse_search_tag_needs_independent_visual_venue_identity']},
              'openverse_original_commons_checked');
          }
          }
        }catch(error){
          providerError('openverse_original_commons',error);
        }
      }
    }catch(error){providerError('openverse',error);}
    }
  }
  // L29: Pixabay (key only from the environment), after Commons and Openverse,
  // at most two queries and MAX_PIXABAY photos per place; cache key without the key.
  if(pixabaySearch&&freshCount()<desired&&expansion.canWork()){
    const pixabay=require('./route-luna-pixabay.cjs');
    const area=place.city||place.region||'';
    const pq=[...new Set([area&&!String(place.name||'').toLowerCase().includes(String(area).toLowerCase())?place.name+' '+area:null,place.name])].filter(Boolean).slice(0,2);
    for(const q of pq){
      if(freshCount()>=desired||!expansion.canWork())break;
      try{
        const url=pixabay.searchUrl(q);
        const data=await memory.metadata(root,place,'image','pixabay:'+memory.normalizeUrl(url),()=>runProvider(()=>getPixabay(url)),{allowFreeImageRetry:true});
        successful++;
        for(const p of pixabay.candidates(data,place,{query:q})){
          if(photos.filter(x=>x.provider==='pixabay').length>=MAX_PIXABAY)break;
          add(p,p.discovery_origin);
        }
      }catch(error){providerError('pixabay',error);}
    }
  }
  let contradictions=[];
  if(resilient){
    const qualifiers=[...otherPlaceQualifiers];
    for(let i=photos.length-1;i>=0;i--){
      const verdict=commons.metadataContradiction(place,photos[i],{qualifiers});
      if(verdict){contradictions.push({id:photos[i].id,file_title:String(photos[i].file_title||'').slice(0,160),...verdict});photos.splice(i,1);}
    }
  }
  const state=stateFor(place,photos,allQueries,errors,successful,{
    methods:[...new Set(methods)],openverse,nearby,galleryPictures});
  if(resilient){
    state.other_same_name_place_qualifiers=[...otherPlaceQualifiers].slice(0,30);
    state.metadata_contradictions_dropped_before_paid_review=[...(same?.metadata_contradictions_dropped_before_paid_review||[]),...contradictions.reverse()]
      .filter((x,i,a)=>a.findIndex(y=>y.id===x.id)===i).slice(-80);
  }
  if(atlasData)state.photo_atlas=atlasMatch||{atlas_place_id:null,reason:'no_atlas_place_with_matching_name'};
  state.completed_query_keys=[...completed];
  state.expanded_free_search=true;
  state.free_search_buffer_target=buffer;
  if(profilePlan)state.gallery_free_plan=profilePlan;
  state.matched_entity_aliases=matchedAliases;
  if(continuationV2)state.actual_scout_requests=actualRequests;
  if(retryAfter>0)state.retry_after_at=new Date(retryAfter).toISOString();
  if(!expansion.canWork()&&freshCount()<desired){state.status='temporarily_unavailable_or_incomplete';state.metadata_sufficient=false;state.time_deferred=true;}
  return state;
}
function canRetry(entry,nowMs=Date.now()){
  if(!entry||entry.status!=='temporarily_unavailable_or_incomplete'||
     (entry.retry_count||0)>=3)return false;
  const last=Date.parse(entry.checked_at||'');
  const delay=60000*2**(entry.retry_count||0);
  const retryAt=Date.parse(entry.retry_after_at||'');
  return (!Number.isFinite(retryAt)||nowMs>=retryAt)&&
    (!Number.isFinite(last)||nowMs-last>=delay);
}
// L30.1: licensed anchored photos (identity left to the visual review) are a
// real image prospect for a reserve lead in open-evidence campaigns.
function anchorProspect(entry){
  return entry?.schema===1&&['sufficient_unverified_commons_metadata','insufficient_commons_metadata'].includes(entry.status)&&
    checkedPhotos([...(entry.photos||[]),...(entry.alternatives||[])]).some(x=>x.identity_status===ANCHOR);
}
function good(entry){
  const minimum=entry?.gallery_metadata_minimum_candidate_goal===1&&entry?.gallery_progress?.minimum_verified_images===1?1:MIN_IMAGES;
  return entry?.schema===1&&
    entry.status==='sufficient_unverified_commons_metadata'&&
    entry.metadata_sufficient===true&&
    entry.name_matched_license_records>=minimum&&
    checkedPhotos([...(entry.photos||[]),...(entry.alternatives||[])]).length>=minimum;
}
function report(root,found,entries){
  const all=found.map(p=>entries[p.candidate_ref]).filter(Boolean);
  return {schema:1,engine:VERSION,
    checked:all.length,
    metadata_promising:all.filter(good).length,
    insufficient:all.filter(e=>e.status==='insufficient_commons_metadata').length,
    provider_unavailable:all.filter(e=>e.status==='temporarily_unavailable_or_incomplete').length,
    unsuitable_names:all.filter(e=>e.status==='insufficient_commons_metadata')
      .map(e=>e.name),
    status:'preliminary_media_only_not_lawful_photo_approval',
    paid_eur:0,publication_allowed:false};
}
async function scanBatch({root,candidates,scan=scanOne,maxChecks=72,now=Date.now,continuationV2=false}={}){
  if(!root||!Array.isArray(candidates)||
    !Number.isSafeInteger(maxChecks)||maxChecks<1||maxChecks>50000)
    throw Error('Invalid free image screen');
  fs.mkdirSync(root,{recursive:true});
  const file=path.join(root,'luna-free-image-screen.json');
  const old=fs.existsSync(file)?read(file):null;
  if(old&&(old.engine!==VERSION||!old.entries||Array.isArray(old.entries)))
    throw Error('Wrong free image screen checkpoint');
  const entries=old?.entries||{},fresh=[];
  const frozen=fs.existsSync(path.join(root,'luna-ai-candidate-pool.json'));
  const superseded=[];
  const blockedFrozen=[];
  const manualByCountry=new Map();
  // Snapshot eligibility in original candidate order; at most maxChecks new
  // records may be scheduled. Worker completions commit atomically per venue.
  const pending=[];
  let slots=Object.keys(entries).length;
  for(const place of candidates){
    const existing=entries[place.candidate_ref];
    const sourceChanged=Boolean(existing&&existing.source_url!==place.source_url);
    if(sourceChanged&&frozen){
      blockedFrozen.push(place.candidate_ref);
      continue;
    }
    if(sourceChanged)superseded.push({candidate_ref:place.candidate_ref,
      previous_source_url:existing.source_url,
      new_source_url:place.source_url,
      old_snapshot:existing,publication_allowed:false});
    if(!manualByCountry.has(place.country_code))manualByCountry.set(place.country_code,licensed.load(root,place.country_code));
    const approved=manualByCountry.get(place.country_code)[place.candidate_ref]||[];
    const approvedKnown=approved.every(p=>
      [...(existing?.photos||[]),...(existing?.alternatives||[])]
        .some(x=>x.id===p.id));
    if(existing&&!sourceChanged&&!canRetry(existing,now())&&approvedKnown)continue;
    if(!existing&&slots>=maxChecks)break;
    if(!existing)slots++;
    pending.push({place,existing,sourceChanged,approved});
  }
  await freeWork.each(pending,async({place,existing,sourceChanged,approved})=>{
    let item;
    if(approved.length>=(galleryPlan.plan(place)?.target_images??MIN_IMAGES)){
      item=stateFor(place,approved,[],[],1,{methods:['reviewed_external_original']});
    }else{
      try{item=existing&&!sourceChanged&&!canRetry(existing,now())?existing:await scan(place,{previous:sourceChanged?null:existing,root,...(continuationV2?{continuationV2:true}:{})});}
      catch(error){
        item=stateFor(place,[],[],[String(error?.message||error).slice(0,180)],0);
      }
      if(approved.length){
        const before=item;
        item=stateFor(place,[...(item.photos||[]),...(item.alternatives||[]),
          ...approved],item.queries||[],item.provider_errors||[],
          item.free_requests_succeeded||0,{
            methods:[...(item.discovery_methods||[]),'reviewed_external_original'],
            openverse:before.unverified_openverse_leads,nearby:before.nearby_commons_geotagged_leads});
        item.completed_query_keys=before.completed_query_keys||[];
        item.matched_entity_aliases=before.matched_entity_aliases||[];
        item.expanded_free_search=before.expanded_free_search===true;
        if(before.retry_after_at)item.retry_after_at=before.retry_after_at;
        if(continuationV2)item.actual_scout_requests=before.actual_scout_requests;
      }
    }
    if(item?.candidate_ref!==place.candidate_ref||item.schema!==1)
      throw Error('Image screening returned a different venue or bad schema');
    item.retry_count=existing&&!sourceChanged?(existing.retry_count||0)+(continuationV2&&item.actual_scout_requests===0?0:1):0;
    if(continuationV2&&existing&&!sourceChanged&&item.actual_scout_requests===0)item.retry_without_provider_request=true;
    item.last_retry_at=existing?new Date(now()).toISOString():null;
    entries[place.candidate_ref]=item;fresh.push(place.candidate_ref);
    atomic(file,{schema:1,engine:VERSION,entries,publication_allowed:false});
  });
  const summary=report(root,candidates,entries);
  summary.unscanned_due_to_capacity_or_stale_frozen_identity=candidates
    .filter(p=>!entries[p.candidate_ref]||
      entries[p.candidate_ref].source_url!==p.source_url)
    .map(p=>p.candidate_ref).slice(0,100);
  summary.further_free_review_needed=summary.unscanned_due_to_capacity_or_stale_frozen_identity.length>0;
  summary.frozen_identity_mismatches=blockedFrozen;
  if(superseded.length){
    try{atomic(path.join(root,'luna-free-image-superseded-source-records.json'),
      {schema:1,entries:superseded,never_approved_as_media:true});}
    catch(error){summary.optional_archive_warning=String(error.message||error).slice(0,180);}
  }
  atomic(path.join(root,'luna-free-image-summary.json'),summary);
  return {entries,summary,newly_screened:fresh.length};
}
function seedPhotoReports(root,candidates,entries,{offset=0,allowIncomplete=false,areaId=null}={}){
  if(!Number.isInteger(offset)||offset<0)throw Error('Invalid media report slot offset');
  // Media reports created here contain only free Commons imageinfo metadata.
  // They are still subject to the paid visual identity check and rights review.
  for(let i=0;i<candidates.length;i++){
    const place=candidates[i],e=entries[place.candidate_ref];
    if(!e||e.source_url!==place.source_url||(!allowIncomplete&&!good(e)))
      throw Error('PAID_PREFLIGHT_BLOCK: stale or weak free media for '+place.name);
    const dir=path.join(root,'places',String(i+offset+1).padStart(3,'0'));
    fs.mkdirSync(dir,{recursive:true});
    const file=path.join(dir,'media-batch-01.json');
    if(fs.existsSync(file)){
      const old=read(file).reports?.[0];
      if(old?.place_ref!==place.candidate_ref)
        throw Error('Existing image report belongs to another POI');
      if(areaId)require('../route-luna-five-sequential.cjs').seedWork(dir,place,areaId);
      continue;
    }
    const picks=[...(e.photos||[]),...(e.alternatives||[])];
    const selected=checkedPhotos(picks);
    atomic(file,{schema:1,engine:'route-luna-free-image-screen-reuse-v1',
      publication_allowed:false,api_cost_usd:0,
      reports:[{place_ref:place.candidate_ref,name:place.name,source_url:place.source_url,
        photo_candidates:selected.slice(0,5),
        alternatives:selected.slice(5),
        image_candidates:selected.length,
        errors:e.provider_errors||[],
        source:'original_file_metadata_commons_or_human_verified_external',
        visually_verified:false,file_level_rights_verified:false,
        approved_images:0,publication_allowed:false,
        completed_free_photo_queries:e.completed_query_keys||[],
        expanded_free_search:e.expanded_free_search===true,
        ...(e.expanded_free_search===true?{local_visual_ranking_version:'B12_LOCAL_RANK_V1'}:{}),
        ...(e.image_webcrawler?{image_webcrawler:e.image_webcrawler}:{}),
        free_metadata_incomplete:allowIncomplete&&!good(e)}]});
    if(areaId)require('../route-luna-five-sequential.cjs').seedWork(dir,place,areaId);
  }
}
module.exports={anchorProspect,spellingVariants,ANCHOR,anchored,VERSION,MIN_IMAGES,checkedPhotos,stateFor,scanOne,good,canRetry,
  report,scanBatch,seedPhotoReports};

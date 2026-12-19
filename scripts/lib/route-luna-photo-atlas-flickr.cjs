'use strict';
// L31 extension (user decision 2026-12-03): Flickr photos through the
// registered, free Openverse client become a further atlas source.
//
// Reuses the existing L28.1 lane unchanged (route-luna-openverse-flickr):
// only CC0 / PDM / CC BY / CC BY-SA, author named unless public domain,
// canonical Flickr page + live.staticflickr.com file, >= 1000 x 650 px, the
// Openverse index record kept as licence evidence. Here only WHERE to search
// changes: once per atlas place (not per paid candidate), Flickr only
// (source=flickr), so Commons results no longer crowd Flickr out of the page.
//
// A Flickr result must repeat the place name in its title or tags (Openverse
// has no coordinates). It is an association link 'atlas_flickr_name' that
// counts and is served ONLY when the free local visual pass matches it to the
// place: against named Commons photos of two other contributors, or, for a
// place without Commons photos, against Flickr photos of two other
// contributors that also name the AREA (mutual basis). The paid visual review
// still decides every photo.
const broad=require('./route-free-media-v3.cjs');
const lane=require('./route-luna-openverse-flickr.cjs');
const OPENVERSE='https://api.openverse.org/v1/images/';
const LINK='atlas_flickr_name',MAX_PER_PLACE=25;
function searchUrl(term,{pageSize=20}={}){
 const u=new URL(OPENVERSE);
 u.searchParams.set('q',String(term).slice(0,155));u.searchParams.set('source','flickr');
 u.searchParams.set('license_type','commercial');u.searchParams.set('mature','false');
 u.searchParams.set('page_size',String(pageSize));
 return u.toString();
}
const words=text=>new Set(String(text||'').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean));
// Area words appear in title or tags ("samui", "bodensee"): multiword area
// names are matched as a phrase.
function namesArea(raw,areaWords){
 if(!areaWords?.length)return false;
 const text=' '+[raw?.title,...(raw?.tags||[]).map(t=>t?.name)].filter(Boolean).join(' ').toLowerCase()+' ';
 const w=words(text);
 return areaWords.some(a=>{const s=String(a).toLowerCase().trim();return s.includes(' ')?text.includes(' '+s+' '):w.has(s);});
}
// Which places get a search: visitor places only (never towns, islands,
// districts), places that still lack photos first, then by fame.
function plan(places,{maxQueries=400}={}){
 const rankTier={none:0,thin:1,sufficient:2,rich:3};
 return places.filter(p=>!['settlement','area'].includes(p.kind)&&String(p.label||'').trim().length>=4)
  .sort((a,b)=>(rankTier[a.tier]??0)-(rankTier[b.tier]??0)||(b.sitelinks||0)-(a.sitelinks||0)||(b.footprint?1:0)-(a.footprint?1:0)||a.atlas_place_id.localeCompare(b.atlas_place_id))
  .slice(0,maxQueries);
}
// Pure: Openverse response -> Luna Flickr records with an atlas link.
function recordsFrom(raw,place,{stub,areaWords=[],retrievedAt}={}){
 const out=[];
 for(const c of broad.openverseCandidates(raw,stub,{checkedAt:retrievedAt})){
  if(!lane.photoId(c.source_url))continue;
  const rec=(raw?.results||[]).find(r=>'openverse:'+r.id===c.id);
  const photo=lane.fromOpenverse(c,rec,{retrievedAt});
  if(!photo)continue;
  out.push({photo,link:{id:photo.id,link:LINK,names_area:namesArea(rec,areaWords)}});
  if(out.length>=MAX_PER_PLACE)break;
 }
 return out;
}
// Patient Openverse client: registered token when the GitHub secrets are
// present, serial requests, Retry-After honoured. A total wait budget per
// build window (default 10 min) keeps a rate-limited Openverse from holding a
// window for hours (GE order 2026-12-19: 26 parallel windows got 429 and
// waited in 5-minute steps until the job time limit). Once the budget is
// spent, or a backoff lies beyond it, the client throws OPENVERSE_WAIT_BUDGET
// and the atlas goes on without further Flickr searches.
const DEFAULT_WAIT_BUDGET_MS=(()=>{const m=Number(process.env.ROUTE_ATLAS_OPENVERSE_WAIT_MIN);return (Number.isFinite(m)&&m>=0?m:10)*60000;})();
function makeGetter({getImpl=url=>broad.getOpenverse(url),sleep=ms=>new Promise(r=>setTimeout(r,ms)),gapMs=1100,maxAttempts=5,waitBudgetMs=DEFAULT_WAIT_BUDGET_MS,now=()=>Date.now(),log=()=>{}}={}){
 const stats={requests:0,retries:0,errors:0,waited_ms:0};
 const budgetError=why=>Object.assign(Error('Openverse wait budget exhausted ('+why+')'),{code:'OPENVERSE_WAIT_BUDGET'});
 return {stats,get:async url=>{
  if(stats.waited_ms>=waitBudgetMs&&stats.retries)throw budgetError('spent');
  for(let attempt=0;;attempt++){
   await sleep(gapMs);stats.requests++;
   try{return await getImpl(url);}catch(e){
    const retryAt=e.free_image_retry_at||(e.retry_at?Date.parse(e.retry_at):null);
    const transient=[429,500,502,503,504].includes(e.http_status)||e.code==='FREE_IMAGE_PROVIDER_BACKOFF'||/timeout|aborted|ECONN|fetch failed/iu.test(String(e.message));
    if(!transient||attempt>=maxAttempts-1){stats.errors++;throw e;}
    stats.retries++;
    const wait=Math.min(5*60000,Math.max(retryAt?retryAt-now():0,15000*2**attempt));
    if(stats.waited_ms+wait>waitBudgetMs){stats.errors++;log('   Openverse: wait budget of '+Math.round(waitBudgetMs/60000)+' min spent, no further Flickr searches');throw budgetError('next wait '+Math.round(wait/1000)+'s');}
    log('   Openverse wait '+Math.round(wait/1000)+'s ('+String(e.message).slice(0,60)+')');
    stats.waited_ms+=wait;
    await sleep(wait);
   }
  }
 }};
}
// Adds Flickr links/records to scored atlas places (before the visual pass).
// termsOf(place): search terms best first (atlas searchTerms: "Haad Chaweng
// Noi" -> "Chaweng Noi Beach"); the next term only when one found nothing.
async function apply(places,photos,{get,maxQueries=400,areaWords=[],stubOf,termsOf=p=>[p.label],log=()=>{},now=()=>new Date().toISOString(),pageSize=20}={}){
 const todo=plan(places,{maxQueries});
 const summary={queried:0,failed:0,places_with_flickr:0,photos:0,area_named:0};
 const retrievedAt=now();
 let giveUp=false;
 for(const p of todo){
  if(giveUp)break;
  let found=[];
  const terms=termsOf(p);
  for(const term of (terms.length?terms:[p.label]).slice(0,3)){
   let raw;
   try{raw=await get(searchUrl(term,{pageSize}));summary.queried++;}
   catch(e){summary.failed++;if(e.code==='OPENVERSE_WAIT_BUDGET'){summary.stopped='wait_budget';giveUp=true;break;}if(summary.failed>=25&&summary.failed>summary.queried){log('   Openverse: too many failures, stopping');giveUp=true;break;}continue;}
   found=recordsFrom(raw,p,{stub:stubOf(p),areaWords,retrievedAt});
   if(found.length)break;
  }
  const have=new Set(p.links.map(l=>l.id));let added=0;
  for(const {photo,link} of found){
   if(have.has(photo.id))continue;
   const {relevance_score,identity_status,identity_anchors,identity_risk_flags,...stored}=photo;
   if(!photos[photo.id])photos[photo.id]=stored;
   p.links.push(link);have.add(photo.id);added++;summary.photos++;if(link.names_area)summary.area_named++;
  }
  if(added)summary.places_with_flickr++;
  if(summary.queried%100===0)log('   Openverse '+summary.queried+'/'+todo.length+' places, '+summary.photos+' Flickr photos');
 }
 return {...summary,planned:todo.length};
}
module.exports={DEFAULT_WAIT_BUDGET_MS,LINK,MAX_PER_PLACE,searchUrl,namesArea,plan,recordsFrom,makeGetter,apply};

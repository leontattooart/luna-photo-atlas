'use strict';
// Restricted XML sitemap metadata reader. No external entities, no XML
// execution, no arbitrary content-type relaxation for original evidence.
const hints=require('./route-luna-image-crawl-hints.cjs');
const {safeFetch}=require('./route-source-research.cjs');
const {pinnedFetch}=require('./route-public-https.cjs');
const preflight=require('./route-luna-source-preflight.cjs');
const memory=require('./route-luna-place-search-memory.cjs');
function parse(xml,base){
 if(typeof xml!=='string'||/<!DOCTYPE|<!ENTITY/iu.test(xml)||!/<(?:\w+:)?(?:urlset|sitemapindex)\b/iu.test(xml))return {urls:[],maps:[]};
 const origin=new URL(base).origin,result=new Set(),maps=new Set();
 for(const item of xml.matchAll(/<(?:\w+:)?url\b[^>]*>([\s\S]*?)<\/(?:\w+:)?url\s*>/giu)){
  const raw=item[1].match(/<loc\b[^>]*>([^<]+)<\/loc\s*>/iu)?.[1];
  const url=raw&&hints.safe(raw.trim(),base);
  if(url&&new URL(url).origin===origin)result.add(url);
  if(result.size>=1000)break;
 }
 for(const item of xml.matchAll(/<(?:\w+:)?sitemap\b[^>]*>([\s\S]*?)<\/(?:\w+:)?sitemap\s*>/giu)){
  const raw=item[1].match(/<loc\b[^>]*>([^<]+)<\/loc\s*>/iu)?.[1];
  const url=raw&&hints.safe(raw.trim(),base);
  if(url&&new URL(url).origin===origin)maps.add(url);
  if(maps.size>=8)break;
 }
 return {urls:[...result],maps:[...maps]};
}
async function readMap(root,p,url,{fetchPage=safeFetch}={}){
 const normalized=hints.safe(url,url);
 if(!normalized)throw Error('Unsafe sitemap');
 const origin=new URL(normalized).origin,keyFor=u=>'sitemap:'+memory.normalizeUrl(u);
 const key=keyFor(normalized),prior=memory.lookup(root,p,'image',key);
 if(prior?.status==='settled'&&prior.result)return prior.result;
 const decision=preflight.inspect(root,p,normalized);
 if(decision.action!=='fetch')throw Error(decision.status||'Already checked as original');
 if(!memory.reserve(root,p,'image',key,{kind:'free_sitemap'}))throw Error('Local sitemap already attempted');
 const claimed=[key];
 try{
  let parsed;
  try{
   const page=await fetchPage(normalized,{fetchImpl:pinnedFetch,robotCache:preflight.robotCache(root),includeRawHtml:true,
     sitemapOnly:true,requestTimeoutMs:5500,beforeRedirect:next=>{
       if(!hints.safe(next,next)||new URL(next).origin!==origin)throw Error('Unsafe sitemap redirect');
       const k=keyFor(next),existing=memory.lookup(root,p,'image',k);
       if(existing?.status==='settled'&&existing.result)
         throw Object.assign(Error('Reuse sitemap redirect target'),{code:'LOCAL_SITEMAP_REPLAY',result:existing.result});
       const d=preflight.inspect(root,p,next);if(d.action!=='fetch')throw Error(d.status||'Already checked as original');
       if(claimed.includes(k)||!memory.reserve(root,p,'image',k,{kind:'free_sitemap_redirect'}))throw Error('Local sitemap already attempted');
       claimed.push(k);
     }});
   const doc=parse(page.raw_html,page.url);
   parsed={urls:doc.urls.filter(u=>hints.matchesPlace(u,p)&&hints.MEDIA.test(u)).slice(0,30),maps:doc.maps};
  }catch(e){if(e.code==='LOCAL_SITEMAP_REPLAY')parsed=e.result;else throw e;}
  for(const k of claimed)memory.finish(root,p,'image',k,'settled',{result:parsed});
  return parsed;
 }catch(e){
  for(const k of claimed)memory.finish(root,p,'image',k,'failed',{errorClass:require('./route-source-failure.cjs').classify(e)});
  const failures=require('./route-source-failure.cjs'),status=failures.classify(e);
  if(failures.isUrlFailure(status))require('./route-luna-source-cache.cjs').rememberProbe(root,p,normalized,
    {status,retry_after_at:e.retry_after_at,retry_url:e.retry_url});
  throw e;
 }
}
module.exports={parse,readMap};

'use strict';
// Optional no-cost public metadata expansion. Not a rights verifier.
// Small pages, bounded traversal, no crawling of arbitrary domains.
const commons=require('./route-commons-media.cjs');
const broad=require('./route-free-media-v3.cjs');
const {pinnedFetch}=require('./route-public-https.cjs');
const clock=require('./route-luna-time-budget.cjs');
const MAX_RESULTS=100,MAX_CATEGORIES=8;
function nextUrl(url,raw){
 const c=raw?.continue;if(!c||typeof c!=='object')return null;
 const u=new URL(url);let n=0;
 for(const [k,v] of Object.entries(c)){
  if(!['continue','gsroffset','gcmcontinue','ggscontinue','imcontinue','sroffset','cmcontinue','iicontinue'].includes(k)||
    !['string','number'].includes(typeof v)||String(v).length>500)continue;
  u.searchParams.set(k,String(v));n++;
 }
 return n&&u.toString()!==url?u.toString():null;
}
function taggedCommons(place){
 const tags=place.source_tags||{},out={categories:[],files:[]};
 for(const raw of [tags.wikimedia_commons,tags.image]){
  if(typeof raw!=='string')continue;
  let title=raw;
  if(raw.startsWith('https://'))try{
   const u=new URL(raw);if(u.hostname!=='commons.wikimedia.org'||!u.pathname.startsWith('/wiki/'))continue;
   title=decodeURIComponent(u.pathname.slice(6));
  }catch{continue;}
  if(/^Category:/iu.test(title)){const c=broad.safeCommonsTitle(title,'Category');if(c)out.categories.push(c);}
  else if(/^File:/iu.test(title)){const c=broad.safeCommonsTitle(title,'File');if(c)out.files.push(c);}
 }
 return out;
}
function siteLinks(place,entity){
 const local={TH:['th','en'],DE:['de','en'],AT:['de','en'],CH:['de','fr','it','en'],JP:['ja','en'],VN:['vi','en'],MY:['ms','en'],ID:['id','en']}[place.country_code]||['en'];
 const out=[];
 for(const lang of local){
  const title=entity?.sitelinks?.[lang+'wiki']?.title;
  if(typeof title==='string'&&title.length<=200)out.push({lang,title});
 }
 const tagged=String(place.source_tags?.wikipedia||'').match(/^([a-z]{2,3}):(.{1,200})$/u);
 if(tagged&&local.includes(tagged[1])&&!out.some(x=>x.lang===tagged[1]))out.push({lang:tagged[1],title:tagged[2]});
 return out.slice(0,3);
}
function wikiUrl({lang,title}){
 if(!['th','en','de','fr','it','ja','vi','ms','id'].includes(lang)||typeof title!=='string'||title.length>200)throw Error('Unsupported Wikipedia article');
 const u=new URL('https://'+lang+'.wikipedia.org/w/api.php');
 for(const [k,v] of Object.entries({action:'query',format:'json',formatversion:'2',titles:title,prop:'images',imlimit:'50',redirects:'1',maxlag:'5'}))u.searchParams.set(k,v);
 return u.toString();
}
async function getWiki(url,{contact,fetchImpl=pinnedFetch}={}){
 const u=new URL(url);
 if(!/^https:\/\/(?:th|en|de|fr|it|ja|vi|ms|id)\.wikipedia\.org$/u.test(u.origin)||u.pathname!=='/w/api.php')throw Error('Invalid Wikipedia API');
 const http=require('./route-luna-free-image-http.cjs');http.check('Wikipedia');
 const r=await fetchImpl(url,{method:'GET',headers:{'User-Agent':commons.clientUserAgent(contact),Accept:'application/json'},signal:AbortSignal.timeout(15000)});
 if(!r.ok)throw http.error('Wikipedia',r);
 const s=await r.text();if(Buffer.byteLength(s,'utf8')>500000)throw Error('Wikipedia response too large');
 const doc=JSON.parse(s);http.apiError('Wikipedia',doc);return doc;
}
const pages=raw=>Array.isArray(raw?.query?.pages)?raw.query.pages:[];
const canWork=()=>!clock.expired();
function articleFiles(doc){
 return [...new Set(pages(doc).flatMap(x=>x.images||[]).map(x=>broad.safeCommonsTitle(x.title,'File'))
  .filter(x=>x&&/\.(?:jpe?g|png|webp)$/iu.test(x)&&!/(?:logo|icon|map|flag|symbol)/iu.test(x)))].slice(0,50);
}
async function paginate(url,raw,{request,add,origin,enough,maxResults=MAX_RESULTS}){
 let seen=pages(raw).length,more=nextUrl(url,raw);
 const visited=new Set([url]);
 while(more&&seen<maxResults&&visited.size<9&&!enough()&&canWork()&&!visited.has(more)){
  visited.add(more);
  const data=await request(more,origin);
  if(!data)break;
  seen+=pages(data).length;add(data,origin);
  more=nextUrl(more,data);
 }
}
function categoryUrl(title,kind='file'){
 return broad.metadataUrl({generator:'categorymembers',gcmtitle:title,gcmtype:kind,gcmlimit:25});
}
async function expandCategories(roots,{request,add,enough,rootFilesAlready=true}){
 const queue=[...new Set(roots)].map(title=>({title,depth:0})),seen=new Set();
 while(queue.length&&seen.size<MAX_CATEGORIES&&!enough()&&canWork()){
  const {title,depth}=queue.shift();if(seen.has(title))continue;seen.add(title);
  // Root files were already queried in the ordinary Wikidata pass.
  if(depth||!rootFilesAlready){
   const url=categoryUrl(title),raw=await request(url,'commons_subcategory_files');
   if(raw){add(raw,'commons_subcategory_files');await paginate(url,raw,{request,add,origin:'commons_subcategory_files',enough});}
  }
  if(depth>=2||enough())continue;
  const url=categoryUrl(title,'subcat'),raw=await request(url,'commons_subcategories');
  if(!raw)continue;
  for(const page of pages(raw)){
   const child=page.ns===14&&broad.safeCommonsTitle(page.title,'Category');
   if(child&&!seen.has(child)&&queue.length<MAX_CATEGORIES*2)queue.push({title:child,depth:depth+1});
  }
 }
}
function georadii(place){
 const type=String(place.experience?.sub||place.primary_category||'').toLowerCase();
 return /park|garden|nature|trail|waterfall|mountain|beach|landscape/u.test(type)?[350,1000,2000]:[350,750];
}
module.exports={MAX_RESULTS,MAX_CATEGORIES,nextUrl,taggedCommons,siteLinks,wikiUrl,getWiki,articleFiles,paginate,expandCategories,georadii,canWork};

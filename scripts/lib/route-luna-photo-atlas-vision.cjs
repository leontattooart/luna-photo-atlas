'use strict';
// L31 phase 2: the FREE local visual pass of the photo atlas.
//
// Runs once while an atlas is built (never inside a paid campaign), with the
// pinned local SigLIP2 model of B12. For every selected atlas photo it stores:
//  - scenic / junk scores (street, food, portrait, room, sign, map, car ...):
//    clear junk is dropped before any paid review
//  - near-duplicates (same scene from the same place): only the first stays
//  - consensus: how many named photos of OTHER contributors show the same
//    scene (independent agreement that this really is the place)
//  - for unnamed location-pool files: visual_match when they resemble named
//    photos of at least two different contributors of that place
// The similarity threshold is calibrated per area from the atlas itself:
// pairs of named photos of the SAME place (different contributors) versus
// pairs from DIFFERENT places of the same kind; threshold = 95th percentile
// of the different-place pairs (5 % false matches), never below MIN_THRESHOLD.
// Nothing here is a visual verification: the paid review still decides.
const {spawn}=require('node:child_process'),path=require('node:path');
const SCENIC=['a travel photo of a famous landmark','a photo of a beach and the sea','a photo of a buddhist temple or shrine',
 'a photo of a church or historic building','a photo of a landscape or scenic viewpoint','a photo of a garden or park with statues',
 'a photo of a waterfall or nature','a photo of a museum exhibit','a photo of a lake shore or harbour'];
const JUNK=['a photo of a street with cars and traffic','a photo of a plate of food','a portrait photo of a person','a selfie',
 'a photo of a hotel room','a photo of a sign or a text document','a map or a diagram','a blurry dark photo','a close-up photo of a car',
 'a photo of a shop interior','an aerial satellite image'];
const PROMPTS=[...SCENIC,...JUNK];
const MIN_THRESHOLD=0.62,DUPLICATE=0.965,MAX_IMAGES=9000;
function decode(b64){const b=Buffer.from(b64,'base64');return Int8Array.from(b,x=>x>127?x-256:x);}
function cosine(a,b){let s=0;for(let i=0;i<a.length;i++)s+=a[i]*b[i];return s/(127*127);}
function judge(scores){
 const scenic=Math.max(...scores.slice(0,SCENIC.length)),junk=Math.max(...scores.slice(SCENIC.length));
 const top=JUNK[scores.slice(SCENIC.length).indexOf(junk)];
 // Conservative: junk only when a junk subject clearly dominates every scenic one.
 return {scenic:+scenic.toFixed(4),junk_score:+junk.toFixed(4),junk:junk>=0.05&&junk>=2*scenic,junk_subject:top};
}
function percentile(values,q){if(!values.length)return null;const s=[...values].sort((a,b)=>a-b);return s[Math.min(s.length-1,Math.floor(q*(s.length-1)))];}
const author=p=>String(p?.author||p?.attribution||'unknown').toLowerCase().slice(0,40);
// Per-area threshold from the atlas's own named photos.
function calibrate(places,photos,emb,{rand=mulberry(7)}={}){
 const named=places.map(p=>({p,ids:p.links.filter(l=>['wikidata_P18','atlas_category','atlas_geo_name','atlas_commons_name'].includes(l.link)&&emb.has(l.id)&&!photos[l.id]?.atlas_visual?.junk).map(l=>l.id)})).filter(x=>x.ids.length);
 const pos=[],neg=[];
 for(const {ids} of named)for(let i=0;i<ids.length&&pos.length<4000;i++)for(let j=i+1;j<ids.length&&j<i+12;j++)
  if(author(photos[ids[i]])!==author(photos[ids[j]]))pos.push(cosine(emb.get(ids[i]),emb.get(ids[j])));
 for(let t=0;t<8000&&named.length>1;t++){
  const a=named[Math.floor(rand()*named.length)],b=named[Math.floor(rand()*named.length)];
  if(a===b||a.p.kind!==b.p.kind)continue;
  const d=Math.hypot(a.p.latitude-b.p.latitude,a.p.longitude-b.p.longitude);if(d<0.01)continue;
  neg.push(cosine(emb.get(a.ids[Math.floor(rand()*a.ids.length)]),emb.get(b.ids[Math.floor(rand()*b.ids.length)])));
 }
 const p95=percentile(neg,0.95);
 const threshold=Math.max(MIN_THRESHOLD,p95??MIN_THRESHOLD);
 return {threshold:+threshold.toFixed(4),different_place_pairs:neg.length,same_place_pairs:pos.length,
  same_place_pairs_above_threshold:pos.length?+(pos.filter(x=>x>=threshold).length/pos.length).toFixed(3):null,
  different_place_pairs_above_threshold:neg.length?+(neg.filter(x=>x>=threshold).length/neg.length).toFixed(3):null};
}
function mulberry(a){return()=>{a|=0;a=a+0x6D2B79F5|0;let t=Math.imul(a^a>>>15,1|a);t=t+Math.imul(t^t>>>7,61|t)^t;return((t^t>>>14)>>>0)/4294967296;};}
// Pure: apply embeddings + scores to the atlas places/photos.
function analyse(places,photos,results){
 const emb=new Map();
 for(const r of results){
  if(!photos[r.id]||!Array.isArray(r.scores)||r.scores.length!==PROMPTS.length||typeof r.embedding!=='string')continue;
  const v=decode(r.embedding);if(v.length<64)continue;
  emb.set(r.id,v);photos[r.id].atlas_visual={...judge(r.scores),embedding:r.embedding};
 }
 const cal=calibrate(places,photos,emb);
 const T=cal.threshold;
 for(const p of places)placePass(p,photos,emb,T);
 return {...cal,embedded:emb.size,junk:[...emb.keys()].filter(id=>photos[id].atlas_visual.junk).length,
  near_duplicates:[...emb.keys()].filter(id=>photos[id].atlas_visual.near_duplicate_of).length};
}
// One place: consensus, visual matches and near-duplicates (pure).
function placePass(p,photos,emb,T){
  const named=p.links.filter(l=>['wikidata_P18','atlas_category','atlas_geo_name','atlas_commons_name'].includes(l.link)&&emb.has(l.id)&&!photos[l.id].atlas_visual.junk);
  // consensus of named photos: other contributors showing the same scene
  for(const l of named){
   const others=new Set(named.filter(m=>m.id!==l.id&&author(photos[m.id])!==author(photos[l.id])&&cosine(emb.get(l.id),emb.get(m.id))>=T).map(m=>author(photos[m.id])));
   l.consensus=others.size;
  }
  // Mutual basis (Flickr only): a place without named Commons photos of two
  // contributors compares its Flickr photos with each other, but only those
  // whose title/tags also name the AREA take part.
  const namedAuthors=new Set(named.map(m=>author(photos[m.id])));
  const mutual=namedAuthors.size<2?p.links.filter(l=>l.link==='atlas_flickr_name'&&l.names_area&&emb.has(l.id)&&!photos[l.id].atlas_visual.junk):[];
  for(const l of p.links.filter(l=>['atlas_geo_anchor','atlas_geo_pool','atlas_flickr_name'].includes(l.link))){
   if(!emb.has(l.id)||photos[l.id].atlas_visual.junk){l.visual_match=false;continue;}
   const useMutual=l.link==='atlas_flickr_name'&&namedAuthors.size<2;
   if(useMutual&&!l.names_area){l.visual_match=false;continue;}
   const refs=useMutual?mutual.filter(m=>m.id!==l.id):named;
   const sims=refs.filter(m=>author(photos[m.id])!==author(photos[l.id])).map(m=>({a:author(photos[m.id]),s:cosine(emb.get(l.id),emb.get(m.id))})).filter(x=>x.s>=T);
   const authors=new Set(sims.map(x=>x.a));
   l.reference_similarity=sims.length?+Math.max(...sims.map(x=>x.s)).toFixed(4):0;
   l.visual_match=authors.size>=2;
   if(l.link==='atlas_flickr_name')l.visual_basis=useMutual?'flickr_mutual_area_named':'commons_named_photos';
  }
  // near-duplicates within the place, best-ranked copy stays
  const order=[...p.links].filter(l=>emb.has(l.id)).sort((a,b)=>rank(b,photos)-rank(a,photos));
  const kept=[];
  for(const l of order){
   const dup=kept.find(k=>cosine(emb.get(k.id),emb.get(l.id))>=DUPLICATE);
   if(dup&&photos[l.id].atlas_visual.near_duplicate_of===undefined)photos[l.id].atlas_visual.near_duplicate_of=dup.id;
   else kept.push(l);
  }
}
// L52 Flickr fill: embeddings stored in the atlas stay as they are (no new
// download, no model run); only the new results are judged. The threshold is
// calibrated over the whole atlas, and only the touched places are passed.
function reanalyse(places,photos,results,touched){
 const emb=new Map();
 for(const [id,rec] of Object.entries(photos)){
  const e=rec?.atlas_visual?.embedding;if(typeof e!=='string')continue;
  const v=decode(e);if(v.length>=64)emb.set(id,v);
 }
 let fresh=0;
 for(const r of results){
  if(!photos[r.id]||!Array.isArray(r.scores)||r.scores.length!==PROMPTS.length||typeof r.embedding!=='string')continue;
  const v=decode(r.embedding);if(v.length<64)continue;
  emb.set(r.id,v);photos[r.id].atlas_visual={...judge(r.scores),embedding:r.embedding};fresh++;
 }
 const cal=calibrate(places,photos,emb);
 for(const p of touched)placePass(p,photos,emb,cal.threshold);
 return {...cal,embedded_new:fresh,places:touched.length};
}
const LINK_RANK={wikidata_P18:3,atlas_category:2,atlas_geo_name:2,atlas_commons_name:2,atlas_geo_pool:0,atlas_geo_anchor:0,atlas_flickr_name:0.5};
function rank(l,photos){
 const v=photos[l.id]?.atlas_visual;
 return (LINK_RANK[l.link]||0)+(l.consensus||0)*0.8+(l.visual_match?1.5:0)+(v?v.scenic*4-(v.junk?10:0):0);
}
// Which photos get a thumbnail + embedding (bounded per area): for every
// place that has a location pool, up to 12 named reference photos (P18 and
// category first) and its 25 nearest pool files; then the named photos of the
// remaining places (junk / duplicate / consensus ordering). Pool-rich places first.
function selection(places,photos,{maxImages=MAX_IMAGES,refsPerPlace=12,poolPerPlace=25,flickrPerPlace=25}={}){
 const plan=places.map(p=>{
  const refs=p.links.filter(l=>['wikidata_P18','atlas_category','atlas_geo_name','atlas_commons_name'].includes(l.link)).map(l=>l.id);
  const pool=refs.length?p.links.filter(l=>['atlas_geo_anchor','atlas_geo_pool'].includes(l.link)).sort((a,b)=>(a.distance_m||0)-(b.distance_m||0)).map(l=>l.id):[];
  // Flickr name photos: always embedded (they count only with a visual match).
  const flickr=p.links.filter(l=>l.link==='atlas_flickr_name').sort((a,b)=>(b.names_area?1:0)-(a.names_area?1:0)).map(l=>l.id);
  return {refs,pool,flickr};
 }).sort((a,b)=>(b.pool.length+b.flickr.length)-(a.pool.length+a.flickr.length));
 const ids=[];
 for(const x of plan)if(x.pool.length||x.flickr.length)ids.push(...x.refs.slice(0,refsPerPlace),...x.pool.slice(0,poolPerPlace),...x.flickr.slice(0,flickrPerPlace));
 for(const x of plan)ids.push(...x.refs.slice(0,refsPerPlace));
 for(const x of plan)ids.push(...x.refs.slice(refsPerPlace));
 return [...new Set(ids)].filter(id=>photos[id]?.preview_url).slice(0,maxImages);
}
// 500 px thumbnail (a standard Wikimedia step) of the 720 px preview URL.
// Flickr: the standard 640 px size (_z) of the same static file.
function thumbUrl(previewUrl){
 const u=String(previewUrl||'');
 const f=/^(https:\/\/live\.staticflickr\.com\/\d{1,6}\/\d{4,14}_[0-9a-f]{6,20})(?:_[a-z])?\.(?:jpe?g|png)$/u.exec(u);
 if(f)return f[1]+'_z.jpg';
 return /\/\d+px-[^/]+$/u.test(u)?u.replace(/\/(\d+)px-([^/]+)$/u,'/500px-$2'):u;
}
// A few parallel downloads (thumbnails are static files, mostly cached);
// a 429/5xx pauses ALL workers together, so the pool never hammers a host.
async function fetchThumbs(ids,photos,{fetchImpl=(...a)=>fetch(...a),sleep=ms=>new Promise(r=>setTimeout(r,ms)),gapMs=60,concurrency=4,log=()=>{},contact=process.env.ROUTE_WIKIMEDIA_CONTACT||'https://github.com/leontattooart'}={}){
 const ua='ROUTE-Luna-Photo-Atlas/1.0 ('+contact+') NodeJS/'+process.versions.node.split('.')[0];
 const got=new Map(),errors=[];let next=0,pausedUntil=0,done=0;
 async function one(id){
  for(let attempt=0;attempt<4;attempt++){
   const pause=pausedUntil-Date.now();if(pause>0)await sleep(pause);
   await sleep(gapMs);
   try{
    const r=await fetchImpl(thumbUrl(photos[id].preview_url),{headers:{'User-Agent':ua},signal:AbortSignal.timeout(30000)});
    if([429,502,503,504].includes(r.status)){pausedUntil=Math.max(pausedUntil,Date.now()+Math.min(120000,10000*2**attempt));continue;}
    if(!r.ok){errors.push(id+': HTTP '+r.status);return;}
    const buf=Buffer.from(await r.arrayBuffer());
    if(buf.length>3*1024*1024){errors.push(id+': too large');return;}
    got.set(id,buf.toString('base64'));return;
   }catch(e){if(attempt===3)errors.push(id+': '+String(e.message).slice(0,80));}
  }
 }
 async function worker(){while(next<ids.length){const id=ids[next++];await one(id);if(++done%250===0)log('   thumbnails '+done+'/'+ids.length);}}
 await Promise.all(Array.from({length:Math.max(1,Math.min(concurrency,ids.length))},worker));
 return {images:ids.filter(id=>got.has(id)).map(id=>({id,data:got.get(id)})),errors};
}
// The local model as a child process (Python venv of B12).
function pythonRunner({home=process.env.ROUTE_B12_HOME||path.join(require('node:os').homedir(),'.cache','route-b12'),script=path.join(__dirname,'..','route-luna-atlas-vision.py')}={}){
 const python=path.join(home,'venv','bin','python'),model=path.join(home,'model');
 return images=>new Promise((resolve,reject)=>{
  const child=spawn(python,[script,'--model-dir',model,'embed'],{stdio:['pipe','pipe','pipe'],env:{...process.env,HF_HUB_OFFLINE:'1',TRANSFORMERS_OFFLINE:'1'}});
  let out='',err='';
  child.stdout.on('data',d=>{out+=d;});child.stderr.on('data',d=>{err+=d;});
  child.on('error',reject);
  child.on('close',code=>{if(code!==0)return reject(Error('local vision failed: '+err.slice(-400)));try{resolve(JSON.parse(out));}catch(e){reject(e);}});
  child.stdin.end(JSON.stringify({prompts:PROMPTS,images}));
 });
}
// Vision cache between builds: the model result of a photo only depends on the
// model, the prompts and the thumbnail. Key = sha256(model + prompts); entry =
// {u: thumbnail URL, s: scores, e: int8 embedding}. A changed thumbnail URL or
// prompt list never reuses an old result. File: gzip JSON lines, header first.
const CACHE_MODEL='google/siglip2-base-patch16-224';
function cacheKey(){return require('node:crypto').createHash('sha256').update(JSON.stringify([CACHE_MODEL,PROMPTS])).digest('hex').slice(0,16);}
function emptyCache(){return {key:cacheKey(),map:new Map()};}
function loadCache(file){
 const fs=require('node:fs'),zlib=require('node:zlib');
 if(!file||!fs.existsSync(file))return emptyCache();
 try{
  const lines=zlib.gunzipSync(fs.readFileSync(file)).toString('utf8').split('\n').filter(Boolean);
  const head=JSON.parse(lines[0]||'{}');
  if(head.key!==cacheKey())return emptyCache();
  const map=new Map();
  for(const l of lines.slice(1)){const x=JSON.parse(l);if(typeof x.id==='string'&&typeof x.u==='string'&&Array.isArray(x.s)&&typeof x.e==='string')map.set(x.id,{u:x.u,s:x.s,e:x.e});}
  return {key:head.key,map};
 }catch{return emptyCache();}
}
function saveCache(file,cache){
 const fs=require('node:fs'),zlib=require('node:zlib');
 const lines=[JSON.stringify({schema:1,key:cache.key,model:CACHE_MODEL,entries:cache.map.size})];
 for(const [id,v] of cache.map)lines.push(JSON.stringify({id,...v}));
 fs.writeFileSync(file,zlib.gzipSync(lines.join('\n')+'\n'));
}
// Pipeline: while the model embeds one chunk, the next chunk downloads.
// One model process per chunk of 192 (the model load costs ~4 s per start).
// Photos already in the cache (same thumbnail) skip download and model.
async function apply(places,photos,{runner,fetchThumbsImpl=fetchThumbs,maxImages=MAX_IMAGES,log=()=>{},batch=192,cache=null}={}){
 const selected=selection(places,photos,{maxImages});
 const results=[];let hits=0;
 const ids=selected.filter(id=>{
  const c=cache?.map.get(id);
  if(c&&c.u===thumbUrl(photos[id].preview_url)){results.push({id,scores:c.s,embedding:c.e});hits++;return false;}
  return true;
 });
 log('   local vision: '+selected.length+' photos, '+hits+' from the cache');
 const chunks=[];for(let i=0;i<ids.length;i+=batch)chunks.push(ids.slice(i,i+batch));
 let thumbs=0,errorCount=0;
 let pending=chunks.length?fetchThumbsImpl(chunks[0],photos,{log}):null;
 for(let c=0;c<chunks.length;c++){
  const {images,errors}=await pending;
  pending=c+1<chunks.length?fetchThumbsImpl(chunks[c+1],photos,{log}):null;
  thumbs+=images.length;errorCount+=errors.length;
  if(images.length){const r=await runner(images);
   for(const x of r.results||[]){results.push(x);if(cache&&photos[x.id])cache.map.set(x.id,{u:thumbUrl(photos[x.id].preview_url),s:x.scores,e:x.embedding});}}
  log('   embedded '+results.length+'/'+selected.length);
 }
 const summary=analyse(places,photos,results);
 return {...summary,selected:selected.length,cache_hits:hits,thumbnails:thumbs,thumbnail_errors:errorCount,
  model:'google/siglip2-base-patch16-224',prompts:PROMPTS.length};
}
module.exports={SCENIC,JUNK,PROMPTS,MIN_THRESHOLD,DUPLICATE,decode,cosine,judge,calibrate,analyse,placePass,reanalyse,rank,selection,thumbUrl,fetchThumbs,pythonRunner,cacheKey,emptyCache,loadCache,saveCache,apply};

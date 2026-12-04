'use strict';
// L29 (user decision 2026-12-02): the gallery photos of cards that are about
// to be published are mirrored into the public Supabase bucket `luna-photos`
// (project ROUTE App) through the token-gated Edge Function
// `luna-photo-upload`. Only the final gallery is mirrored, never the many
// candidates. The app then loads our copy; author, licence and the link to the
// ORIGINAL page stay on the card and in the in-app credit.
//  - sized download: Commons 1280 px thumbnail, Flickr "_b" (1024 px), Pixabay
//    large image (1280 px); JPEG only, at most 1 MB, exact hosts only
//  - content-addressed (SHA-256 file name), folder per place
//  - a Commons/Flickr photo that cannot be mirrored keeps its direct link; a
//    card with a Pixabay photo that is not mirrored yet is NOT published
//    (Pixabay forbids permanent hotlinking; the gallery is bound to the proof,
//    so the photo cannot simply be dropped) – the next run retries the mirror
// Credentials only from the environment (LUNA_PHOTO_UPLOAD_TOKEN); the token
// never enters a file, log or archive.
const crypto=require('node:crypto'),fs=require('node:fs'),path=require('node:path');
const {read,atomic}=require('../route-area-review.cjs');
const POLICY=require('./route-luna-coordinator-mode.cjs').PHOTO_MIRROR_POLICY;
const FUNCTION_URL='https://grakmijpeaeaffoumjgh.supabase.co/functions/v1/luna-photo-upload';
const PUBLIC_PREFIX='https://grakmijpeaeaffoumjgh.supabase.co/storage/v1/object/public/luna-photos/';
const FILE='luna-photo-mirror.json',MAX_BYTES=1024*1024,WIDTH=1280;
const HOSTS=new Set(['upload.wikimedia.org','live.staticflickr.com','pixabay.com','cdn.pixabay.com']);
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
function folderFor(placeRef){return 'p-'+sha(String(placeRef||'unknown')).slice(0,20);}
// The URLs to try for ONE image, best first (never the multi-megabyte
// original first). Commons: 1280 px thumbnail, then the original (which must
// still fit 1 MB) for files narrower than 1280 px.
function sizedUrls(image){
  const asset=String(image?.asset_url||'');
  let u;try{u=new URL(asset);}catch{return [];}
  if(u.protocol!=='https:'||!HOSTS.has(u.hostname)||u.username||u.password||u.port)return [];
  if(u.hostname==='upload.wikimedia.org'){
    const m=/^\/wikipedia\/commons\/([0-9a-f])\/([0-9a-f]{2})\/([^/]+\.jpe?g)$/iu.exec(u.pathname);
    if(!m)return [];
    const original='https://upload.wikimedia.org'+u.pathname;
    const thumb='https://upload.wikimedia.org/wikipedia/commons/thumb/'+m[1]+'/'+m[2]+'/'+m[3]+'/'+WIDTH+'px-'+m[3];
    return Number.isFinite(Number(image.width))&&Number(image.width)<=WIDTH?[original]:[thumb,original];
  }
  if(image.provider==='pixabay')return [String(image.mirror_source_url||asset)];
  u.search='';return [u.toString()];
}
function sizedUrl(image){return sizedUrls(image)[0]||null;}
function isJpeg(b){return b.length>=3&&b[0]===0xff&&b[1]===0xd8&&b[2]===0xff;}
async function download(url,{fetchImpl=fetch}={}){
  const u=new URL(url);
  if(u.protocol!=='https:'||!HOSTS.has(u.hostname))throw Error('mirror_host_not_allowed');
  const res=await fetchImpl(url,{method:'GET',redirect:'error',headers:{'User-Agent':'ROUTE-Luna-PhotoMirror/1.0 (https://github.com/leontattooart)',Accept:'image/jpeg'},signal:AbortSignal.timeout(25000)});
  if(!res.ok)throw Error('mirror_download_http_'+res.status);
  const bytes=Buffer.from(await res.arrayBuffer());
  if(!bytes.length||bytes.length>MAX_BYTES)throw Error('mirror_size_'+bytes.length);
  if(!isJpeg(bytes))throw Error('mirror_not_jpeg');
  return bytes;
}
async function upload(bytes,folder,{fetchImpl=fetch,env=process.env}={}){
  const token=env.LUNA_PHOTO_UPLOAD_TOKEN;
  if(!token)throw Error('mirror_token_missing');
  const name=sha(bytes)+'.jpg';
  const url=FUNCTION_URL+'?folder='+encodeURIComponent(folder)+'&name='+name;
  const res=await fetchImpl(url,{method:'POST',headers:{'x-luna-upload-token':token,'Content-Type':'image/jpeg'},body:bytes,signal:AbortSignal.timeout(30000)});
  const body=await res.json().catch(()=>({}));
  if(!res.ok)throw Error('mirror_upload_http_'+res.status);
  const expected=PUBLIC_PREFIX+folder+'/'+name;
  if(body.public_url!==expected)throw Error('mirror_upload_unexpected_url');
  return {public_url:expected,path:folder+'/'+name,sha256:name.slice(0,64),bytes:bytes.length};
}
async function remove(publicUrl,{fetchImpl=fetch,env=process.env}={}){
  if(!String(publicUrl).startsWith(PUBLIC_PREFIX))return {skipped:'not_a_mirror'};
  const token=env.LUNA_PHOTO_UPLOAD_TOKEN;
  if(!token)throw Error('mirror_token_missing');
  const p=String(publicUrl).slice(PUBLIC_PREFIX.length);
  const res=await fetchImpl(FUNCTION_URL+'?path='+encodeURIComponent(p),{method:'DELETE',headers:{'x-luna-upload-token':token},signal:AbortSignal.timeout(20000)});
  if(!res.ok)throw Error('mirror_delete_http_'+res.status);
  return {deleted:p};
}
function mirrorFile(root){return path.join(root,FILE);}
function readMirror(root){return fs.existsSync(mirrorFile(root))?read(mirrorFile(root)):{schema:1,policy:POLICY,entries:{},failures:[]};}
// Mirror the gallery of every ready card in ONE package. Idempotent: photos
// already mirrored are skipped. Network only here (GitHub Actions).
async function mirrorPackage(root,{fetchImpl=fetch,env=process.env,now=new Date(),refreshPixabay=null}={}){
  const manifest=read(path.join(root,require('./route-luna-budget-policy.cjs').MANIFEST));
  if(!require('./route-luna-coordinator-mode.cjs').photoMirror(manifest))return {skipped:'campaign_without_photo_mirror_policy'};
  const cards=fs.existsSync(path.join(root,'route-ready-cards.json'))?read(path.join(root,'route-ready-cards.json')).cards||[]:[];
  const state=readMirror(root);const done=[],failed=[];
  for(const card of cards)for(const image of card.images||[]){
    const key=image.file_page;if(!key||state.entries[key])continue;
    try{
      const urls=sizedUrls(image);if(!urls.length)throw Error('mirror_no_sized_source');
      let bytes=null,url=null,last=null;
      for(const candidate of urls){try{bytes=await download(candidate,{fetchImpl});url=candidate;break;}catch(e){last=e;}}
      // Pixabay download URLs are temporary: ask the API once for a fresh one.
      if(!bytes&&image.provider==='pixabay'&&refreshPixabay){url=await refreshPixabay(image);bytes=await download(url,{fetchImpl});}
      if(!bytes)throw last||Error('mirror_download_failed');
      const out=await upload(bytes,folderFor(card.place_ref),{fetchImpl,env});
      state.entries[key]={...out,place_ref:card.place_ref,provider:image.provider||'wikimedia_commons',downloaded_from:url.split('?')[0],mirrored_at:now.toISOString()};
      done.push(key);
    }catch(e){
      const f={file_page:key,place_ref:card.place_ref,provider:image.provider||'wikimedia_commons',error:String(e?.message||e).slice(0,120),at:now.toISOString()};
      state.failures.push(f);failed.push(f);
    }
  }
  atomic(mirrorFile(root),state);
  return {mirrored:done.length,failed};
}
// Apply the mirror to a card copy (pure, used by the automatic publication).
// The gallery order and file pages stay identical (bound to the proof); only
// the image URLs point to our copies. Returns the Pixabay photos still
// without a copy (the publication gate refuses such a card).
function applyToCard(card,mirror){
  const entries=mirror?.entries||{},unmirroredPixabay=[];
  const images=(card.images||[]).map(image=>{
    const m=entries[image.file_page];
    if(m&&String(m.public_url).startsWith(PUBLIC_PREFIX))
      return {...image,asset_url:m.public_url,preview_url:m.public_url,mirror:{path:m.path,sha256:m.sha256,mirrored_at:m.mirrored_at,original_asset_url:image.asset_url}};
    if(image.provider==='pixabay')unmirroredPixabay.push(image.file_page);
    return image;
  });
  return {card:{...card,images},unmirroredPixabay};
}
module.exports={POLICY,FUNCTION_URL,PUBLIC_PREFIX,FILE,MAX_BYTES,folderFor,sizedUrl,sizedUrls,download,upload,remove,readMirror,mirrorPackage,applyToCard,isJpeg};

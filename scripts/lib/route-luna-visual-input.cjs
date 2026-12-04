'use strict';
// Free Wikimedia preview retrieval before any billable multimodal API call.
// Never trust a model-suggested or arbitrary URL as a provider image input.
// Do not persist image bytes, do not grant rights or visual identity approval.
const crypto=require('node:crypto');
const hashes=require('./route-luna-photo-fingerprint.cjs');
const MAX_IMAGE_BYTES=3*1024*1024;
const MAX_IMAGES=5;
function urlsFor(photo){
  const value=String(photo?.preview_url||'');
  let u;
  try{u=new URL(value);}catch{return [];}
  // L28.1: Flickr files from the Openverse lane (exact canonical file URL).
  // L29: Pixabay temporary download URL (review only; published from our copy).
  if(photo?.provider==='pixabay'){
    const pixabay=require('./route-luna-pixabay.cjs');
    return pixabay.MEDIA.test(value)&&!u.search&&!u.username&&!u.password&&!u.port?[value]:[];
  }
  if(photo?.provider==='openverse_flickr'){
    const flickr=require('./route-luna-openverse-flickr.cjs');
    return flickr.assetId(value)&&!u.search&&!u.username&&!u.password&&!u.port?[value]:[];
  }
  if(u.protocol!=='https:'||u.username||u.password||u.port||
     !['upload.wikimedia.org','thumb.wikimedia.org'].includes(u.hostname)||
     !u.pathname.startsWith('/wikipedia/commons/'))return [];
  // The Commons media API sometimes returns thumb.wikimedia.org, while
  // the canonical file host is upload.wikimedia.org. Try both without
  // following any redirect to a third-party host.
  u.search='';
  const original=u.toString();
  if(u.hostname==='thumb.wikimedia.org'){
    u.hostname='upload.wikimedia.org';
    return [...new Set([u.toString(),original])];
  }
  return [original];
}
function mimeFor(bytes){
  if(bytes.length>=3&&bytes[0]===0xff&&bytes[1]===0xd8&&bytes[2]===0xff)
    return 'image/jpeg';
  if(bytes.length>=8&&bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')))
    return 'image/png';
  if(bytes.length>=12&&bytes.toString('ascii',0,4)==='RIFF'&&
     bytes.toString('ascii',8,12)==='WEBP')return 'image/webp';
  return null;
}
async function downloadOne(photo,{fetchImpl=fetch,timeoutMs=12000}={}){
  const urls=urlsFor(photo);
  if(!urls.length)return {status:'untrusted_photo_host',photo_id:photo?.id||null};
  for(const url of urls){
    try{
      const response=await fetchImpl(url,{
        method:'GET',redirect:'error',signal:AbortSignal.timeout(Math.max(1000,Math.min(12000,timeoutMs))),
        headers:{Accept:'image/jpeg,image/png,image/webp',
          'User-Agent':'ROUTE-Luna-Evidence-Research/1.0 (visual metadata validation)'}});
      if(!response.ok)continue;
      const size=Number(response.headers?.get?.('content-length')||0);
      if(size>MAX_IMAGE_BYTES)continue;
      let bytes;
      if(response.body?.getReader){
        const reader=response.body.getReader(),chunks=[];let total=0;
        try{for(;;){const {done,value}=await reader.read();if(done)break;total+=value.byteLength;
          if(total>MAX_IMAGE_BYTES){await reader.cancel();break;}chunks.push(Buffer.from(value));}
        }finally{reader.releaseLock();}
        if(total>MAX_IMAGE_BYTES)continue;
        bytes=Buffer.concat(chunks,total);
      }else bytes=Buffer.from(await response.arrayBuffer());
      if(bytes.length<128||bytes.length>MAX_IMAGE_BYTES)continue;
      const mime=mimeFor(bytes);
      if(!mime)continue;
      return {status:'verified_image_bytes',photo_id:photo.id,
        mime,sha256:crypto.createHash('sha256').update(bytes).digest('hex'),
        input_image_url:'data:'+mime+';base64,'+bytes.toString('base64')};
    }catch{/* Try the next fixed Wikimedia host; no paid fallback. */}
  }
  return {status:'unreadable_photo_preview',photo_id:photo?.id||null};
}
// B4: a bounded RAM-only LRU for verified preview bytes. The local visual
// ranker can inspect more candidates than Luna uses immediately. Later
// batches reuse those exact bytes instead of downloading them again.
// No disk writes, cross-place sharing or persistent failure ban.
const MAX_PREVIEW_CACHE_BYTES=48*1024*1024,MAX_PREVIEW_CACHE_ENTRIES=48;
const previews=new Map(),inFlight=new Map();
let previewBytes=0;
function previewScopeKey(scope){
  return typeof scope?.root==='string'&&scope.root&&typeof scope.place?.candidate_ref==='string'&&scope.place.candidate_ref?
    JSON.stringify([scope.root,scope.place.candidate_ref]):null;
}
function removePreview(key){
  const old=previews.get(key);if(!old)return;
  previewBytes-=old.size;previews.delete(key);
}
function clearPreviewCache(root,place){
  const scope=previewScopeKey({root,place});if(!scope)return;
  for(const [key,item] of previews)if(item.scope===scope)removePreview(key);
  for(const [key,item] of inFlight)if(item.scope===scope)inFlight.delete(key);
}
async function fetchOne(photo,{fetchImpl=fetch,timeoutMs=12000,previewScope=null}={}){
  const scope=previewScopeKey(previewScope),url=urlsFor(photo)[0];
  if(!scope||!url)return downloadOne(photo,{fetchImpl,timeoutMs});
  const key=JSON.stringify([scope,url,photo.file_sha1||null]);
  const old=previews.get(key);
  if(old?.fetchImpl===fetchImpl){
    previews.delete(key);previews.set(key,old);
    return {...old.result,photo_id:photo.id};
  }
  const active=inFlight.get(key);
  if(active?.fetchImpl===fetchImpl)return {...await active.promise,photo_id:photo.id};
  const item={scope,fetchImpl,promise:downloadOne(photo,{fetchImpl,timeoutMs})};
  inFlight.set(key,item);
  try{
    const result=await item.promise;
    if(inFlight.get(key)===item&&result.status==='verified_image_bytes'){
      const size=Buffer.byteLength(result.input_image_url,'utf8');
      if(size<=MAX_PREVIEW_CACHE_BYTES){
        removePreview(key);
        while(previews.size&&(previews.size>=MAX_PREVIEW_CACHE_ENTRIES||previewBytes+size>MAX_PREVIEW_CACHE_BYTES))
          removePreview(previews.keys().next().value);
        previews.set(key,{scope,fetchImpl,result,size});previewBytes+=size;
      }
    }
    return result;
  }finally{if(inFlight.get(key)===item)inFlight.delete(key);}
}
async function prepare(items,{fetchImpl=fetch,maxImages=MAX_IMAGES,fingerprint=hashes.fingerprint,priorFingerprints=[],deduplicate=false,localRank=null,previewScope=null}={}){
  if(!Array.isArray(items)||!Number.isInteger(maxImages)||maxImages<1||
     maxImages>MAX_IMAGES)throw Error('Invalid free visual preflight');
  const load=(photo,options)=>fetchOne(photo,{...options,previewScope:previewScope||localRank});
  if(localRank)return require('./route-luna-local-visual-rank.cjs').rank(items,{...localRank,fetchOne:load,fetchImpl,maxImages,fingerprint,priorFingerprints});
  const ready=[],errors=[],seen=new Set(),deferred=[];
  const exact=new Set();
  for(const photo of items){
    if(ready.length>=maxImages)break;
    if(!photo?.id||seen.has(photo.id))continue;
    seen.add(photo.id);
    const result=await load(photo,{fetchImpl});
    if(result.status!=='verified_image_bytes'){
      errors.push({photo_id:photo.id,status:result.status});continue;
    }
    const prepared={...photo,visual_input_data_url:result.input_image_url,
      visual_input_sha256:result.sha256,visual_input_mime:result.mime};
    if(!deduplicate){ready.push(prepared);continue;}
    if(exact.has(result.sha256)){errors.push({photo_id:photo.id,status:'identical_preview_in_batch'});continue;}
    exact.add(result.sha256);
    try{const value=fingerprint(Buffer.from(result.input_image_url.split(',')[1],'base64'),result.mime);
      if(value)prepared.local_visual_dhash=value;}catch{/* optional */}
    if([...ready,...priorFingerprints].some(x=>hashes.similar(prepared,x))){
      deferred.push(prepared);continue;
    }
    ready.push(prepared);
  }
  // Keep similar images as reserve candidates, not falsely rejected.
  // If the pool has no fresh alternative at all, allow one to be reviewed.
  if(!ready.length&&deferred.length)ready.push(deferred.shift());
  return {photos:ready,errors,near_duplicate_deferred_ids:deferred.map(x=>x.id),paid_calls:0,
    external_image_rights_approved:false,visual_identity_approved:false};
}
module.exports={MAX_IMAGE_BYTES,MAX_IMAGES,urlsFor,mimeFor,fetchOne,prepare,clearPreviewCache};

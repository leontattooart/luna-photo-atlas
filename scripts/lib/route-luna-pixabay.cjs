'use strict';
// L29 (user decision 2026-12-02): Pixabay as an extra free photo source for
// NEW campaigns (photo_mirror_policy). Key only from the environment
// (PIXABAY_API_KEY, GitHub secret); it never enters a cache key, file, log or
// archive. Pixabay forbids permanent hotlinking: a Pixabay photo is published
// only from our mirrored copy (luna-photos); its temporary download URL is
// used for the visual review and the mirror download only.
// Licence: Pixabay Content License (commercial use allowed, attribution not
// required – we still name the photographer and link the Pixabay page).
// Safeguards: photo type only, safesearch, at least 1000x650 at the delivered
// size, photographer named, canonical pixabay.com page, every photo needs the
// visual identity review; results without the place name are kept only when
// their tags name the area (max 6), like Openverse anchors.
const API='https://pixabay.com/api/';
const LICENSE='Pixabay-Content-License',LICENSE_URL='https://pixabay.com/service/license-summary/';
const PROVIDER='pixabay',RIGHTS_BASIS='pixabay_api_record',MAX_ANCHORS=6,LARGE=1280;
const PAGE=/^https:\/\/pixabay\.com\/(?:[a-z]{2}\/)?photos\/[a-z0-9-]{1,160}-(\d{3,12})\/?$/u;
const MEDIA=/^https:\/\/(?:cdn\.)?pixabay\.com\/(?:get|photo)\/[A-Za-z0-9_./-]{8,300}\.jpe?g$/u;
function pageId(url){const m=PAGE.exec(String(url||''));return m?m[1]:null;}
// The search URL WITHOUT the key (cache/memory identity); the key is added at
// request time only.
function searchUrl(q,{page=1}={}){
  const u=new URL(API);
  for(const [k,v] of Object.entries({q:String(q).slice(0,100),image_type:'photo',safesearch:'true',per_page:'20',page:String(page),lang:'en'}))u.searchParams.set(k,v);
  return u.toString();
}
async function getPixabay(url,{fetchImpl=fetch,env=process.env}={}){
  const key=env.PIXABAY_API_KEY;
  if(!key)throw Error('pixabay_key_missing');
  const u=new URL(url);
  if(u.origin+u.pathname!==API||u.searchParams.has('key'))throw Error('Only the Pixabay image search endpoint');
  u.searchParams.set('key',key);
  const res=await fetchImpl(u.toString(),{method:'GET',headers:{Accept:'application/json'},signal:AbortSignal.timeout(20000)});
  if(!res.ok){const e=Error('pixabay_http_'+res.status);e.status=res.status;throw e;}
  const raw=await res.text();
  if(Buffer.byteLength(raw,'utf8')>800000)throw Error('pixabay_response_too_large');
  const data=JSON.parse(raw);
  // Never persist anything key-like: keep only the fields we use.
  return {total:Number(data.total)||0,totalHits:Number(data.totalHits)||0,hits:(Array.isArray(data.hits)?data.hits:[]).slice(0,20).map(h=>({
    id:h.id,pageURL:h.pageURL,tags:h.tags,largeImageURL:h.largeImageURL,imageWidth:h.imageWidth,imageHeight:h.imageHeight,user:h.user,user_id:h.user_id,type:h.type}))};
}
function words(s){return String(s||'').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);}
// Candidates for ONE place from ONE response.
function candidates(data,place,{retrievedAt=new Date().toISOString(),query=''}={}){
  const media=require('./route-free-media-v3.cjs'),screen=require('./route-luna-free-image-screen.cjs');
  const area=media.areaTokens(place),out=[];let anchors=0;
  for(const h of data?.hits||[]){
    const id=pageId(h?.pageURL);
    if(!id||String(h.id)!==id||h.type&&h.type!=='photo')continue;
    if(!MEDIA.test(String(h.largeImageURL||'')))continue;
    const w=Number(h.imageWidth),hh=Number(h.imageHeight);
    if(!(w>0&&hh>0))continue;
    const scale=Math.min(1,LARGE/Math.max(w,hh)),dw=Math.round(w*scale),dh=Math.round(hh*scale);
    if(dw<1000||dh<650)continue;
    const user=typeof h.user==='string'&&h.user.trim()?h.user.trim().slice(0,120):null;
    if(!user)continue;
    const tags=String(h.tags||'');
    const named=media.nameMatch(place,tags);
    let identity='name_match_requires_visual_review',anchor=null;
    if(!named){
      if(anchors>=MAX_ANCHORS||!area.some(t=>words(tags).includes(t)))continue;
      anchors++;identity=screen.ANCHOR;anchor='pixabay_query:'+String(query).slice(0,120);
    }
    const page='https://pixabay.com/photos/'+String(h.pageURL).split('/photos/')[1].replace(/\/?$/u,'/');
    out.push({id:'pixabay:'+id,provider:PROVIDER,rights_basis:RIGHTS_BASIS,
      discovery_origin:named?'pixabay_tag_name_match':'pixabay_query_anchor',
      source_url:page,asset_url:h.largeImageURL,preview_url:h.largeImageURL,mirror_source_url:h.largeImageURL,
      file_title:tags.slice(0,200)||('Pixabay photo '+id),description_hint:tags.slice(0,200),
      width:dw,height:dh,license:LICENSE,license_url:LICENSE_URL,author:user,
      attribution:'Foto: '+user+' / Pixabay',license_metadata_status:'plausible_license_metadata_needs_human_check',has_rights_warning:false,
      license_record:{source:'pixabay_api',pixabay_id:id,retrieved_at:retrievedAt,license:LICENSE,license_url:LICENSE_URL,user,user_id:Number(h.user_id)||null,page_url:page},
      identity_status:identity,...(anchor?{identity_anchors:[anchor]}:{}),
      identity_risk_flags:['stock_photo_tags_may_be_generic_visual_identity_required'],
      relevance_score:named?3:0,place_identity_checked:false,file_level_rights_verified:false,publication_allowed:false});
  }
  return out;
}
function eligible(photo){
  return Boolean(photo)&&photo.provider===PROVIDER&&photo.rights_basis===RIGHTS_BASIS&&pageId(photo.source_url)!==null&&
    photo.license===LICENSE&&photo.license_url===LICENSE_URL&&photo.license_record?.source==='pixabay_api'&&
    String(photo.license_record?.pixabay_id)===pageId(photo.source_url)&&typeof photo.author==='string'&&photo.author.length>0&&
    (MEDIA.test(String(photo.preview_url||''))||String(photo.preview_url||'').startsWith(require('./route-luna-photo-mirror.cjs').PUBLIC_PREFIX));
}
// Fresh temporary download URL for the mirror step (by Pixabay id).
async function refreshUrl(image,{fetchImpl=fetch,env=process.env}={}){
  const id=pageId(image?.file_page||image?.source_url);if(!id)throw Error('pixabay_no_id');
  const u=new URL(API);u.searchParams.set('id',id);
  const data=await getPixabay(u.toString(),{fetchImpl,env});
  const hit=(data.hits||[]).find(h=>String(h.id)===id);
  if(!hit||!MEDIA.test(String(hit.largeImageURL||'')))throw Error('pixabay_refresh_failed');
  return hit.largeImageURL;
}
module.exports={API,LICENSE,LICENSE_URL,PROVIDER,RIGHTS_BASIS,MAX_ANCHORS,PAGE,MEDIA,pageId,searchUrl,getPixabay,candidates,eligible,refreshUrl};

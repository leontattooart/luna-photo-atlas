'use strict';
// Request-local extraction; only compact, unverified URL/credit hints survive.
// No browser execution, third-party image downloads or rights inference.
const {cleanUrl}=require('./route-source-research.cjs');
const original=require('./route-luna-original-image-leads.cjs');
const {isGoogleMapsContentUrl}=require('./route-luna-preferred-source-sites.cjs');
const {PAGE_BYTES}=require('./route-source-transport-limits.cjs');
const MEDIA=/gallery|galerie|bilder|fotos?|photos?|images?|media|medien|press|presse|fotograf|photograph|bildarchiv|image.?library|picture|sitemap|site.?map|แกลเลอรี|รูปภาพ|ภาพถ่าย|สื่อ|写真|画像|ギャラリー/iu;
const BAD=/\/(?:login|logout|sign.?up|register|checkout|cart|privacy|cookie|wp-admin|wp-login|account|search|feed|share|subscribe)(?:\/|$)/iu;
const SOCIAL=/(?:^|\.)(?:facebook\.com|instagram\.com|tiktok\.com|youtube\.com|youtu\.be|twitter\.com|x\.com|pinterest\.com)$/iu;
function safe(raw,base){
 if(typeof raw!=='string'||!raw.trim()||raw.length>1800)return null;
 try{
  const u=new URL(original.unescapeAttr(raw),base),url=cleanUrl(u.href);
  if(!url||BAD.test(u.pathname)||SOCIAL.test(u.hostname)||isGoogleMapsContentUrl(url))return null;
  // Never follow signed, authenticated, or session URLs. Keep ordinary
  // query parameters (including image transformations) unchanged.
  if([...u.searchParams.keys()].some(k=>/^(?:token|access_token|auth|authorization|key|api_key|signature|sig|session|password|x-amz-.+|x-goog-.+)$/iu.test(k)))return null;
  return url;
 }catch{return null;}
}
function commonsRef(url){
 try{
  const u=new URL(url);
  let raw;
  if(u.hostname==='commons.wikimedia.org'&&u.pathname.startsWith('/wiki/'))raw=u.pathname.slice(6);
  else if(u.hostname==='upload.wikimedia.org'){
    const m=/^\/wikipedia\/commons\/(?:thumb\/)?[a-f]\/[a-f0-9]{2}\/([^/]+)(?:\/[^/]+)?$/iu.exec(u.pathname);
    if(!m)return null;
    raw='File:'+m[1];
  }else return null;
  const title=decodeURIComponent(raw).replace(/_/gu,' ');
  if(title.length>210||/[\n\r|#]/u.test(title))return null;
  const kind=title.startsWith('File:')?'commons_file':title.startsWith('Category:')?'commons_category':null;
  return kind?{kind,title}:null;
 }catch{return null;}
}
function label(raw,max=200){return original.unescapeAttr(String(raw||'').replace(/<[^>]*>/gu,' ')).replace(/\s+/gu,' ').trim().slice(0,max);}
// A narrow link label, not a generic "more information" or name match.
function officialWebsiteLabel(value){
 return /^(?:zur\s+)?(?:offizielle(?:n)?\s+(?:website|webseite|homepage|internetseite)|official\s+(?:website|site|homepage))(?:\s+(?:des|der|of)\s+.{3,100})?$/iu.test(String(value||'').trim());
}
// L24.6: an external link whose text names THIS venue ("AUTO & TRAKTOR
// MUSEUM", title "Link zu AUTO & TRAKTOR MUSEUM"). Only recorded as an
// unverified hint when the caller supplies the venue names; whether it
// attests an operator is decided later by source provenance.
const LINK_LEAD=/^(?:(?:link|verweis)\s+(?:zu[mr]?|to|auf)|zu[mr]?|(?:offizielle[nr]?\s+)?(?:website|webseite|homepage|internetseiten?|site)(?:\s+(?:des|der|von|of))?|mehr\s+(?:infos?|informationen)\s+(?:zu[mr]?|bei|über))\s+/iu;
const NAME_STOP=new Set(['der','die','das','den','dem','des','und','am','im','an','in','zu','zum','zur','von','bei','the','of','and','at','on','de','la','le','du']);
const GENERIC_NAME=new Set(['museum','museen','park','see','bad','strandbad','kirche','kapelle','schloss','burg','garten','zoo','bodensee','hotel','restaurant','cafe','café',
 'galerie','ausstellung','center','zentrum','haus','hof','halle','platz','turm','brücke','aussichtspunkt','naturschutzgebiet','gemeinde','stadt','tourismus','info','official']);
function nameTokens(value){
 return String(value||'').normalize('NFKC').toLowerCase().replace(/&/gu,' ').split(/[^\p{L}\p{N}]+/u).filter(w=>w&&!NAME_STOP.has(w));
}
function venueNamedLabel(value,names=[]){
 let text=String(value||'').replace(/\s+/gu,' ').trim();
 for(let i=0;i<3&&LINK_LEAD.test(text);i++)text=text.replace(LINK_LEAD,'');
 const a=nameTokens(text);
 if(a.length<2||a.length>8)return false;
 // Every link word belongs to the venue name, and the link carries the
 // name's DISTINCTIVE words (not only "Museum", "Park", "Bodensee").
 return names.map(nameTokens).filter(n=>n.length>=2).some(n=>{
  const set=new Set(n),distinct=[...set].filter(w=>w.length>=4&&!GENERIC_NAME.has(w)&&!/^\d+$/u.test(w));
  const hits=a.filter(w=>distinct.includes(w)).length;
  return distinct.length>0&&a.every(w=>set.has(w))&&hits>=Math.min(2,distinct.length)&&hits/distinct.length>=0.6;});
}
function extract(raw,{pageUrl,pageSha256,placeNames=null}={}){
 if(typeof raw!=='string'||Buffer.byteLength(raw,'utf8')>PAGE_BYTES||!cleanUrl(pageUrl)||! /^[a-f0-9]{64}$/iu.test(pageSha256||''))return null;
 // Strip executable/hidden blocks for link scanning, but keep JSON-LD
 // extraction in the existing metadata collector. No raw HTML persisted.
 const html=raw.replace(/<!--[\s\S]*?-->/gu,' ').replace(/<(?:script|style|template)\b[^>]*>[\s\S]*?<\/(?:script|style|template)\s*>/giu,' ');
 const base=new URL(pageUrl),links=new Map(),assets=new Map(),officialLinks=new Map(),namedLinks=new Map();
 const names=Array.isArray(placeNames)?placeNames.filter(x=>typeof x==='string'&&x.trim()):[];
 const addLink=(raw,anchor,kindHint)=>{
  const url=safe(raw,pageUrl);if(!url||url===pageUrl)return;
  const u=new URL(url),ref=commonsRef(url);
  const same=u.origin===base.origin;
  const kind=ref?.kind||kindHint||(/\.(?:jpe?g|png|webp|avif|gif)$/iu.test(u.pathname)?'image_asset':
    /\.xml$/iu.test(u.pathname)&&/sitemap/iu.test(u.pathname)?'sitemap':MEDIA.test(anchor+' '+u.pathname)?'media_page':'other');
  if(kind==='other'||kind==='sitemap'&&!same)return;
  if(kind==='media_page'&&/\.(?:pdf|zip|xml|js|css|mp4|svg)$/iu.test(u.pathname))return;
  const hint={url,kind,anchor:label(anchor),same_origin:same};
  if(ref)hint.title=ref.title;
  if(!links.has(url)&&links.size<60)links.set(url,hint);
 };
 for(const m of html.matchAll(/<a\b([^>]{0,1800})>([\s\S]{0,1600}?)<\/a\s*>/giu)){
  const a=original.attrs(m[1]),anchor=label(m[2]||a.title);
  if(a.href){
    addLink(a.href,anchor);
    const url=safe(a.href,pageUrl);
    if(url&&new URL(url).origin!==base.origin&&officialWebsiteLabel(anchor)&&
       officialLinks.size<12&&!officialLinks.has(url))
      officialLinks.set(url,{url,anchor,unverified:true});
    const title=label(a.title||'');
    if(names.length&&url&&new URL(url).origin!==base.origin&&namedLinks.size<6&&!namedLinks.has(url)&&
       (venueNamedLabel(anchor,names)||venueNamedLabel(title,names)))
      namedLinks.set(url,{url,anchor,...(title?{title}:{}),unverified:true});
  }
 }
 for(const m of html.matchAll(/<link\b[^>]{0,1800}>/giu)){
  const a=original.attrs(m[0]);if(a.href&&/\bsitemap\b/iu.test(a.rel||''))addLink(a.href,'Declared sitemap','sitemap');
 }
 const addAsset=(value,caption,field,width,height)=>{
  const url=safe(value,pageUrl);if(!url||!original.imageUrl(url,pageUrl)||assets.has(url)||assets.size>=60)return;
  if(commonsRef(url)?.kind==='commons_file'){addLink(url,caption,'commons_file');return;}
  if(/\b(?:logo|favicon|sprachsymbol|language flag)\b/iu.test(caption||'')||/\/(?:lang|flags)\//iu.test(new URL(url).pathname))return;
  const n=x=>Number.isInteger(Number(x))&&Number(x)>0&&Number(x)<100000?Number(x):null;
  assets.set(url,{provider:'original_venue_page_metadata_unverified',source_type:'publisher_crawler_image',
    asset_url:url,original_page_url:pageUrl,original_page_sha256:pageSha256,
    metadata_field:field,caption_hint:label(caption),reported_width:n(width),reported_height:n(height),
    license_status:'UNVERIFIED_FILE_LEVEL_RIGHTS',venue_identity_status:'UNVERIFIED_IMAGE_CONTENT',
    commercial_use_cleared:false,actual_file_rights_confirmed:false,human_license_review_required:true,
    human_visual_identity_review_required:true,counted_toward_three_images:false,publication_allowed:false});
 };
 // Even non-gallery captioned <img> elements and lazy-loading URLs are clues.
 // Choose the largest declared srcset variant, not every resize of a photo.
 for(const m of html.matchAll(/<img\b[^>]{0,3000}>/giu)){
  const a=original.attrs(m[0]),caption=a.alt||a.title||'';
  const set=(a['data-srcset']||a.srcset||'').split(',').map(x=>x.trim().split(/\s+/u)).filter(x=>x[0])
    .sort((a,b)=>(parseFloat(b[1])||0)-(parseFloat(a[1])||0));
  const src=a['data-original']||a['data-src']||set[0]?.[0]||a.src;
  if(src&&caption.length>=4)addAsset(src,caption,'html:captioned_image',a.width,a.height);
 }
 for(const h of links.values())if(h.kind==='image_asset')addAsset(h.url,h.anchor,'html:image_link');
 // Existing structured/social/gallery extractor remains authoritative for
 // its own fields. Its license/creator hints are not independent proofs.
 const detailed=original.originalImageLeads(raw,{pageUrl,pageSha256,maxLeads:12});
 for(const lead of detailed)if(safe(lead.asset_url,pageUrl)){
  if(commonsRef(lead.asset_url)?.kind==='commons_file'){addLink(lead.asset_url,lead.caption_hint,'commons_file');continue;}
  if(/\b(?:logo|favicon|sprachsymbol|language flag)\b/iu.test(lead.caption_hint||'')||/\/(?:lang|flags)\//iu.test(new URL(lead.asset_url).pathname))continue;
  assets.set(lead.asset_url,lead);
 }
 // Collapse CMS resize variants only if the exact corresponding original is also present.
 for(const [url,lead] of assets){
  const u=new URL(url),originalPath=u.pathname.replace(/-\d{2,5}x\d{2,5}(?=\.[a-z0-9]+$)/iu,'');
  if(originalPath===u.pathname)continue;
  u.pathname=originalPath;
  if(assets.has(u.href))assets.delete(url);
 }
 const result={schema:1,page_url:pageUrl,page_sha256:pageSha256,links:[...links.values()],
   unverified_images:[...assets.values()].slice(0,60),
   ...(officialLinks.size?{explicit_official_website_links:[...officialLinks.values()]}:{}),
   ...(namedLinks.size?{venue_named_external_links:[...namedLinks.values()]}:{}),publication_allowed:false};
 while(Buffer.byteLength(JSON.stringify(result),'utf8')>96*1024){
  if(result.unverified_images.length>result.links.length)result.unverified_images.pop();
  else if(result.links.length)result.links.pop();
  else if(result.explicit_official_website_links?.length)result.explicit_official_website_links.pop();
  else if(result.venue_named_external_links?.length)result.venue_named_external_links.pop();
  else break;
 }
 return result;
}
function matchesPlace(value,p){
 const norm=x=>String(x||'').normalize('NFKC').toLowerCase().replace(/[_/-]+/gu,' ').replace(/\s+/gu,' ').trim();
 const hay=' '+norm(value)+' ';
 return [p.name,p.original_name,...(p.aliases||[])].map(norm).filter(n=>n.length>=4).some(n=>hay.includes(n));
}
module.exports={safe,commonsRef,extract,matchesPlace,MEDIA,officialWebsiteLabel,venueNamedLabel};

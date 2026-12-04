'use strict';
// Bounded, OFFLINE image leads extracted ONLY from a previously-fetched,
// identity-matched ORIGINAL venue page. A page's asserted license, schema.org
// metadata or social preview NEVER grants copyright, venue or cover approval.
const {safeHttps}=require('./route-luna-licensed-media-import.cjs');
const VALID_SHA=/^[0-9a-f]{64}$/i;
const BAD_ASSETS=/(?:^|[-_/.])(?:logo|icon|favicon|sprite|avatar|avatar-default|placeholder|tracking|pixel|badge|qr-code|qrcode|captcha)(?:[-_/.]|$)/iu;
function attrs(tag){
  const fields={};
  for(const m of String(tag||'').matchAll(/\b([a-z][\w:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/giu))
    fields[m[1].toLowerCase()]=m[2]??m[3];
  return fields;
}
function unescapeAttr(value){
  return String(value||'').replace(/&(?:amp|quot|apos|lt|gt);/giu,m=>({
    '&amp;':'&','&quot;':'"','&apos;':"'",'&lt;':'<','&gt;':'>'}[m.toLowerCase()]||m))
    .replace(/&#(x[0-9a-f]+|\d+);/giu,(_,num)=>{
      const point=num[0].toLowerCase()==='x'?
        parseInt(num.slice(1),16):parseInt(num,10);
      return point>0&&point<=0x10ffff&&!(point>=0xd800&&point<=0xdfff)?
        String.fromCodePoint(point):'';
    });
}
function text(value,max=180){
  return unescapeAttr(String(value||'').replace(/<[^>]*>/gu,' '))
    .replace(/\s+/gu,' ').trim().slice(0,max);
}
function imageUrl(raw,pageUrl){
  if(typeof raw!=='string'||raw.length>1800||!/^\S+$/u.test(raw.trim()))return null;
  try{
    const url=new URL(unescapeAttr(raw.trim()),pageUrl);
    if(!safeHttps(url.href)||url.href.length>1800||
      /%(?![0-9a-f]{2})/iu.test(url.pathname))return null;
    if(/\.(?:svg|ico|pdf|js|css)(?:$|\?)/iu.test(url.pathname))return null;
    if(BAD_ASSETS.test(decodeURIComponent(url.pathname).slice(0,800)))return null;
    return url.href;
  }catch{return null;}
}
function numeric(n){const x=Number(n);return Number.isInteger(x)&&x>0&&x<100000?x:null;}
function typeIs(data,kind){
  const types=Array.isArray(data?.['@type'])?data['@type']:[data?.['@type']];
  return types.some(v=>typeof v==='string'&&v.toLowerCase().split('/').pop()===kind);
}
function jsonLdImages(html){
  const results=[];
  let scripts=0;
  for(const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/giu)){
    if(++scripts>32)break;
    if(String(attrs(m[1]).type||'').toLowerCase()!=='application/ld+json'||
      m[2].length>80000)continue;
    let parsed;
    try{parsed=JSON.parse(m[2].trim());}catch{continue;}
    let visited=0;
    function walk(node,depth=0){
      if(++visited>200||depth>5||!node)return;
      if(Array.isArray(node)){
        for(const item of node.slice(0,40))walk(item,depth+1);
        return;
      }
      if(typeof node!=='object')return;
      const imageObject=typeIs(node,'imageobject');
      if(imageObject&&(typeof node.contentUrl==='string'||typeof node.url==='string'))
        results.push({url:node.contentUrl||node.url,caption:node.caption||node.name||
          node.description||'',width:node.width,height:node.height,
          claimed_license_url:node.license||null,
          creator_hint:typeof node.creator==='string'?node.creator:node.creator?.name,
          representative:node.representativeOfPage===true,field:'jsonld:imageobject'});
      for(const key of ['image','photo','photos','primaryImageOfPage','associatedMedia']){
        const nested=node[key];
        function addNested(item){
          if(typeof item==='string'){
            results.push({url:item,caption:node.name||'',field:'jsonld:'+key});
          }else if(item&&typeof item==='object'&&!Array.isArray(item)&&
            (typeof item.contentUrl==='string'||typeof item.url==='string')){
            results.push({url:item.contentUrl||item.url,
              caption:item.caption||item.name||item.description||node.name||'',
              width:item.width,height:item.height,
              claimed_license_url:item.license||null,
              creator_hint:typeof item.creator==='string'?item.creator:item.creator?.name,
              representative:item.representativeOfPage===true,
              field:'jsonld:'+key});
          }else walk(item,depth+1);
        }
        if(Array.isArray(nested))for(const item of nested.slice(0,30))addNested(item);
        else addNested(nested);
      }
      // Only traverse graph nodes that can contain venue-specific ImageObjects.
      if(node['@graph'])walk(node['@graph'],depth+1);
      if(node.mainEntity)walk(node.mainEntity,depth+1);
      if(node.itemListElement)walk(node.itemListElement,depth+1);
    }
    walk(parsed);
  }
  return results.slice(0,65);
}
function imageCandidates(html){
  const out=[];
  for(const m of html.matchAll(/<meta\b[^>]*>/giu)){
    const a=attrs(m[0]),key=String(a.property||a.name||'').toLowerCase();
    if(['og:image','og:image:url','og:image:secure_url',
      'twitter:image','twitter:image:src'].includes(key))
      out.push({url:a.content,field:key,type:'publisher_social_preview'});
  }
  for(const m of html.matchAll(/<link\b[^>]*>/giu)){
    const a=attrs(m[0]),rel=String(a.rel||'').toLowerCase().split(/\s+/gu);
    if(rel.includes('image_src'))
      out.push({url:a.href,field:'link:image_src',type:'publisher_image_link'});
  }
  for(const raw of jsonLdImages(html))out.push({...raw,type:'publisher_structured_image'});
  let figures=0;
  for(const m of html.matchAll(/<figure\b[^>]*>([\s\S]*?)<\/figure\s*>/giu)){
    if(++figures>35)break;
    const image=/<img\b[^>]*>/iu.exec(m[1]);
    if(!image)continue;
    const a=attrs(image[0]);
    const caption=/<figcaption\b[^>]*>([\s\S]*?)<\/figcaption\s*>/iu.exec(m[1]);
    const url=a['data-src']||a['data-original']||a.src;
    out.push({url,caption:text(caption?.[1]||a.alt||'',160),
      width:a.width,height:a.height,field:'html:figure',type:'publisher_gallery_figure'});
  }
  let count=0;
  for(const m of html.matchAll(/<img\b[^>]*>/giu)){
    if(++count>100)break;
    const a=attrs(m[0]),alt=text(a.alt||'',150);
    // Ignore uncaptioned layout assets; only distinct gallery-like photos.
    if(alt.length<12||!/(?:gallery|slider|photo|image|picture|carousel)/iu.test(
      [a.class,a['data-gallery'],a['data-role']].join(' ')))continue;
    out.push({url:a['data-src']||a['data-original']||a.src,caption:alt,
      width:a.width,height:a.height,field:'html:gallery_img',
      type:'publisher_gallery_image'});
  }
  return out;
}
function wordSet(v){
  return new Set(text(v,300).normalize('NFKC').toLowerCase()
    .split(/[^\p{L}\p{N}]+/gu).filter(s=>s.length>=4));
}
function relevance(hint,{placeName='',aliases=[]}={}){
  const names=[placeName,...(Array.isArray(aliases)?aliases.slice(0,5):[])];
  const leadWords=wordSet(hint),nameTokens=new Set(
    names.flatMap(n=>[...wordSet(n)]));
  if(!leadWords.size||!nameTokens.size)return 0;
  const matches=[...nameTokens].filter(x=>leadWords.has(x)).length;
  return Math.min(14,matches*6);
}
function scoreLead(lead,{placeName='',aliases=[]}={}){
  const base={
    publisher_structured_image:65,publisher_gallery_figure:57,
    publisher_gallery_image:49,publisher_social_preview:45,
    publisher_image_link:33
  }[lead.source_type]||0;
  const width=numeric(lead.reported_width),height=numeric(lead.reported_height);
  const pixels=width&&height&&width>=1000&&height>=650?8:
    width&&height&&Math.min(width,height)<400?-18:0;
  const pathPart=new URL(lead.asset_url).pathname.split('/').pop();
  let fileName=pathPart;
  try{fileName=decodeURIComponent(pathPart);}catch{}
  const hint=String(lead.caption_hint||'')+' '+fileName;
  return base+pixels+relevance(hint,{placeName,aliases})+
    (lead.representative_of_page_hint?5:0)+
    (lead.claimed_license_url?2:0);
}
function originalImageLeads(rawHtml,{pageUrl,pageSha256,maxLeads=6,
  placeName='',aliases=[]}={}){
  if(typeof rawHtml!=='string'||Buffer.byteLength(rawHtml,'utf8')>require('./route-source-transport-limits.cjs').PAGE_BYTES||
     !safeHttps(pageUrl)||!VALID_SHA.test(pageSha256||'')||
     !Number.isInteger(maxLeads)||maxLeads<1||maxLeads>12)return [];
  const byAsset=new Map();
  for(const [i,raw] of imageCandidates(rawHtml).slice(0,190).entries()){
    const url=imageUrl(raw.url,pageUrl);
    if(!url)continue;
    const source=raw.type||'publisher_social_preview';
    const lead={provider:'original_venue_page_metadata_unverified',
      source_type:source,asset_url:url,original_page_url:pageUrl,
      original_page_sha256:pageSha256,metadata_field:raw.field,
      caption_hint:text(raw.caption||'',180),
      reported_width:numeric(raw.width),reported_height:numeric(raw.height),
      representative_of_page_hint:raw.representative===true,
      claimed_license_url:typeof raw.claimed_license_url==='string'&&
        safeHttps(raw.claimed_license_url)?raw.claimed_license_url:null,
      creator_hint:text(raw.creator_hint||'',100)||null,
      license_status:'UNVERIFIED_FILE_LEVEL_RIGHTS',
      venue_identity_status:'UNVERIFIED_IMAGE_CONTENT',
      commercial_use_cleared:false,human_license_review_required:true,
      human_visual_identity_review_required:true,
      actual_file_rights_confirmed:false,
      counted_toward_three_images:false,
      publication_allowed:false};
    lead.review_priority_score=scoreLead(lead,{placeName,aliases});
    const prior=byAsset.get(url);
    if(!prior||lead.review_priority_score>prior.lead.review_priority_score)
      byAsset.set(url,{lead,originalOrder:i});
  }
  return [...byAsset.values()].sort((a,b)=>
    b.lead.review_priority_score-a.lead.review_priority_score||
    a.originalOrder-b.originalOrder).slice(0,maxLeads).map(x=>x.lead);
}
module.exports={originalImageLeads,attrs,unescapeAttr,imageUrl,
  imageCandidates,jsonLdImages,scoreLead};

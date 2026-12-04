'use strict';
// L28.1 (user decision 2026-12-02): Flickr photos found through Openverse may
// become gallery candidates in NEW campaigns (openverse_policy). Flickr itself
// is not queried (no API key without a Pro subscription). The licence comes
// from the Openverse index record, which is stored with the photo as the
// licence evidence at acquisition time (CC licences are irrevocable for that
// grant). Safeguards:
//  - only CC0, PDM, CC BY and CC BY-SA (any accepted version), author named
//    unless public domain; attribution, licence link and Flickr page kept
//  - only canonical Flickr photo pages and live.staticflickr.com files
//  - every photo still needs the paid visual identity review; the cover still
//    needs a named distinctive feature (L26.5)
//  - Commons photos are preferred; Flickr fills gaps (ordering in the screen)
//  - single photos can be withdrawn on request (auto-publish removePhoto)
const {ACCEPTED_LICENSE_URLS}=require('./route-commons-media.cjs');
const PROVIDER='openverse_flickr',RIGHTS_BASIS='openverse_index_record';
const PAGE=/^https:\/\/www\.flickr\.com\/photos\/[A-Za-z0-9@_-]{2,80}\/(\d{4,14})\/?$/u;
const ASSET=/^https:\/\/live\.staticflickr\.com\/\d{1,6}\/(\d{4,14})_[0-9a-f]{6,20}(?:_[a-z])?\.(?:jpe?g|png)$/u;
function photoId(url){const m=PAGE.exec(String(url||''));return m?m[1]:null;}
function assetId(url){const m=ASSET.exec(String(url||''));return m?m[1]:null;}
function canonicalLicense(url){
  const u=String(url||'').replace(/^http:/u,'https:').replace(/\/?$/u,'/').replace(/\/deed\.[a-z-]+\/$/iu,'/');
  return ACCEPTED_LICENSE_URLS.has(u)?u:null;
}
function nonempty(x){return typeof x==='string'&&x.trim().length>0;}
// candidate = output of openverseCandidates (with queryAnchor); raw = the
// Openverse result record it came from.
function fromOpenverse(candidate,raw,{retrievedAt=new Date().toISOString()}={}){
  if(!candidate||!raw)return null;
  const id=photoId(raw.foreign_landing_url),asset=String(raw.url||'');
  if(!id||assetId(asset)!==id||raw.source!=='flickr')return null;
  const licenseUrl=canonicalLicense(raw.license_url);
  if(!licenseUrl)return null;
  const pd=/\/publicdomain\//u.test(licenseUrl);
  const author=nonempty(raw.creator)?String(raw.creator).slice(0,200):null;
  if(!pd&&!author)return null;
  if(!Number.isFinite(raw.width)||!Number.isFinite(raw.height)||raw.width<1000||raw.height<650)return null;
  const page='https://www.flickr.com/photos/'+String(raw.foreign_landing_url).split('/photos/')[1].split('/')[0]+'/'+id+'/';
  return {id:'flickr:'+id,provider:PROVIDER,rights_basis:RIGHTS_BASIS,
    discovery_origin:candidate.discovery_origin==='openverse_query_anchor'?'openverse_flickr_query_anchor':'openverse_flickr_name_match',
    source_url:page,asset_url:asset,preview_url:asset,
    file_title:String(raw.title||'').slice(0,250)||('Flickr photo '+id),description_hint:String(raw.title||'').slice(0,250),
    width:raw.width,height:raw.height,
    license:ACCEPTED_LICENSE_URLS.get(licenseUrl),license_url:licenseUrl,author,
    attribution:nonempty(raw.attribution)?String(raw.attribution).slice(0,350):(author?'Photo by '+author+' on Flickr':'Flickr'),
    license_metadata_status:'plausible_license_metadata_needs_human_check',has_rights_warning:false,
    license_record:{source:'openverse',openverse_id:String(raw.id||'').slice(0,64),indexed_on:raw.indexed_on||null,retrieved_at:retrievedAt,
      license:String(raw.license||''),license_version:String(raw.license_version||''),license_url:String(raw.license_url||''),
      creator:author,creator_url:nonempty(raw.creator_url)?String(raw.creator_url).slice(0,300):null,foreign_landing_url:String(raw.foreign_landing_url)},
    identity_status:candidate.identity_status,
    ...(candidate.identity_anchors?{identity_anchors:candidate.identity_anchors}:{}),
    identity_risk_flags:['flickr_licence_from_openverse_index_record',...(candidate.identity_status==='anchor_requires_visual_review'?['file_name_does_not_identify_place_visual_identity_required']:[])],
    relevance_score:Number(candidate.relevance_score)||0,
    place_identity_checked:false,file_level_rights_verified:false,publication_allowed:false};
}
// Licence-claim lane used by the evidence proof (alongside Commons originals
// and the human-verified external lane).
function eligible(photo){
  return Boolean(photo)&&photo.provider===PROVIDER&&photo.rights_basis===RIGHTS_BASIS&&
    photoId(photo.source_url)!==null&&assetId(photo.asset_url)===photoId(photo.source_url)&&
    assetId(photo.preview_url)===photoId(photo.source_url)&&
    canonicalLicense(photo.license_url)===photo.license_url&&ACCEPTED_LICENSE_URLS.get(photo.license_url)===photo.license&&
    photo.license_record?.source==='openverse'&&nonempty(photo.license_record?.retrieved_at)&&
    (/\/publicdomain\//u.test(photo.license_url)||nonempty(photo.author));
}
module.exports={PROVIDER,RIGHTS_BASIS,PAGE,ASSET,photoId,assetId,canonicalLicense,fromOpenverse,eligible};

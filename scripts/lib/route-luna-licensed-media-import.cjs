'use strict';
// Opt-in original publisher photographs, only after a human verifies BOTH
// original file-level commercial-use rights AND venue identity. No broad
// Openverse/search-index license claims may enter automatic photo clearance.
// This is not a legal warranty and does not publish anything.
const fs=require('node:fs'),path=require('node:path'),net=require('node:net');
const {read}=require('../route-area-review.cjs');
const {ACCEPTED_LICENSE_URLS}=require('./route-commons-media.cjs');
const VERSION=1,FILE='luna-approved-external-media.json';
function safeHttps(url){
  try{
    const u=new URL(url);
    return u.protocol==='https:'&&!u.username&&!u.password&&
      Boolean(u.hostname.includes('.'))&&!net.isIP(u.hostname)&&
      !/(?:^|\.)(?:localhost|local|internal|test)$/.test(u.hostname);
  }catch{return false;}
}
function sha(x){return typeof x==='string'&&/^[0-9a-f]{64}$/i.test(x);}
function eligible(photo){
  if(!photo||photo.provider!=='human_verified_external_original'||
     photo.license_metadata_status!=='plausible_license_metadata_needs_human_check'||
     photo.identity_status!=='human_matched_external_requires_visual_review'||
     !safeHttps(photo.source_url)||!safeHttps(photo.asset_url)||
     !safeHttps(photo.preview_url)||!safeHttps(photo.original_license_url)||
     !ACCEPTED_LICENSE_URLS.has(photo.license_url)||
     photo.license!==ACCEPTED_LICENSE_URLS.get(photo.license_url)||
     typeof photo.id!=='string'||photo.id.length<4||
     !Number.isFinite(photo.relevance_score)||
     !photo.file_title||!photo.author||!photo.attribution||photo.has_rights_warning||
     !Number.isFinite(photo.width)||photo.width<1000||
     !Number.isFinite(photo.height)||photo.height<650||
     !sha(photo.file_sha256)||!sha(photo.original_page_sha256)||
     !sha(photo.license_page_sha256))return false;
  const approval=photo.original_provider_review;
  const when=Date.parse(approval?.approved_at||'');
  return approval?.file_level_license_read===true&&
    approval.commercial_use_explicitly_allowed===true&&
    approval.venue_identity_matched_by_human===true&&
    typeof approval.reviewer_id==='string'&&approval.reviewer_id.length>=3&&
    approval.source_url===photo.source_url&&
    Number.isFinite(when)&&when<=Date.now()+300000&&
    Date.now()-when<=180*86400000;
}
function load(root,country){
  const file=path.join(root,FILE);
  if(!fs.existsSync(file))return {};
  const data=read(file);
  if(data?.schema!==VERSION||data?.country_code!==country||
     !data.entries||Array.isArray(data.entries))
    throw Error('Invalid original-provider photo approval manifest');
  const entries={};
  for(const [id,photos] of Object.entries(data.entries)){
    if(!id||!Array.isArray(photos)||photos.length>15)
      throw Error('Invalid external media entry');
    entries[id]=photos.filter(eligible);
  }
  return entries;
}
module.exports={VERSION,FILE,safeHttps,eligible,load};

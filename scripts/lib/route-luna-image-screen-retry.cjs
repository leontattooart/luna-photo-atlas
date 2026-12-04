'use strict';
// L25.2: a temporary Commons failure is never proof that no image exists.
// R11 Strandbad Ermatingen: the geotagged Commons search answered twice with
// "cirrussearch-too-busy-error"; the free screen stayed incomplete, the place
// media carried the provider errors, and the place was later certified as
// exhausted. For NEW campaigns (image_policy) a place whose free screen is
// still temporarily incomplete gets the bounded free retry of the existing
// screen (canRetry: at most 3, exponential cooldown, provider Retry-After),
// and any NEW free metadata leads are added to the place's own media report
// as ordinary unreviewed candidates. They still need the unchanged paid
// visual identity check and license gate. Nothing here pays or approves.
const fs=require('node:fs'),path=require('node:path');
const {read,atomic}=require('../route-area-review.cjs');
const VERSION='LUNA_L25_TRANSIENT_IMAGE_RETRY_V1';
const SCREEN='luna-free-image-screen.json',MEDIA='media-batch-01.json',REUSE='route-luna-free-image-screen-reuse-v1';
const TRANSIENT=/(?:HTTP (?:429|502|503|504)|provider backoff|too-busy|maxlag|ratelimited|readonly|timeout|aborted|ECONNRESET|ETIMEDOUT|fetch failed)/iu;
const arr=x=>Array.isArray(x)?x:[];
function enabled(root){
 return require('./route-luna-coordinator-mode.cjs').imageIdentity(require('./route-luna-budget-policy.cjs').readCampaignBudget(root));
}
function screenEntry(root,p){
 const file=path.join(root,SCREEN);
 return fs.existsSync(file)?read(file).entries?.[p.candidate_ref]||null:null;
}
function placeMedia(dir,p){
 const file=path.join(dir,MEDIA);
 if(!fs.existsSync(file))return null;
 const media=read(file),report=media.reports?.[0];
 if(media.engine!==REUSE||!report||report.place_ref!==p.candidate_ref)return null;
 return {file,media,report};
}
function transientErrors(list){return arr(list).filter(e=>TRANSIENT.test(String(e)));}
// True while a temporary provider failure is unresolved AND the existing
// bounded retry has not been used up. Then the place is a technical case,
// never "exhausted".
function transientPending(root,dir,p){
 if(!enabled(root))return false;
 // stateFor() marks ANY provider error without enough viable metadata as
 // temporarily incomplete; canRetry() bounds the rescans to three.
 const entry=screenEntry(root,p);
 return Boolean(entry&&entry.source_url===p.source_url&&placeMedia(dir,p)&&
  entry.status==='temporarily_unavailable_or_incomplete'&&(entry.retry_count||0)<3);
}
async function retry(root,dir,p,{scanBatch=require('./route-luna-free-image-screen.cjs').scanBatch,now=Date.now}={}){
 if(!enabled(root))return {policy:VERSION,status:'historical_campaign'};
 const screen=require('./route-luna-free-image-screen.cjs'),clock=require('./route-luna-time-budget.cjs');
 const own=placeMedia(dir,p);
 if(!own)return {policy:VERSION,status:'no_reused_screen_media'};
 const before=screenEntry(root,p);
 if(!before||before.source_url!==p.source_url)return {policy:VERSION,status:'no_matching_screen_entry'};
 if(!transientPending(root,dir,p))return {policy:VERSION,status:'no_transient_failure'};
 if(!screen.canRetry(before,now()))return {policy:VERSION,status:'cooldown',retry_count:before.retry_count||0};
 if(clock.expired())return {policy:VERSION,status:'time_expired'};
 await scanBatch({root,candidates:[p],continuationV2:true});
 const after=screenEntry(root,p)||before;
 const known=new Set([...arr(own.report.photo_candidates),...arr(own.report.alternatives)].map(x=>x.id));
 const added=screen.checkedPhotos([...arr(after.photos),...arr(after.alternatives)]).filter(x=>x?.id&&!known.has(x.id));
 // Re-read: the screen never touches place media, but stay byte-safe.
 const current=placeMedia(dir,p),report=current.report;
 const room=Math.max(0,5-arr(report.photo_candidates).length);
 report.photo_candidates=[...arr(report.photo_candidates),...added.slice(0,room)];
 report.alternatives=[...arr(report.alternatives),...added.slice(room)];
 report.image_candidates=arr(report.photo_candidates).length+arr(report.alternatives).length;
 report.errors=arr(after.provider_errors);
 report.transient_image_retries=[...arr(report.transient_image_retries),{policy:VERSION,at:new Date(now()).toISOString(),
  screen_status:after.status,retry_count:after.retry_count||0,added_candidate_ids:added.map(x=>x.id)}];
 atomic(current.file,current.media);
 return {policy:VERSION,status:'retried',added:added.length,screen_status:after.status,retry_count:after.retry_count||0};
}
module.exports={VERSION,TRANSIENT,transientErrors,transientPending,retry,enabled};

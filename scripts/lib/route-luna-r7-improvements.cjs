'use strict';
// Versioned host policy for newly authorized coordinator campaigns.
// Evidence, licensing, editorial and monetary authority remain with existing gates.
const crypto=require('node:crypto'),fs=require('node:fs'),path=require('node:path');
const {read}=require('../route-area-review.cjs'),proof=require('./route-luna-evidence-proof.cjs');
const VERSION='INTERLEAVED_RESEARCH_V1';
const hash=x=>crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex');
const arr=x=>Array.isArray(x)?x:[];
const optional=(file,fallback)=>fs.existsSync(file)?read(file):fallback;
function enabled(x){return x?.coordinator_execution_policy===VERSION;}
function imageMaterial(p,media,records){
 // Only independently attributable original versions and actual licensable
 // file identities matter, never counts, timestamps, strategy or URL hints.
 const photos=[...arr(media?.photo_candidates),...arr(media?.alternatives)].filter(proof.licenseClaim)
  .map(x=>JSON.stringify([x.id,x.file_sha1,x.source_url,x.context_review_key||null]));
 const sources=arr(records).filter(x=>x?.source_url&&x.page_sha256).map(x=>JSON.stringify([x.source_url,x.page_sha256]));
 return hash([p.candidate_ref,[...new Set(photos)].sort(),[...new Set(sources)].sort()]);
}
function imageState(image){
 if(image?.status==='sufficient_unverified_commons_metadata'||Number(image?.name_matched_license_records)>0)return 'positive_metadata';
 if(image?.status==='temporarily_unavailable_or_incomplete'||arr(image?.provider_errors).length)return 'technical_or_incomplete';
 if(image?.status==='insufficient_commons_metadata'&&Number(image.free_requests_succeeded)>0)return 'searched_no_usable_metadata';
 return 'unknown';
}
function imageSearchAllowed(p,media,records,state,preflight){
 const key=imageMaterial(p,media,records);
 if(state?.early_image_no_gain_material===key)return {allowed:false,reason:'unchanged_zero_gain',key};
 // A failed provider alone is not evidence that an attraction is bad.
 // No paid search solely to replace an entirely unavailable free scout.
 if(imageState(preflight)==='technical_or_incomplete'&&!Number(preflight?.free_requests_succeeded)&&!arr(media?.photo_candidates).some(proof.licenseClaim)&&!arr(media?.alternatives).some(proof.licenseClaim))return {allowed:false,reason:'free_provider_unavailable',key};
 return {allowed:true,key};
}
function sourceMaterial(p,records,row,needs=[]){
 return hash([p.candidate_ref,[...new Set(needs)].sort(),arr(records).filter(x=>x?.source_url&&x.page_sha256).map(x=>JSON.stringify([x.source_url,x.page_sha256])).sort(),arr(row?.ai_audit?.facts_after_skeptic).filter(x=>x.review_status!=='skeptic_rejected').map(x=>[x.fact_id,x.page_sha256]).sort()]);
}
function sourceSearchAllowed(p,records,row,state,needs=[]){const key=sourceMaterial(p,records,row,needs);return {allowed:state?.early_source_no_gain_material!==key,key};}
function preflightScore(image,source){
 const n=Math.max(0,Number(image?.name_matched_license_records)||0),focused=Math.max(0,Number(image?.motif_focused_candidates)||0);
 // Positive evidence is a preference, not a country/category quota or
 // permanent rejection. Technical absence remains neutral (not negative).
 return Math.min(3,n)*2+Math.min(3,focused)*.8+(source?.status==='named_original_source'?2.5:source?.status==='named_independent_nature_geodata'?1:0);
}
function priority(row,checked,state){
 if(!row||row.not_started)return 100;
 if(checked?.automatic_card_ready)return 80;
 const n=Number(checked?.pictures?.visually_plausible_with_license_record)||0;
 const source=Number(checked?.visitor_information?.current_authoritative_fact_count)||0;
 return n*10+(checked?.pictures?.cover_photo?6:0)+Math.min(6,source)+(state?.early_image_no_gain_material&&!n?-8:0);
}
function reducedProtection(dir,p,row,state,unused){
 // Temporary reversible hold reduction; never a terminal certificate.
 // Protect a minimum reserve for stalled cards; retain all protection for
 // technical failures, pending intents, unresolved billing and new evidence.
 if(!row||row.not_started||row.place_ref!==p.candidate_ref||row.publication_allowed!==false||
 !state?.early_image_no_gain_material||state.image_crawler_failure||state.status==='image_crawler_technical_retryable'||row.completion_last_error||row.error||
 Number(row.auto_release_gate?.pictures?.visually_plausible_with_license_record||0)>0||
 row.photo_search_pending||row.local_visual_pending||row.initial_audit_window||row.completion_adaptive_window||row.completion_official_window||
 Number.isSafeInteger(state.image_pending_round)||require('./route-luna-web-search-firewall.cjs').pendingSearch(dir)||
 require('./route-luna-coordinator-e1.cjs').inspectPending(dir,p))return unused;
 const ledger=optional(path.join(dir,'paid-calls.json'),{entries:{}}).entries;
 if(!ledger||Object.values(ledger).some(x=>!['settled','settled_unusable'].includes(x.status)))return unused;
 const last=arr(row.photo_search_history).at(-1);
 if(last?.status!=='settled'||last.new_candidates!==0||!Object.values(ledger).some(x=>x.kind==='photo_deep_search_'+last.round&&['settled','settled_unusable'].includes(x.status)))return unused;
 const completion=require('./route-luna-complete-place.cjs'),media=optional(path.join(dir,'media-batch-01.json'),{}).reports?.[0]||{},records=completion.sourceReport(dir,p).sources;
 const root=path.dirname(path.dirname(dir));
 if(imageState(optional(path.join(root,'luna-free-image-screen.json'),{}).entries?.[p.candidate_ref])==='technical_or_incomplete'||imageMaterial(p,media,records)!==state.early_image_no_gain_material||completion.pendingVisuals(media,row).length||Object.values(completion.openImageWork(dir,p,row,null,media)).some(x=>Array.isArray(x)&&x.length))return unused;
 // H6: the legacy material marker is only a negative observation for
 // one angle. The current H1/H4 host may still have a productive distinct
 // angle or independent information work; in that case keep the full hold.
 if(require('./route-luna-adaptive-images.cjs').requirementsEnabled(row)){
   if(last.search_steering?.outcome&&last.search_steering.outcome!=='no_new_usable_evidence')return unused;
   const deferrals=state.e1_channel_deferrals||{};
   if(completion.galleryPauseStatus(state,deferrals.images)||deferrals.source||deferrals.facts||deferrals.image_led_copy)return unused;
   const preflight=optional(path.join(root,'luna-free-image-screen.json'),{}).entries?.[p.candidate_ref];
   const decision=completion.imageSearchDecision(root,dir,p,media,row,state,preflight,records);
   if(decision.allowed||decision.reason!=='no_distinct_grounded_image_strategy')return unused;
   const current=completion.currentSourceProof(p,records,row,{media});
   const need=completion.missingSourceNeed(p,records,row,{checked:current});
   const wall=require('./route-luna-web-search-firewall.cjs'),sourceState=wall.load(dir);
   const geo=require('./route-luna-geographic-reconciliation.cjs');
   const strategy=wall.nextStrategy(sourceState,need,geo.locationProofGap(row)?geo.locationQuestion(p):null);
   if(need.length&&sourceSearchAllowed(p,records,row,state,need).allowed&&strategy&&wall.permit(sourceState,{need,strategyAware:true,strategy:strategy.id,targetKey:strategy.targetKey}).allowed)return unused;
   const ai=require('./route-area-ai.cjs'),report=completion.sourceReport(dir,p),all=ai.collectEvidence(report,{all:true});
   const seen=new Set(ai.reviewedLunaIds(all,row,optional(path.join(dir,'source-batch-01.json'),{}).reports?.[0]||null));
   if((need.length||current.blockers?.some(x=>/source|fact|identity|german_copy/i.test(x)))&&all.some(x=>!seen.has(x.evidence_id)))return unused;
 }
 // L20.2h: never donate a temporary hold on an incomplete first pass,
 // a pending original/receipt, or a remaining independent work item.
 // Do not call coordinator finance/snapshot from inside snapshot.
 if(require('./route-luna-site-policy.cjs').visitorProfileEnabled(row)){
   const sourceBatch=optional(path.join(dir,'source-batch-01.json'),null),mediaBatch=optional(path.join(dir,'media-batch-01.json'),null);
   if(!require('./route-luna-replacement-recommendation.cjs').firstChance(p,row,sourceBatch,mediaBatch)||
      !require('./route-luna-time-budget.cjs').mayBeginCampaignPaid(root)||
      fs.existsSync(path.join(dir,'luna-isolated-place-error.json'))||row.quality_pass_error)return unused;
   const current=completion.currentSourceProof(p,records,row,{media});
   const potential=require('./route-luna-continuation-plan.cjs').inspectOrdinary(root,dir,p,row,current,state,unused/1e6).research_potential;
   if(!potential||potential.pending_checkpoint||potential.has_concrete_work||potential.actions.length||potential.resource_deferral_present||
      potential.technical_blocker_present||potential.channels.billing.blocked||potential.channels.images.distinct_angle||potential.channels.information.distinct_strategy)return unused;
 }
 // Micro-USD integer arithmetic; one half of unspent protection, at most
 // leaving the existing 0.02 USD minimum protected (if available).
 return Math.min(unused,Math.max(20000,Math.ceil(unused/2)));
}
function special(p){
 const name=[p?.name,p?.original_name].filter(Boolean).join(' ');
 if(p?.experience_scope==='multi_stop_route'||/(?:rundfahrt|rundreise|cruise|boat tour|schifffahrt)\b.{0,100}\b(?:via|über|through|to|nach|bis|zwischen|from|ab)\b|\b(?:via|über)\b.{0,50}\b(?:rundfahrt|rundreise)\b/iu.test(name))return 'multi_stop_route';
 if(p?.experience_scope==='seasonal_event'||/weihnachtsmarkt|christkindlmarkt|adventsmarkt|christmas market|oster(?:markt|fest)|(?:sommer|winter)festival|festival\s+20\d\d|\b20\d\d\b.{0,20}\b(?:festival|fest|market)\b/iu.test(name))return 'seasonal_event';
 return null;
}
function visitorCompleteness(visit,checked=null,{requireAssessment=false}={}){
 const summary=require('./route-luna-site-policy.cjs').visitorFieldSummary(checked);
 if(summary){
   const labels={access:'Zugang',opening_hours:'Öffnungszeiten',admission:'Eintrittspreise',booking:'Reservierung',visit_duration:'Besuchsdauer',restrictions:'Einschränkungen'};
   const missing=summary.relevant_unconfirmed_fields.filter(k=>labels[k]);
   return {...summary,practical_notice_de:missing.length?missing.map(k=>labels[k]).join(', ')+': nicht eindeutig verifiziert. Vor dem Besuch bei der offiziellen Stelle prüfen.':null};
 }
 // An opted-in proof without a valid assessment must not fall back to truthy display values.
 if(requireAssessment||checked?.visitor_information_profile) return {schema:2,field_status:{},unknown_fields:[],assessment_unavailable:true,practical_notice_de:null,unknown_is_not_free_or_unrestricted:true,publication_allowed:false};
 const fields=['access','opening_hours','admission','booking','visit_duration','dress_code','restrictions','minimum_spend','performance_schedule','event_date'];
 const status=Object.fromEntries(fields.map(k=>[k,visit?.[k]?'source_verified':'unknown_not_verified']));
 const labels={access:'Zugang',opening_hours:'Öffnungszeiten',admission:'Eintrittspreise',booking:'Reservierung',visit_duration:'Besuchsdauer',restrictions:'Einschränkungen'};
 const missing=Object.keys(labels).filter(k=>status[k]==='unknown_not_verified');
 return {schema:1,field_status:status,unknown_fields:fields.filter(k=>status[k]==='unknown_not_verified'),practical_notice_de:missing.length?missing.map(k=>labels[k]).join(', ')+': nicht verifiziert. Vor dem Besuch bei der offiziellen Stelle prüfen.':null,unknown_is_not_free_or_unrestricted:true,publication_allowed:false};
}
module.exports={VERSION,enabled,imageMaterial,imageState,imageSearchAllowed,sourceMaterial,sourceSearchAllowed,preflightScore,priority,reducedProtection,special,visitorCompleteness};

'use strict';
// Versioned opt-in. The initial implementation is deliberately OFFLINE
// ONLY: paid enablement is forbidden until K5-K10 and K11 are accepted.
const ENV='ROUTE_LUNA_COORDINATOR';
const POLICY='LUNA_RESEARCH_COORDINATOR_V1';
const EARLY=require('./route-luna-r7-improvements.cjs').VERSION;
const gallery=require('./route-luna-gallery-profile.cjs');
const requirements=require('./route-luna-adaptive-images.cjs');
const LIVE_ENV='ROUTE_LUNA_COORDINATOR_LIVE_AUTHORIZATION';
const LIVE_FIXED='K12_FIXED_FIVE_EUR1_20MIN';
// L20.10a: dormant, explicit manifest/seed contract. No runtime admission yet.
const REPLACEMENT_POLICY='LUNA_ADAPTIVE_CANDIDATE_REPLACEMENT_V1';
// L20.3: the ONLY live authorization for adaptive replacement. It is a
// separate explicit value; the historical K12 value never enables it.
const LIVE_ADAPTIVE='L20_3_FIXED_FIVE_EUR1_40MIN_ADAPTIVE';
// Optional immutable campaign clock for adaptive manifests only. Absent =
// historical 20 minutes. Budget cap is unchanged (EUR 1.00).
const ADAPTIVE_TIME_LIMIT_MINUTES=40;
function replacementEnabled(record={}){
 if(record.replacement_policy===undefined)return false;
 if(record.replacement_policy!==REPLACEMENT_POLICY)throw Error('Unknown immutable replacement policy');
 return true;
}
function timeLimitMinutes(record={}){
 if(record.campaign_time_limit_minutes===undefined)return 20;
 if(record.campaign_time_limit_minutes!==ADAPTIVE_TIME_LIMIT_MINUTES||!replacementEnabled(record))throw Error('Invalid immutable campaign time limit');
 return ADAPTIVE_TIME_LIMIT_MINUTES;
}
// L21.1: focused discovery request policy (prompt/search shape only; the
// output schema, citations witness, dedup and caps are unchanged). Only for
// NEW adaptive campaigns created by the L20.3 factory; absent = historical.
const DISCOVERY_POLICY='LUNA_FOCUSED_DISCOVERY_V1';
function focusedDiscovery(record={}){
 if(record.discovery_policy===undefined)return false;
 if(record.discovery_policy!==DISCOVERY_POLICY||!replacementEnabled(record))throw Error('Invalid immutable discovery policy');
 return true;
}
// L21.9: generic (country-independent) recognition of official publishers
// for practical visitor facts. Only for NEW focused adaptive campaigns.
const SOURCE_AUTHORITY_POLICY='LUNA_GENERIC_SOURCE_AUTHORITY_V1';
function genericSourceAuthority(record={}){
 if(record.source_authority_policy===undefined)return false;
 if(record.source_authority_policy!==SOURCE_AUTHORITY_POLICY||!focusedDiscovery(record))throw Error('Invalid immutable source authority policy');
 return true;
}
// L24: scale resilience (discovery rescue, coordinate repair, balanced
// selection, conservative exchange envelopes, refill, visitor information,
// visit duration, free image pre-screen, blocker-focused research). Only for
// NEW campaigns with the generic source-authority policy; absent = historical.
const RESILIENCE_POLICY='LUNA_L24_SCALE_RESILIENCE_V1';
function scaleResilience(record={}){
 if(record?.resilience_policy===undefined)return false;
 if(record.resilience_policy!==RESILIENCE_POLICY||!genericSourceAuthority(record))throw Error('Invalid immutable resilience policy');
 return true;
}
// L25: image identity (provenance-aware visual review, transient Commons
// retries, image-aware selection, representative cover). Only for NEW
// campaigns that already carry the L24 resilience policy; absent = historical.
const IMAGE_POLICY='LUNA_L25_IMAGE_IDENTITY_V1';
function imageIdentity(record={}){
 if(record?.image_policy===undefined)return false;
 if(record.image_policy!==IMAGE_POLICY||!scaleResilience(record))throw Error('Invalid immutable image identity policy');
 return true;
}
// L26: open evidence (images judged by the visual reviewer instead of a
// file-name filter, staged image exhaustion, open discovery sources). Only for
// NEW campaigns that already carry L25; absent = historical.
const OPEN_POLICY='LUNA_L26_OPEN_EVIDENCE_V1';
function openEvidence(record={}){
 if(record?.open_policy===undefined)return false;
 if(record.open_policy!==OPEN_POLICY||!imageIdentity(record))throw Error('Invalid immutable open evidence policy');
 return true;
}
// L27 (user decision): premium cards of NEW campaigns (round 13 onwards) are
// published directly into the app code after automatic gates. Requires L26.
const PUBLICATION_POLICY='LUNA_L27_AUTO_PUBLICATION_V1';
function autoPublication(record={}){
 if(record?.publication_policy===undefined)return false;
 if(record.publication_policy!==PUBLICATION_POLICY||!openEvidence(record))throw Error('Invalid immutable auto publication policy');
 return true;
}
// L28: Openverse as a full image source for NEW campaigns (registered
// client, spelling/area query variants, a second result page, query-anchored
// results judged by the visual reviewer instead of a file-name filter).
// Requires L26; absent = historical.
const OPENVERSE_POLICY='LUNA_L28_OPENVERSE_SEARCH_V1';
function openverseSearch(record={}){
 if(record?.openverse_policy===undefined)return false;
 if(record.openverse_policy!==OPENVERSE_POLICY||!openEvidence(record))throw Error('Invalid immutable openverse search policy');
 return true;
}
// L29 (user decision): published gallery photos are mirrored into the public
// Supabase bucket luna-photos (all sources), and Pixabay is searched as an
// extra free source (its photos may only be shown from our own copy).
// Requires L28 and L27; absent = historical.
const PHOTO_MIRROR_POLICY='LUNA_L29_PHOTO_MIRROR_V1';
function photoMirror(record={}){
 if(record?.photo_mirror_policy===undefined)return false;
 if(record.photo_mirror_policy!==PHOTO_MIRROR_POLICY||!openverseSearch(record)||!autoPublication(record))throw Error('Invalid immutable photo mirror policy');
 return true;
}
// L31 (user decision 2026-12-03): the regional PHOTO ATLAS. Before paid
// research Luna knows where free licensed photos exist in the area; atlas
// photos enter the unchanged free screen and visual review first, and photo-
// rich places are offered to discovery. Requires L29. Only NEW campaigns
// whose start explicitly carries ROUTE_LUNA_PHOTO_ATLAS=<marker> and an
// installed atlas; absent = historical (archives stay byte-identical).
const PHOTO_ATLAS_POLICY='LUNA_L31_PHOTO_ATLAS_V1',PHOTO_ATLAS_ENV='ROUTE_LUNA_PHOTO_ATLAS';
function photoAtlas(record={}){
 if(record?.photo_atlas_policy===undefined)return false;
 if(record.photo_atlas_policy!==PHOTO_ATLAS_POLICY||!photoMirror(record))throw Error('Invalid immutable photo atlas policy');
 return true;
}
// L32 (user decision 2026-12-03): the SHARED CAMPAIGN LEDGER (method B).
// Parallel fixed-five packages of one country campaign coordinate through
// the private Supabase ledger: reserve every place before the first paid
// research call, report premium / rejection with reason and cost after it,
// and exclude places other packages hold or finished. Requires L31. Only NEW
// campaigns whose start carries ROUTE_LUNA_SHARED_LEDGER=<marker> plus the
// ledger campaign id and this package's holder id (both immutable).
const SHARED_LEDGER_POLICY='LUNA_L32_SHARED_LEDGER_V1',SHARED_LEDGER_ENV='ROUTE_LUNA_SHARED_LEDGER';
const LEDGER_CAMPAIGN_ENV='ROUTE_LUNA_LEDGER_CAMPAIGN',LEDGER_HOLDER_ENV='ROUTE_LUNA_LEDGER_HOLDER',LEDGER_BUDGET_ENV='ROUTE_LUNA_LEDGER_BUDGET_EUR';
const ledgerBudgetOk=x=>typeof x==='number'&&Number.isFinite(x)&&x>=1&&x<=5000;
const LEDGER_ID=/^[a-z0-9][a-z0-9._-]{2,120}$/u;
function sharedLedger(record={}){
 if(record?.shared_ledger_policy===undefined)return false;
 if(record.shared_ledger_policy!==SHARED_LEDGER_POLICY||!photoAtlas(record)||!LEDGER_ID.test(String(record.ledger_campaign_id||''))||!LEDGER_ID.test(String(record.ledger_holder||''))||!ledgerBudgetOk(record.ledger_budget_eur))
  throw Error('Invalid immutable shared ledger policy');
 return true;
}
function liveAdaptive(env=process.env){return env[LIVE_ENV]===LIVE_ADAPTIVE;}
function assertLiveFixed(manifest,{env=process.env}={}){
 if(replacementEnabled(manifest)){
  if(!liveAdaptive(env)||requested(env)!==true||timeLimitMinutes(manifest)!==ADAPTIVE_TIME_LIMIT_MINUTES)throw Error('Adaptive replacement requires explicit L20.3 live authorization and the 40-minute adaptive manifest');
 }else if(env[LIVE_ENV]!==LIVE_FIXED||requested(env)!==true)throw Error('Coordinator V1 offline foundation only; explicit fixed-five live authorization required');
 if(manifest?.fixed_five_deep_research!==true||manifest?.research_budget_cap_cents!==100||manifest?.resource_policy!=='LUNA_ORIGINAL_AUTHORIZATION_SHARED_V1'||manifest?.national_discovery_cap_usd!==undefined)throw Error('Coordinator live authorization is fixed-five only; national execution not accepted');
 return true;
}
function requested(env=process.env){
 const raw=env[ENV];
 if(raw===undefined)return null;
 if(raw==='true')return true;
 if(raw==='false')return false;
 throw Error('Invalid '+ENV+': expected exactly true or false');
}
function persisted(record={}){
 if(record.coordinator_policy===undefined)return false;
 if(record.coordinator_policy!==POLICY)throw Error('Unknown immutable coordinator policy');
 return true;
}
function assertMode(manifest,seed=null,{env=process.env,execution=false}={}){
 const chosen=requested(env),enabled=persisted(manifest);
 gallery.enabled(manifest);requirements.requirementsEnabled(manifest);
 // The seed is a projection of manifestFields and does not necessarily
 // repeat resource_policy. Validate the authoritative manifest and exact
 // marker equality, without changing historical seed compatibility.
 const visitor=require('./route-luna-site-policy.cjs');
 const replacement=replacementEnabled(manifest);
 if(visitor.visitorProfileEnabled(manifest)||replacement)manifestFields(manifest);
 if(seed!==null&&(replacementEnabled(seed)!==replacement||seed.campaign_time_limit_minutes!==manifest.campaign_time_limit_minutes))throw Error('Replacement seed/manifest mismatch');
 timeLimitMinutes(manifest);focusedDiscovery(manifest);
 if(seed!==null&&seed.discovery_policy!==manifest.discovery_policy)throw Error('Discovery seed/manifest mismatch');
 genericSourceAuthority(manifest);
 if(seed!==null&&seed.source_authority_policy!==manifest.source_authority_policy)throw Error('Source authority seed/manifest mismatch');
 scaleResilience(manifest);
 if(seed!==null&&seed.resilience_policy!==manifest.resilience_policy)throw Error('Resilience seed/manifest mismatch');
 imageIdentity(manifest);
 if(seed!==null&&seed.image_policy!==manifest.image_policy)throw Error('Image identity seed/manifest mismatch');
 openEvidence(manifest);
 if(seed!==null&&seed.open_policy!==manifest.open_policy)throw Error('Open evidence seed/manifest mismatch');
 autoPublication(manifest);
 if(seed!==null&&seed.publication_policy!==manifest.publication_policy)throw Error('Auto publication seed/manifest mismatch');
 openverseSearch(manifest);
 if(seed!==null&&seed.openverse_policy!==manifest.openverse_policy)throw Error('Openverse search seed/manifest mismatch');
 photoMirror(manifest);
 if(seed!==null&&seed.photo_mirror_policy!==manifest.photo_mirror_policy)throw Error('Photo mirror seed/manifest mismatch');
 photoAtlas(manifest);
 if(seed!==null&&seed.photo_atlas_policy!==manifest.photo_atlas_policy)throw Error('Photo atlas seed/manifest mismatch');
 sharedLedger(manifest);
 if(seed!==null&&(seed.shared_ledger_policy!==manifest.shared_ledger_policy||seed.ledger_campaign_id!==manifest.ledger_campaign_id||seed.ledger_holder!==manifest.ledger_holder||seed.ledger_budget_eur!==manifest.ledger_budget_eur))throw Error('Shared ledger seed/manifest mismatch');
 if(seed!==null)visitor.visitorProfileEnabled(seed);
 if(seed!==null&&(persisted(seed)!==enabled||seed.coordinator_execution_policy!==manifest.coordinator_execution_policy||seed.gallery_profile_policy!==manifest.gallery_profile_policy||seed.gallery_requirements_policy!==manifest.gallery_requirements_policy||seed.visitor_profile_policy!==manifest.visitor_profile_policy))throw Error('Coordinator seed/manifest mismatch');
 if(manifest.coordinator_execution_policy!==undefined&&(!enabled||manifest.coordinator_execution_policy!==EARLY))throw Error('Unknown coordinator execution policy');
 if(chosen!==null&&chosen!==enabled)throw Error('Coordinator mode cannot change for an existing campaign');
 if(enabled&&execution)assertLiveFixed(manifest,{env});
 return enabled;
}
function manifestFields(context={}){
 const replacement=replacementEnabled(context);
 const galleryProfile=gallery.enabled(context),galleryRequirements=requirements.requirementsEnabled(context);
 const visitor=require('./route-luna-site-policy.cjs'),visitorProfile=visitor.visitorProfileEnabled(context);
 if(visitorProfile&&(!galleryRequirements||context.coordinator_policy!==POLICY||context.coordinator_execution_policy!==EARLY||context.national_discovery_cap_usd!==undefined||!(context.fixed_five_eur100===true||context.fixed_five_deep_research===true)))throw Error('Invalid immutable visitor information profile context');
 if(context.campaign_time_limit_minutes!==undefined)timeLimitMinutes(context);
 if(context.discovery_policy!==undefined)focusedDiscovery(context);
 if(context.source_authority_policy!==undefined)genericSourceAuthority(context);
 if(context.resilience_policy!==undefined)scaleResilience(context);
 if(context.image_policy!==undefined)imageIdentity(context);
 if(context.open_policy!==undefined)openEvidence(context);
 if(context.publication_policy!==undefined)autoPublication(context);
 if(context.openverse_policy!==undefined)openverseSearch(context);
 if(context.photo_mirror_policy!==undefined)photoMirror(context);
 if(context.photo_atlas_policy!==undefined)photoAtlas(context);
 if(context.shared_ledger_policy!==undefined)sharedLedger(context);
 if(replacement&&(!visitorProfile||!galleryProfile||!galleryRequirements||context.coordinator_policy!==POLICY||context.coordinator_execution_policy!==EARLY||context.resource_policy!=='LUNA_ORIGINAL_AUTHORIZATION_SHARED_V1'||context.national_discovery_cap_usd!==undefined||!(context.fixed_five_eur100===true||context.fixed_five_deep_research===true)))throw Error('Invalid immutable adaptive replacement context');
 if(context.coordinator_execution_policy!==undefined&&(context.coordinator_policy!==POLICY||context.coordinator_execution_policy!==EARLY))throw Error('Invalid coordinator execution policy');
 if(context.coordinator_policy===undefined)return {};
 if(context.coordinator_policy!==POLICY||context.resource_policy!=='LUNA_ORIGINAL_AUTHORIZATION_SHARED_V1')
   throw Error('Coordinator requires exact version and existing shared resource policy');
 return {coordinator_policy:POLICY,...(context.coordinator_execution_policy===EARLY?{coordinator_execution_policy:EARLY}:{}),...(galleryProfile?{gallery_profile_policy:context.gallery_profile_policy}:{}),...(galleryRequirements?{gallery_requirements_policy:requirements.REQUIREMENTS_VERSION}:{}),...(visitorProfile?{visitor_profile_policy:visitor.VISITOR_PROFILE_VERSION}:{}),...(replacement?{replacement_policy:REPLACEMENT_POLICY}:{}),...(context.campaign_time_limit_minutes!==undefined?{campaign_time_limit_minutes:context.campaign_time_limit_minutes}:{}),...(context.discovery_policy!==undefined?{discovery_policy:context.discovery_policy}:{}),...(context.source_authority_policy!==undefined?{source_authority_policy:context.source_authority_policy}:{}),...(context.resilience_policy!==undefined?{resilience_policy:context.resilience_policy}:{}),...(context.image_policy!==undefined?{image_policy:context.image_policy}:{}),...(context.open_policy!==undefined?{open_policy:context.open_policy}:{}),...(context.publication_policy!==undefined?{publication_policy:context.publication_policy}:{}),...(context.openverse_policy!==undefined?{openverse_policy:context.openverse_policy}:{}),...(context.photo_mirror_policy!==undefined?{photo_mirror_policy:context.photo_mirror_policy}:{}),...(context.photo_atlas_policy!==undefined?{photo_atlas_policy:context.photo_atlas_policy}:{}),...(context.shared_ledger_policy!==undefined?{shared_ledger_policy:context.shared_ledger_policy,ledger_campaign_id:context.ledger_campaign_id,ledger_holder:context.ledger_holder,ledger_budget_eur:context.ledger_budget_eur}:{})};
}
// L20.3: one factory for every NEW authorized fixed-five campaign start
// (direct and regional). Legacy K12 authorization keeps its old fields.
function newCampaignFields({env=process.env}={}){
 if(requested(env)!==true)return {};
 const base={coordinator_policy:POLICY,coordinator_execution_policy:EARLY,
  gallery_profile_policy:gallery.CURRENT_VERSION,gallery_requirements_policy:requirements.REQUIREMENTS_VERSION};
 if(!liveAdaptive(env))return base;
 const visitor=require('./route-luna-site-policy.cjs');
 return {...base,visitor_profile_policy:visitor.VISITOR_PROFILE_VERSION,replacement_policy:REPLACEMENT_POLICY,campaign_time_limit_minutes:ADAPTIVE_TIME_LIMIT_MINUTES,discovery_policy:DISCOVERY_POLICY,source_authority_policy:SOURCE_AUTHORITY_POLICY,resilience_policy:RESILIENCE_POLICY,image_policy:IMAGE_POLICY,open_policy:OPEN_POLICY,publication_policy:PUBLICATION_POLICY,openverse_policy:OPENVERSE_POLICY,photo_mirror_policy:PHOTO_MIRROR_POLICY,
  ...(env[PHOTO_ATLAS_ENV]===PHOTO_ATLAS_POLICY?{photo_atlas_policy:PHOTO_ATLAS_POLICY}:{}),
  ...(env[PHOTO_ATLAS_ENV]===PHOTO_ATLAS_POLICY&&env[SHARED_LEDGER_ENV]===SHARED_LEDGER_POLICY?(()=>{
   const campaign=String(env[LEDGER_CAMPAIGN_ENV]||''),holder=String(env[LEDGER_HOLDER_ENV]||'');
   const budget=Number(env[LEDGER_BUDGET_ENV]);
   if(!LEDGER_ID.test(campaign)||!LEDGER_ID.test(holder)||!ledgerBudgetOk(budget))throw Error('Shared ledger start needs ledger campaign id, holder id and campaign budget (EUR 1..5000)');
   return {shared_ledger_policy:SHARED_LEDGER_POLICY,ledger_campaign_id:campaign,ledger_holder:holder,ledger_budget_eur:budget};})():{})};
}
module.exports={LEDGER_ID,SHARED_LEDGER_POLICY,SHARED_LEDGER_ENV,LEDGER_CAMPAIGN_ENV,LEDGER_HOLDER_ENV,LEDGER_BUDGET_ENV,sharedLedger,PHOTO_ATLAS_POLICY,PHOTO_ATLAS_ENV,photoAtlas,PHOTO_MIRROR_POLICY,photoMirror,OPENVERSE_POLICY,openverseSearch,PUBLICATION_POLICY,autoPublication,OPEN_POLICY,openEvidence,IMAGE_POLICY,imageIdentity,RESILIENCE_POLICY,scaleResilience,SOURCE_AUTHORITY_POLICY,genericSourceAuthority,DISCOVERY_POLICY,focusedDiscovery,LIVE_ADAPTIVE,ADAPTIVE_TIME_LIMIT_MINUTES,timeLimitMinutes,liveAdaptive,newCampaignFields,ENV,POLICY,EARLY,LIVE_ENV,LIVE_FIXED,assertLiveFixed,requested,persisted,assertMode,manifestFields,REPLACEMENT_POLICY,replacementEnabled};

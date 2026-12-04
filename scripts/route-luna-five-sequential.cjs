#!/usr/bin/env node
'use strict';
// ROUTE Luna-only quality-first trial. Paid work is strictly per place; all
// checkpoints are preserved as JSON. No image rights, facts or publication
// are approved by model output.
const fs=require('node:fs'), path=require('node:path'),crypto=require('node:crypto');
const {atomic,read}=require('./route-area-review.cjs');
const {sha}=require('./lib/route-area-review.cjs');
const {tasksFor}=require('./lib/route-source-media-targets.cjs');
const commons=require('./route-area-media-batch.cjs');
const openverse=require('./lib/route-free-media-v3.cjs');
const {photoGap,buildPhotoCall,validatePhotos}=require('./lib/route-photo-assignment.cjs');
const sourceDiscovery=require('./route-area-source-discovery.cjs');
const sourceFetch=require('./route-area-source-fetch.cjs');
const facts=require('./route-area-ai-review.cjs');
const core=require('./lib/route-area-ai.cjs');
const sourceCache=require('./lib/route-luna-source-cache.cjs');
const timeBudget=require('./lib/route-luna-time-budget.cjs');
const sourcePolicy=require('./lib/route-luna-site-policy.cjs');
const photoProof=require('./lib/route-luna-evidence-proof.cjs');
const licensedMedia=require('./lib/route-luna-licensed-media-import.cjs');
const visualInput=require('./lib/route-luna-visual-input.cjs');
const {expectedMaxUsd,expectedRequestUsd,actualUsd}=require('./lib/route-editorial-ai.cjs');
const budgetPolicy=require('./lib/route-luna-budget-policy.cjs');
const MODEL='gpt-6-luna', VISUAL_MODEL='gpt-6.1-terra',
  EUR_PER_USD=budgetPolicy.EUR_PER_USD;
const MAX_PHOTO_SEARCHES=3, MIN_PHOTOS=3; // exploratory first pass only; completion continues as needed
function optional(file,fallback){return fs.existsSync(file)?read(file):fallback;}
function list(root){const d=path.join(root,'places');return fs.existsSync(d)?fs.readdirSync(d).map(n=>path.join(d,n)).filter(f=>fs.statSync(f).isDirectory()):[];}
function placeHeldUsd(dir){
  let total=0;
  const custom=optional(path.join(dir,'paid-calls.json'),{entries:{}});
  const aiLedgers=fs.readdirSync(dir).filter(x=>/^ai-ledger-.*\.json$/.test(x)).map(x=>optional(path.join(dir,x),{entries:{}}));
  for(const ledger of [custom,...aiLedgers])
    for(const e of Object.values(ledger.entries||{}))
      total+=['settled','settled_unusable'].includes(e.status)?Number(e.cost_usd||0):Number(e.reserved_max_usd||0);
  const discovery=optional(path.join(dir,'source-discovery-01.checkpoint.json'),{luna:{}});
  for(const e of Object.values(discovery.luna||{}))
    total+=e.status==='settled'?Number(e.cost_estimated_usd||0):Number(e.reserved_max_usd||0);
  return total;
}
function heldForPlace(dir){
  return fs.existsSync(dir)?Number(placeHeldUsd(dir).toFixed(6)):0;
}
function heldUsd(root){return Number(list(root).reduce((n,d)=>n+heldForPlace(d),0).toFixed(6));}
function leftUsd(root){return Math.max(0,Number((budgetPolicy.usdCap(root)-heldUsd(root)).toFixed(6)));}
function placeLeftUsd(root,dir){
  const name=path.basename(dir);
  const manifest=budgetPolicy.readCampaignBudget(root);
  if(manifest.resource_policy===budgetPolicy.RESOURCE_POLICY&&/^\d{3}$/u.test(name)){
    const resources=require('./lib/route-luna-resource-pool.cjs').snapshot(root);
    const card=resources.cards.find(c=>c.package_id===resources.package_id&&c.index===Number(name));
    if(!card)throw Error('Place outside immutable resource cohort');
    return card.new_charge_available_usd??card.available_usd;
  }
  if(manifest.national_discovery_cap_usd!==undefined){
    if(!/^\d{3}$/u.test(name))return leftUsd(root);
    const allocated=budgetPolicy.nationalAllocation(root,{required:true});
    if(Number(name)<1||Number(name)>allocated.candidate_refs.length)
      throw Error('Place outside immutable national eligible cohort');
    if(Math.abs(heldForPlace(path.join(root,'places','_discovery'))-allocated.discovery_usd)>1e-7)
      throw Error('FINANCIAL_STATE_UNSAFE national discovery ledger changed after eligibility freeze');
    return Math.max(0,Math.min(leftUsd(root),Number((allocated.work_usd_per_card-heldForPlace(dir)).toFixed(6))));
  }
  const cohort=budgetPolicy.independentCohort(root);
  if(!cohort||!/^\d{3}$/u.test(name))return leftUsd(root);
  if(Number(name)<1||Number(name)>cohort.count)throw Error('Place outside immutable independent cohort');
  const discovery=heldForPlace(path.join(root,'places','_discovery'));
  // Discovery belongs to the entire cohort and is charged pro rata.
  const cap=manifest.resource_policy===budgetPolicy.RESOURCE_POLICY?
    Math.floor(Math.max(0,budgetPolicy.usdCap(root)-discovery)*1e6/cohort.count)/1e6:
    cohort.per_place_eur/EUR_PER_USD-discovery/cohort.count;
  return Math.max(0,Math.min(leftUsd(root),Math.floor((cap-heldForPlace(dir))*1e6)/1e6));
}
function budget(root,desired){return Math.max(0,Math.min(leftUsd(root),desired));}
function poolOf(candidate,area){
  return {schema:1,area_id:area,country_code:candidate.country_code||'TH',
    publication_allowed:false,candidates:[candidate]};
}
// The free image scout's metadata report predates the ordinary media
// envelope. Bind ONLY that known private single-place report to the exact
// existing immutable pool/backlog. Never re-sign a conflicting report.
function bindPreflightMedia(dir,p,area){
  const file=path.join(dir,'media-batch-01.json');
  if(!fs.existsSync(file))return;
  const media=read(file);
  if(media.engine!=='route-luna-free-image-screen-reuse-v1')return;
  const expected={pool_sha256:sha(fs.readFileSync(path.join(dir,'pool.json'))),
    backlog_sha256:sha(fs.readFileSync(path.join(dir,'research-backlog.json')))};
  if(media.schema!==1||media.publication_allowed!==false||media.api_cost_usd!==0||
     !Array.isArray(media.reports)||media.reports.length!==1||
     media.reports[0].place_ref!==p.candidate_ref||media.reports[0].publication_allowed!==false||
     (media.reports[0].source_url!==undefined&&media.reports[0].source_url!==p.source_url))
    throw Error('Free photo report belongs to another job');
  const hasEnvelope=media.area_id!==undefined||media.batch_number!==undefined||media.input!==undefined;
  if(hasEnvelope){
    if(media.area_id!==area||media.batch_number!==1||
       media.input?.pool_sha256!==expected.pool_sha256||media.input?.backlog_sha256!==expected.backlog_sha256)
      throw Error('Free photo report belongs to another job');
    return;
  }
  atomic(file,{...media,area_id:area,batch_number:1,input:expected});
}
function seedWork(dir,p,area){
  const pool=poolOf(p,area),old=optional(path.join(dir,'pool.json'),null);
  if(old&&JSON.stringify(old)!==JSON.stringify(pool))throw Error('Place directory belongs to different candidate');
  atomic(path.join(dir,'pool.json'),pool);
  atomic(path.join(dir,'research-backlog.json'),{
    schema:1,area_id:area,country_code:p.country_code||'TH',publication_allowed:false,
    batches:[{place_refs:[p.candidate_ref]}],
    tasks:[tasksFor({...p,external_id:p.candidate_ref},p.country_code||'TH')]
  });
  bindPreflightMedia(dir,p,area);
}
function preflightSourceBatch(areaId,p,records){
  if(!areaId||!p?.candidate_ref||!Array.isArray(records)||
     records.length<1||records.some(x=>!sourceCache.supportedRecord(x)))
    throw Error('Invalid venue-specific original-page records for free preflight reuse');
  return {schema:1,area_id:areaId,batch_number:1,status:'complete',
    publication_allowed:false,
    reports:[{place_ref:p.candidate_ref,name:p.name,
      sources:records,source_status:'reused_real_free_preflight_records'}],
    counts:{places_with_original_pages:1,original_pages_fetched:records.length}};
}
function loadCandidates(file){
  const pool=read(file);
  if(pool.schema!==1||pool.publication_allowed!==false||
     !/^[A-Z]{2}$/.test(pool.country_code||'')||!pool.area_id||
     !Array.isArray(pool.candidates)||pool.candidates.length<1)
    throw Error('Require unpublished country-specific pool with candidates');
  const regional=require('./lib/route-luna-bodensee-regional.cjs'),mixed=regional.assertSeed(pool);
  const ids=new Set();
  for(const p of pool.candidates){
    if(!p.candidate_ref||!p.name||ids.has(p.candidate_ref)||
       (!mixed&&p.country_code&&p.country_code!==pool.country_code)||
       !Number.isFinite(p.latitude)||!Number.isFinite(p.longitude))
      throw Error('Invalid or duplicate candidate');
    ids.add(p.candidate_ref);
  }
  require('./lib/route-luna-adaptive-images.cjs').assertPool(pool);
  return pool;
}
function normalizeError(error){return String(error?.message||error).slice(0,240);}
function report(root,pool,places){
  const reservedUsd=heldUsd(root);
  const output={schema:1,engine:'ROUTE-Luna-image-first-sequential-v1',
    generated_at:new Date().toISOString(),area_id:pool.area_id,
    goal:pool.goal||5,model:MODEL,images_required:MIN_PHOTOS,
    budget_eur:budgetPolicy.effectiveCapEur(root),
    max_eur_per_usd:EUR_PER_USD,
    reserved_or_estimated_usd:reservedUsd,
    reserved_or_estimated_eur:Number((reservedUsd*EUR_PER_USD).toFixed(6)),
    remaining_eur:Number((leftUsd(root)*EUR_PER_USD).toFixed(6)),
    counts:{candidates_attempted:places.length,
      candidate_galleries:places.filter(p=>p.gallery_candidate_count>=MIN_PHOTOS).length,
      ai_drafts:places.filter(p=>p.extraction?.proposed_copy?.summary_de).length,
      photos_rights_approved:0,editorially_ready:0,published:0},
    places,publication_allowed:false,
    status:places.filter(p=>p.status==='draft_prepared').length>=(pool.goal||5)?
      'five_drafts_need_human_approval':'incomplete_quality_gates',
    warning:'Photo candidates and AI copy are NOT legally or editorially approved. Manual identity, rights, visitor facts and final signoff still required.'};
  atomic(path.join(root,'luna-five-result.json'),output);
  return output;
}
// L24.1: an incomplete paid answer exposes its bounded partial text and full
// source set (read-only); the caller decides what, if anything, is usable.
function partialReply(receipt){
  if(receipt?.status!=='incomplete')return {};
  return {output_truncated:receipt.incomplete_details?.reason===undefined||receipt.incomplete_details.reason==='max_output_tokens',
    ...(typeof receipt.partial_output_text==='string'?{partial_output_text:receipt.partial_output_text,partial_sources:receipt.all_web_source_urls||receipt.verified_web_citation_urls||[]}:{})};
}
async function charged(root,dir,kind,call){
  const file=path.join(dir,'paid-calls.json'),ledger=optional(file,{schema:1,entries:{}});
  const key=call.request_sha256,existing=ledger.entries[key];
  if(existing){
    if(existing.status==='settled')return {status:'settled',...existing.response};
    if(existing.status==='settled_unusable')return {status:'unusable_paid',
      error:existing.error||'Provider response unusable; charge recorded',
      source_citations:existing.provider_receipt?.verified_web_citation_urls||[],
      ...partialReply(existing.provider_receipt)};
    return {status:'reserved_unknown',error:existing.error||'Previous charge not reconciled'};
  }
  // Existing receipts above are safe to read. Never begin a NEW charge
  // anywhere in this package while a prior provider reservation is unresolved.
  require('./lib/route-luna-safe-continuation.cjs').ensureFinanciallySettled(root);
  require('./lib/route-luna-resource-pool.cjs').assertNationalOwner(root);
  const refill=require('./lib/route-luna-candidate-refill.cjs'),refilling=refill.isRefillKind(kind);
  if(refilling){
    if(path.resolve(dir)!==path.resolve(root,'places','_discovery'))return {status:'budget_exhausted',error:'Candidate refill must use the existing discovery ledger'};
    const check=refill.checkCharge(root,kind,call);
    if(!check.fits)return {status:'budget_exhausted',error:check.reason};
  }
  if(!refilling&&path.basename(dir)==='_discovery'&&budgetPolicy.readCampaignBudget(root).resource_policy===budgetPolicy.RESOURCE_POLICY&&
     budgetPolicy.readCampaignBudget(root).fixed_five_deep_research===true&&
     (fs.existsSync(path.join(root,'luna-ai-candidate-pool.json'))||timeBudget.readFixedClock(root)?.eligible_count===0))
    return {status:'budget_exhausted',error:'Fixed eligible cohort is frozen; no additional discovery authorized'};
  if(path.basename(dir)==='_discovery'&&budgetPolicy.readCampaignBudget(root).national_discovery_cap_usd!==undefined&&budgetPolicy.nationalAllocation(root))
    return {status:'budget_exhausted',error:'National eligible cohort is frozen; no additional discovery authorized'};
  if(!refilling&&require('./lib/route-luna-coordinator-mode.cjs').replacementEnabled(budgetPolicy.readCampaignBudget(root))&&fs.existsSync(path.join(root,require('./lib/route-luna-replacement-transaction.cjs').FILE))){
    const stage=require('./lib/route-luna-adaptive-e1.cjs').stageCheck(root,dir,kind,call);
    if(!stage.fits)return {status:stage.status,error:stage.reason};
  }
  if(!timeBudget.mayBeginCampaignPaid(root))
    return {status:'time_budget_exhausted',
      error:'Five-place paid time limit reached; previous receipts preserved'};
  const remaining=placeLeftUsd(root,dir);
  if(call.reservation_usd>remaining+1e-9)
    return {status:'budget_exhausted',error:'Full conservative reservation exceeds proportional campaign budget ceiling'};
  ledger.entries[key]={kind,model:require('./lib/route-luna-coordinator-mode.cjs').replacementEnabled(budgetPolicy.readCampaignBudget(root))?(call.payload?.model||MODEL):MODEL,status:'reserved',reserved_max_usd:call.reservation_usd,created_at:new Date().toISOString()};
  atomic(file,ledger); // Persist before potentially billable network request.
  try{
    const response=await core.callOpenAI(call,{apiKey:process.env.OPENAI_API_KEY});
    if(!Number.isFinite(response.cost_usd)||response.cost_usd<0||
      response.cost_usd>call.reservation_usd+1e-9)
      throw Error('Provider cost exceeds conservative reservation');
    ledger.entries[key]={...ledger.entries[key],status:'settled',cost_usd:response.cost_usd,
      response,settled_at:new Date().toISOString()};
    atomic(file,ledger);
    return {status:'settled',...response};
  }catch(e){
    // A completed 2xx response with token usage may fail schema validation.
    // It is still billable: settle conservative measured usage and record the
    // failure without losing evidence or silently consuming another reserve.
    const receipt=e.provider_receipt;
    if(receipt?.usage&&receipt.response_id){
      try{
        // An unusable model response is still billable. If provider web
        // usage is absent, reserve the full permitted tool count rather than
        // pretending multiple web searches cost only one.
        const toolLimit=call.payload?.tools?.length?
          (call.payload.max_tool_calls||1):0;
        const toolReported=receipt.tool_usage?.web_search?.num_requests ??
          receipt.usage?.tools?.web_search?.num_requests;
        const safeCount=toolReported!=null&&Number.isInteger(Number(toolReported))&&
          Number(toolReported)>=0&&Number(toolReported)<=toolLimit?
          Math.max(Number(toolReported),Number(receipt.observed_web_search_calls||0)):
          toolLimit;
        const estimated=actualUsd(receipt.usage,call.payload?.model||MODEL)+0.01*safeCount;
        if(estimated>=0&&estimated<=call.reservation_usd+1e-9){
          ledger.entries[key]={...ledger.entries[key],status:'settled_unusable',
            cost_usd:Number(estimated.toFixed(6)),error:normalizeError(e),
            provider_receipt:receipt,settled_at:new Date().toISOString()};
          atomic(file,ledger);
          // The structured answer was unusable, but the provider returned
          // real annotated web sources; this does NOT turn it into a valid
          // GPT JSON answer. The URL still needs an original-page fetch.
          return {status:'unusable_paid',error:normalizeError(e),
            source_citations:receipt.verified_web_citation_urls||[],...partialReply(receipt)};
        }
      }catch{/* no usable provider usage; retain full reservation */}
    }
    ledger.entries[key].status='unknown_charge_requires_manual_reconciliation';
    ledger.entries[key].error=normalizeError(e);
    if(receipt)ledger.entries[key].provider_receipt=receipt;
    atomic(file,ledger);
    return {status:'reserved_unknown',error:normalizeError(e)};
  }
}
// L25.1: only campaigns with image_policy send documented file provenance;
// historical requests (and their request hashes) are byte-identical.
function visualCallFor(context){
  const mode=require('./lib/route-luna-coordinator-mode.cjs');
  // L26.5: open-evidence campaigns also require a named distinctive feature for the cover.
  if(mode.openEvidence(context||{}))return (p,items)=>photoReviewCall(p,items,{provenance:true,distinctiveCover:true});
  return mode.imageIdentity(context||{})?(p,items)=>photoReviewCall(p,items,{provenance:true}):photoReviewCall;
}
function photoReviewCall(p,items,{provenance=false,distinctiveCover=false}={}){
  // Only verified input bytes from the allowed Wikimedia hosts reach paid AI.
  const chosen=items.filter(x=>typeof x.visual_input_data_url==='string'&&
    /^data:image\/(?:jpeg|png|webp);base64,/.test(x.visual_input_data_url)&&
    /^https:\/\/(?:upload|thumb)\.wikimedia\.org\//.test(x.preview_url||''))
    .slice(0,5);
  if(!chosen.length)return null;
  const schema={type:'object',additionalProperties:false,
    properties:{photos:{type:'array',items:{type:'object',additionalProperties:false,
      properties:{id:{type:'string'},identity_likely:{type:'boolean'},
        different_view:{type:'boolean'},view:{type:'string',enum:['overview','interior','entrance','courtyard','detail','trail','other']},
        cover_suitable:{type:'boolean'},explanation:{type:'string'}},
      required:['id','identity_likely','different_view','view','cover_suitable','explanation']}}},
    required:['photos']};
  if(distinctiveCover){const item=schema.properties.photos.items;item.properties.cover_distinctive_feature={type:'string'};item.required.push('cover_distinctive_feature');}
  const payload={model:VISUAL_MODEL,store:false,reasoning:{effort:'low'},max_output_tokens:800,
    instructions:'Review each supplied real photograph for THIS named venue and destination. Separately judge (1) whether image and documented individual-file provenance plausibly tie it to THIS exact venue, considering name aliases, location and the visibly depicted scene, and (2) whether it makes a compelling COVER that conveys the distinctive visitor EXPERIENCE. The building exterior or whole landmark is NOT compulsory: a characteristic aquarium tank, interior exhibit, market scene or waterfall detail with strong venue-specific context may be a better cover. A random wooden beam, generic wall, fish photo or close crop without credible venue connection or a meaningful sense of the attraction is NOT a suitable cover. An image that is visually generic needs stronger venue-specific origin evidence; filename/metadata is a lead, NOT independently verified provenance. Reject wrong or uncertain venues even when the motif is attractive. Classify view independently as overview/interior/entrance/courtyard/detail/trail/other. Mark cover_suitable true ONLY when identity_likely is true AND the image is attractive, informative and characteristic, not merely from the same venue. Explain both venue connection and cover value or the missing evidence in explanation. Keep distinct_view and photograph rights as separate checks; do NOT infer licenses or authorize publication.',
    input:[{role:'user',content:[
      {type:'input_text',text:JSON.stringify({name:p.name,local_name:p.original_name,
        aliases:p.aliases||[],country:p.country_code,region:p.region,city:p.city,
        experience_category:p.primary_category||null,experience_subcategory:p.experience?.sub||null,
        location:[p.latitude,p.longitude],images:chosen.map(x=>({
          id:x.id,title:x.file_title,original_file_source:x.source_url,
          identity_metadata_status:x.identity_status||null,
          ...(x.identity_status==='source_context_requires_independent_visual_review'?{original_file_description:x.description_hint||null,original_object_name:x.object_name_hint||null,grounded_context:x.grounded_context||null,require_independent_scene_and_location_match:true}:{}),
          ...(provenance&&x.identity_status!=='source_context_requires_independent_visual_review'?require('./lib/route-luna-image-provenance.cjs').reviewInput(p,x):{}),
          ...(x.identity_status==='anchor_requires_visual_review'?{identity_anchors:x.identity_anchors||[],file_name_may_be_uninformative:true}:{})
        }))})},
      ...chosen.map(x=>({type:'input_image',image_url:x.visual_input_data_url,detail:'low'}))]}],
    text:{format:{type:'json_schema',name:'route_photo_candidate_review',strict:true,schema}}};
  if(provenance)payload.instructions+=require('./lib/route-luna-image-provenance.cjs').INSTRUCTION;
  // L26.5 (user decision): only a photo with a visible, unmistakable feature of THIS place may be the cover.
  if(distinctiveCover)payload.instructions+=' COVER RULE: set cover_suitable true only when the photo shows a visible, unmistakable feature of THIS place (for example its characteristic building, statue, rock formation, shoreline shape, sign-free landmark or exhibit) that distinguishes it from similar places nearby; name that feature briefly in cover_distinctive_feature. If no such feature is visible, set cover_suitable false and cover_distinctive_feature to an empty string. This rule concerns only the cover; a correct but generic photo may still be identity_likely true as a gallery image.';
  // L26.1: anchored files (camera geotag near the place, partial name or found
  // by the paid photo search) are judged by what they SHOW, not by their name.
  if(chosen.some(x=>x.identity_status==='anchor_requires_visual_review'))payload.instructions+=' Images with identity_metadata_status "anchor_requires_visual_review" were found through an independent anchor listed in identity_anchors (a camera geotag near the stated location, a partial name match, or the paid photo search), not through a reliable file name; their file names may be meaningless numbers. Judge them only by the visible scene together with the stated place, category, location and any original description: set identity_likely true only when the depicted scene clearly and specifically matches THIS place (its characteristic structures, shoreline, setting or exhibits) and nothing contradicts it. A generic scene that could equally be any nearby beach, temple, street or landscape is NOT this place: set identity_likely false.';
  if(chosen.some(x=>x.grounded_context?.component_kind))payload.instructions+=' For a named vessel, building or exhibit, require that the image actually shows the particular named component of the documented experience, not a generic or similarly named object. Independently validate the role and locale from file metadata and original excerpt; do not infer current availability from the photograph.';
  if(chosen.some(x=>x.identity_status==='source_context_requires_independent_visual_review'))payload.instructions+=' For a context-derived image, verify the actual visible scene and original file description against the precise supplied original excerpt and location. A representative activity scene must be a documented route stop, the specific district of the activity, or a separately documented named component of the experience, not merely the same town. Reject generic species, nearby buildings, ambiguous scenery, and any unconfirmed connection. Never imply that a representative photo depicts an actual tour group.';
  // The embedded base64 bytes are not text tokens; reserve for visual
  // tokens separately and conservatively at the dedicated model's rate.
  const textEstimate=expectedMaxUsd(JSON.stringify({
    instructions:payload.instructions,text:payload.input[0].content[0].text,
    image_sha256:chosen.map(x=>x.visual_input_sha256)
  }),VISUAL_MODEL,800);
  return {payload,request_sha256:core.hash(JSON.stringify(payload)),
    reservation_usd:expectedRequestUsd(payload,{minimumUsd:Number((textEstimate+
      chosen.length*4096*require('./lib/route-editorial-ai.cjs').PRICES[VISUAL_MODEL].input/1e6).toFixed(6))})};
}
async function freePhotos(p,dir){
  const f=path.join(dir,'media-batch-01.json');
  let m=optional(f,null);
  if(!m){
    m=await commons.execute({...commons.options(['--workdir',dir,'--fetch','--target','5']),batch:1});
    atomic(f,m);
  }
  const row=m.reports?.[0];
  if(!row)throw Error('Missing free photo report');
  // Optional free Openverse candidates are hints, never approved images.
  const cache=path.join(dir,'openverse-candidates.json');
  if(photoGap(row,[],MIN_PHOTOS).needs_search){
    try{
      const found=optional(cache,null)||
        openverse.openverseCandidates(await openverse.getOpenverse(
          openverse.openverseUrl([p.name,p.city||p.region].filter(Boolean).join(' '))),p);
      atomic(cache,found);
      const known=new Set([...row.photo_candidates,...row.alternatives].map(x=>x.source_url));
      for(const x of found)if(!known.has(x.source_url)){row.alternatives.push(x);known.add(x.source_url);}
      atomic(f,m);
    }catch(e){row.openverse_error=normalizeError(e);atomic(f,m);}
  }
  return m;
}
function uniquePhotoCount(free,paid,vision=[]){
  const rejected=new Set(vision.filter(x=>x.identity_likely===false).map(x=>x.id));
  const urls=new Set();
  for(const x of [...(free?.photo_candidates||[]),...(free?.alternatives||[]),...paid]){
    if(!x.source_url||!x.license||!x.license_url||x.has_rights_warning||
       rejected.has(x.id))continue;
    if(x.license_metadata_status&&
       x.license_metadata_status!=='plausible_license_metadata_needs_human_check')continue;
    urls.add(x.source_url);
  }
  return urls.size;
}
async function initialFacts(root,dir,p,row,{charge=charged,remaining=()=>leftUsd(root)}={}){
  const file=path.join(dir,'place-result.json');
  const source=read(path.join(dir,'source-batch-01.json')).reports[0];
  if(!row.extraction&&row.strategy_based_research===true){
    const restored=require('./lib/route-luna-draft-staging.cjs').recoveredExtraction(root,dir,p,source);
    if(restored){row.extraction=restored.extraction;row.extraction_evidence_ids=restored.evidence_ids;
      row.private_staging_extraction_reused=true;atomic(file,row);}
  }
  if(!row.extraction){
    require('./lib/route-luna-safe-continuation.cjs').ensureFinanciallySettled(root);
    require('./lib/route-luna-resource-pool.cjs').assertNationalOwner(root);
    const work=await facts.execute({workdir:dir,batch:1,ai:'openai',allowPaidAi:true,
      maxPlaces:1,offset:0,maxRequests:1,model:MODEL,photoModel:MODEL,
      includeSparse:true,lunaCompact:true,lunaSettleUnusable:row.continuation_v2===true,stages:['extract'],budgetUsd:Math.max(0,remaining()),
      ...(row.open_policy!==undefined?{activityDurations:true}:{}),
      lunaRemainingUsd:()=>Math.max(0,Math.min(remaining(),placeLeftUsd(root,dir))),
      lunaMayBeginPaid:()=>timeBudget.mayBeginCampaignPaid(root),
      ...(require('./lib/route-luna-coordinator-mode.cjs').replacementEnabled(budgetPolicy.readCampaignBudget(root))&&fs.existsSync(path.join(root,require('./lib/route-luna-replacement-transaction.cjs').FILE))?{lunaCheckExactStage:(kind,call)=>require('./lib/route-luna-adaptive-e1.cjs').stageCheck(root,dir,kind,call)}:{})});
    row.ai_stage=work.status;row.extraction=work.places[0]?.extraction||null;
    row.extraction_evidence_ids=work.places[0]?.extraction_evidence_ids||null;
    row.extraction_error=work.places[0]?.error||null;
    row.initial_fact_status=work.places[0]?.deferred_status||null;atomic(file,row);
  }
  if(!row.extraction&&row.initial_fact_status==='unusable_paid'&&row.continuation_v2===true){
    const completion=require('./lib/route-luna-complete-place.cjs');
    const report=completion.sourceReport(dir,p);
    const evidence=core.planLunaEvidence(report,p).evidence;
    if(evidence.length)await completion.generateDraft(root,dir,p,row,evidence,
      require('./lib/route-luna-unusable-recovery.cjs').wrap(charge,true),{budgetUsd:remaining(),repairInitial:true});
    if(row.ai_audit)row.initial_fact_status='settled';
    else if(row.completion_last_status)row.initial_fact_status=row.completion_last_status;
    atomic(file,row);
  }
  if(row.extraction&&!row.ai_audit){
    const pending=row.initial_audit_window;
    const evidence=pending?.evidence||(Array.isArray(row.extraction_evidence_ids)?
      core.evidenceByIds(source,row.extraction_evidence_ids):core.collectEvidence(source));
    if(pending&&pending.place_ref!==p.candidate_ref)throw Error('Initial audit checkpoint place mismatch');
    if((row.extraction.facts||[]).some(f=>!evidence.some(e=>e.evidence_id===f.evidence_id&&
      e.source_url===f.source_url&&e.page_sha256===f.page_sha256&&e.snippet.includes(f.supporting_quote)))){
      row.initial_fact_status='original_evidence_changed';
      row.audit_error='Exact original fact evidence unavailable for initial audit; paid extraction retained';
      atomic(file,row);return row;
    }
    if(!pending){
      row.initial_audit_window={place_ref:p.candidate_ref,place:p,evidence};
      atomic(file,row);
    }
    const audit=await require('./lib/route-luna-audit-windows.cjs').review(root,dir,
      pending?.place||p,{evidence,extraction:row.extraction,
        ...(row.continuation_v2===true?{prose_evidence_keys:evidence.map(e=>JSON.stringify([e.evidence_id,e.source_url,e.page_sha256]))}:{})},require('./lib/route-luna-unusable-recovery.cjs').wrap(charge,row.continuation_v2===true),
      {kind:'independent_ai_skeptic',maxOutputTokens:950,allowSparse:true,expandedLunaEvidence:true,strictCompleteContext:row.continuation_v2===true});
    row.initial_fact_status=audit.status;
    if(audit.status==='settled'){
      try{row.ai_audit=audit.audit;
        delete row.initial_audit_window;
        row.completion_evidence_hash=core.hash(JSON.stringify(evidence.map(x=>[x.evidence_id,x.page_sha256])));
      }catch(e){row.audit_error=normalizeError(e);}
    }else row.audit_error=audit.error||audit.status;
    atomic(file,row);
  }
  return row;
}
async function researchPlace(root,pool,p,index,{charge=charged,remaining=()=>leftUsd(root)}={}){
  const dir=path.join(root,'places',String(index+1).padStart(3,'0')),start=Date.now();
  seedWork(dir,p,pool.area_id);
  const file=path.join(dir,'place-result.json');
  const visitorPolicy=require('./lib/route-luna-site-policy.cjs');
  if(fs.existsSync(file))visitorPolicy.assertVisitorRowPolicy(read(file),pool);
  const out=optional(file,{name:p.name,place_ref:p.candidate_ref,model:MODEL,
    status:'started',publication_allowed:false,approved_images:0});
  if(pool.fixed_five_deep_research)out.fixed_five_deep_research=true;
  if(pool.strategy_based_research===true)out.strategy_based_research=true;
  if(pool.continuation_v2===true)out.continuation_v2=true;
  if(pool.coordinated_continuation===true)out.coordinated_continuation=true;
  if(require('./lib/route-luna-r7-improvements.cjs').enabled(pool)){out.coordinator_execution_policy=pool.coordinator_execution_policy;if(pool.image_research_v2===true)out.image_research_v2=true;}
  const galleryRequirements=require('./lib/route-luna-adaptive-images.cjs');
  if(galleryRequirements.requirementsEnabled(pool)){
    galleryRequirements.researchPolicy(out,p,pool);
    if(out.gallery_requirements_policy!==undefined&&out.gallery_requirements_policy!==pool.gallery_requirements_policy)throw Error('Gallery research row policy mismatch');
    out.gallery_requirements_policy=pool.gallery_requirements_policy;out.gallery_profile_policy=pool.gallery_profile_policy;
  }
  require('./lib/route-luna-site-policy.cjs').bindVisitorProfilePolicy(out,pool);
  function save(){out.elapsed_seconds=Math.round((Date.now()-start)/1000);out.budget_used_or_reserved_usd=placeHeldUsd(dir);atomic(file,out);return out;}
  if(out.status==='draft_prepared'||out.status==='blocked_no_gallery')return out;
  try{
    // 1. Images first. No paid place-info work until images have been attempted.
    // L25.2: a temporarily failed free screen gets its bounded free retry first.
    if(require('./lib/route-luna-coordinator-mode.cjs').imageIdentity(pool))await require('./lib/route-luna-image-screen-retry.cjs').retry(root,dir,p);
    const m=await freePhotos(p,dir),free=m.reports[0];
    out.free_image_candidates=free.image_candidates;
    out.free_image_errors=free.errors;
    save();
    const ranked=free.local_visual_ranking_version==='B12_LOCAL_RANK_V1';
    const previousVisual=ranked?Object.entries(optional(path.join(dir,'paid-calls.json'),{entries:{}}).entries||{})
      .filter(([,x])=>x.kind==='visual_review'):[];
    // Reuse exact settled initial visual response rather than regenerating
    // a different paid input after a local ranking/model change.
    if(previousVisual.length>1)throw Error('Multiple initial visual receipts require reconciliation');
    let priorVisual=previousVisual[0]?.[1];
    if(priorVisual?.status==='settled_unusable'&&out.continuation_v2===true){
      const recovered=require('./lib/route-luna-unusable-recovery.cjs').priorCorrection(dir,'visual_review',previousVisual[0][0]);
      if(recovered?.status==='settled')priorVisual={status:'settled',response:recovered};
      else if(recovered?.status==='reserved_unknown')throw Error('FINANCIAL_STATE_UNSAFE unresolved visual correction');
    }
    if(priorVisual){
      if(priorVisual.status==='settled')out.visual_recommendations=(priorVisual.response?.output?.photos||[]).filter(v=>!Array.isArray(out.local_visual_initial_ids)||out.local_visual_initial_ids.includes(v.id));
      else out.visual_review_error=priorVisual.status;
      save();
    }else{
    const prepared=await visualInput.prepare(
      [...free.photo_candidates,...free.alternatives]
        .filter(x=>photoProof.licenseClaim(x)),{deduplicate:free.expanded_free_search===true,
          ...(out.strategy_based_research===true?{previewScope:{root,place:p}}:{}),
          ...(ranked?{localRank:{root,place:p}}:{})});
    out.visual_input_preflight={checked:prepared.photos.length,
      errors:prepared.errors,near_duplicate_deferred_ids:prepared.near_duplicate_deferred_ids||[],paid_calls:0,
      ...(prepared.local_ranking?{local_ranking:prepared.local_ranking}:{})};
    out.visual_input_fingerprints=[...(out.visual_input_fingerprints||[]),...prepared.photos.filter(x=>x.local_visual_dhash).map(x=>({id:x.id,width:x.width,height:x.height,local_visual_dhash:x.local_visual_dhash}))].slice(-100);
    save();
    const reviewCall=photoReviewCall(p,prepared.photos,{provenance:require('./lib/route-luna-coordinator-mode.cjs').imageIdentity(pool),distinctiveCover:require('./lib/route-luna-coordinator-mode.cjs').openEvidence(pool)});
    if(reviewCall){
      if(ranked){out.local_visual_initial_ids=prepared.photos.map(x=>x.id);save();}
      const rev=out.continuation_v2===true?await require('./lib/route-luna-unusable-recovery.cjs').recover(root,dir,'visual_review',reviewCall,charge.d7Raw||charge,
        {validate:output=>Array.isArray(output?.photos)&&output.photos.some(v=>prepared.photos.some(x=>x.id===v?.id)&&typeof v.identity_likely==='boolean')}):await charge(root,dir,'visual_review',reviewCall);
      out.visual_recommendations=rev.status==='settled'?(rev.output?.photos||[]).filter(v=>!ranked||out.local_visual_initial_ids.includes(v.id)):[];
      if(rev.status!=='settled')out.visual_review_error=rev.error;
      save();
    }
    if(!reviewCall)out.visual_review_error='no_valid_wikimedia_preview_bytes_no_paid_visual_call';
    }
    const paid=[];
    for(let attempt=1;!pool.free_image_screen_required&&!pool.fixed_five_deep_research&&attempt<=MAX_PHOTO_SEARCHES&&uniquePhotoCount(free,paid,out.visual_recommendations||[])<MIN_PHOTOS;attempt++){
      const gap=photoGap(free,[],MIN_PHOTOS);
      const call=buildPhotoCall(p,free,gap,MODEL,attempt);
      const raw=await charge(root,dir,'photo_search_round_'+attempt,call);
      if(raw.status!=='settled'){
        out.photo_search_error=raw.error;save();continue;
      }
      const validated=validatePhotos(raw.output,raw.sources);
      for(const photo of validated.photos)if(!paid.some(x=>x.source_url===photo.source_url))paid.push(photo);
      out.paid_photo_candidates=paid;save();
    }
    out.gallery_candidate_count=uniquePhotoCount(free,paid,out.visual_recommendations||[]);
    out.gallery_rights_verified=false;
    out.gallery_identity_verified=false;
    save();
    if(out.gallery_candidate_count<MIN_PHOTOS&&pool.continuation_v2!==true){
      out.status='blocked_no_gallery';out.quality_blockers=[pool.free_image_screen_required?
        'free_image_metadata_passed_but_visual_or_license_review_failed_no_paid_photo_search':
        'fewer_than_three_license_metadata_photo_candidates'];
      return save();
    }
    // 2. Sources and text, after the image gate. One independent place at a time.
    // Start with Wikidata and existing source hints at EUR 0.00.
    // Never buy a generic discovery search before proving those free
    // original-source leads were inadequate for THIS place.
    const preflightOriginal=sourceCache.forPlace(root,p,[]);
    const sourceBatchFile=path.join(dir,'source-batch-01.json');
    const canReuseDirectly=preflightOriginal.length>0&&
      (!Array.isArray(p.required_visit_fields)||p.required_visit_fields.length===0);
    if(canReuseDirectly&&!fs.existsSync(sourceBatchFile)){
      // Match the exact source envelope required by the independently
      // validated paid extraction pipeline, retaining original page hashes.
      atomic(sourceBatchFile,preflightSourceBatch(pool.area_id,p,preflightOriginal));
      out.source_discovery='reused_real_free_original_preflight';
      out.sources={fetched_pages:preflightOriginal.length,
        places_with_unverified_fact_evidence:
          preflightOriginal.some(x=>(x.evidence||[]).length>0)?1:0,
        original_pages_reused:preflightOriginal.length};
    }else{
      const oldSourceDiscovery=optional(path.join(dir,'source-discovery-01.checkpoint.json'),null);
      if(oldSourceDiscovery?.mode==='luna'){
        out.source_discovery='reused_prior_luna_discovery_checkpoint';
      }else{
        const discovery=await sourceDiscovery.execute({workdir:dir,batch:1,
          fetch:true,mode:'wikidata',maxSearches:1,maxWikidataRequests:12});
        out.source_discovery=discovery.status;
      }
      const seeds=path.join(dir,'source-discovered-seeds-01.json');
      if(!fs.existsSync(seeds))atomic(seeds,{[p.candidate_ref]:[]});
      // New free batches can use exact previously documented venue URLs
      // first. Never change the immutable seeds of a resumed HTTP/AI batch.
      const preferredSeedFile=path.join(dir,'luna-preferred-source-seeds-01.json');
      const httpCheckpoint=path.join(dir,'source-batch-01.checkpoint.json');
      if(!fs.existsSync(preferredSeedFile)&&!fs.existsSync(httpCheckpoint)&&
         !fs.existsSync(sourceBatchFile)){
        const registry=require('./lib/route-luna-preferred-source-sites.cjs');
        const learned=require('./lib/route-luna-source-observations.cjs').urlsForPlace(p);
        const known=registry.knownUrls(p,learned).filter(x=>!registry.isGoogleMapsContentUrl(x));
        const before=read(seeds);
        if(known.length)atomic(preferredSeedFile,{...before,[p.candidate_ref]:[
          ...known.map(url=>({url,origin:'authority_registry_candidate_unverified'})),
          ...(before[p.candidate_ref]||[])]});
      }
      const pages=await sourceFetch.execute({workdir:dir,batch:1,fetch:true,
        maxRequests:18,maxPages:3,sources:fs.existsSync(preferredSeedFile)?preferredSeedFile:seeds,
        semanticSourceContext:true,lunaSearchRoot:root,lunaPlace:p});
      out.sources=pages.counts;
    }
    // An older generated preflight wrapper may lack the batch envelope.
    // Only upgrade OUR owned report; never rewrite the fetched source records.
    const preflightBatch=optional(sourceBatchFile,null);
    if(preflightBatch&&preflightBatch.reports?.length===1&&
       preflightBatch.reports[0].place_ref===p.candidate_ref&&
       preflightBatch.reports[0].source_status==='reused_real_free_preflight_records'&&
       (!preflightBatch.area_id||!preflightBatch.batch_number||
        !preflightBatch.status||preflightBatch.publication_allowed!==false)){
      atomic(sourceBatchFile,{...preflightBatch,area_id:pool.area_id,
        batch_number:1,status:'complete',publication_allowed:false});
    }
    save();
    const sourceRows=optional(sourceBatchFile,null)?.reports?.[0]?.sources||[];
    sourceCache.ingest(root,sourceRows);
    // A neutral original passage is evidence even without preclassified
    // visitor hints. A good gallery is not a reason to skip fact extraction.
    const evidence=core.lunaEvidence({place_ref:p.candidate_ref,sources:sourceRows});
    if(evidence.length||fs.existsSync(path.join(dir,'ai-ledger-01.json'))){
      await initialFacts(root,dir,p,out,{charge,remaining});
      save();
    }else{
      out.ai_stage='no_relevant_original_evidence_skip_sparse_paid_text';save();
    }
    out.quality_blockers=[
      'photo_identity_and_licenses_need_independent_confirmation',
      'visitor_facts_need_independent_confirmation',
      'editorial_signoff_required',
      ...(out.extraction?[]:['no_valid_ai_extraction']),
      ...(out.sources?.places_with_unverified_fact_evidence?[]:['no_original_fact_evidence'])
    ];
    out.status=out.extraction?'draft_prepared':'needs_more_research';
    return save();
  }catch(e){
    out.status='technical_error';out.error=normalizeError(e);
    return save(); // Never abort the other places.
  }
}
async function run({poolFile,workdir}){
  if(!process.env.OPENAI_API_KEY)throw Error('Missing OPENAI_API_KEY. No paid calls.');
  const pool=loadCandidates(poolFile);
  const campaignBudget=budgetPolicy.assertGoal(workdir,pool.goal||5);
  fs.mkdirSync(workdir,{recursive:true});
  const manifest=path.join(workdir,'luna-run-manifest.json');
  const id=crypto.createHash('sha256').update(JSON.stringify(pool)).digest('hex');
  const prior=optional(manifest,null);
  if(prior&&(prior.input_sha256!==id||prior.budget_eur!==campaignBudget.research_budget_cap_eur))
    throw Error('Cannot combine different runs or budgets');
  atomic(manifest,{schema:1,input_sha256:id,budget_eur:campaignBudget.research_budget_cap_eur,
    max_eur_per_usd:EUR_PER_USD,model:MODEL,publication_allowed:false});
  const places=[];
  for(let i=0;i<pool.candidates.length;i++){
    const saved=optional(path.join(workdir,'places',String(i+1).padStart(3,'0'),'place-result.json'),null);
    if(saved&&saved.status==='draft_prepared'){places.push(saved);continue;}
    const row=await researchPlace(workdir,pool,pool.candidates[i],i);
    places.push(row);
    const current=report(workdir,pool,places);
    console.log(JSON.stringify({place:row.name,status:row.status,
      gallery_candidates:row.gallery_candidate_count||0,
      draft:!!row.extraction,estimated_eur:current.reserved_or_estimated_eur}));
    if(leftUsd(workdir)<0.001)break;
  }
  const result=report(workdir,pool,places);
  console.log(JSON.stringify({status:result.status,counts:result.counts,
    estimated_eur:result.reserved_or_estimated_eur,remaining_eur:result.remaining_eur}));
  return result;
}
async function main(argv){
  const i=argv.indexOf('--pool'),j=argv.indexOf('--workdir');
  if(i<0||j<0||!argv[i+1]||!argv[j+1])throw Error('Usage: --pool FILE --workdir DIR');
  return run({poolFile:path.resolve(argv[i+1]),workdir:path.resolve(argv[j+1])});
}
module.exports={run,main,MODEL,VISUAL_MODEL,preflightSourceBatch,heldForPlace,heldUsd,placeLeftUsd,leftUsd,loadCandidates,uniquePhotoCount,
  charged,photoReviewCall,visualCallFor,researchPlace,initialFacts,report,freePhotos,seedWork,bindPreflightMedia};
if(require.main===module)main(process.argv.slice(2)).catch(e=>{console.error(e);process.exitCode=1;});

#!/usr/bin/env node
'use strict';
// Independent opt-in LUNA-LED worldwide 1–5-card campaign.
// No unpaid Wikipedia/OSM candidate funnel. All model calls have a shared
// EUR 0.10 per requested card in the common ledger; no publication or database writes.
const fs=require('node:fs'),path=require('node:path');
const {atomic,read,lock}=require('./route-area-review.cjs');
const curator=require('./lib/route-luna-curation-plan.cjs');
const discovery=require('./lib/route-luna-led-discovery.cjs');
const imageScreen=require('./lib/route-luna-free-image-screen.cjs');
const sourceScreen=require('./lib/route-luna-free-original-source-screen.cjs');
const historyDb=require('./lib/route-luna-research-history.cjs');
const frozenIdentity=require('./lib/route-luna-frozen-identity.cjs');
const researchBoard=require('./lib/route-luna-research-board.cjs');
const dossierRecovery=require('./lib/route-luna-package-recovery.cjs');
const effortSmart=require('./lib/route-luna-effort-smart.cjs');
const queue=require('./route-luna-five-queue.cjs');
const budget=require('./route-luna-five-sequential.cjs');
const budgetPolicy=require('./lib/route-luna-budget-policy.cjs');
const timeBudget=require('./lib/route-luna-time-budget.cjs');
function opts(args){
  if(args.includes('--k12-freeze-only'))throw Error('Paid K12 A/B freeze-only mode retired');
  function val(flag,required=false){
    const i=args.indexOf(flag);
    if(i<0){if(required)throw Error('Missing '+flag);return null;}
    if(!args[i+1]||args[i+1].startsWith('--'))throw Error('Missing value for '+flag);
    return path.resolve(args[i+1]);
  }
  const areaFile=val('--area',true),workdir=val('--workdir',true);
  const planFile=val('--plan')||path.resolve('editorial/route-thailand-500-category-plan.json');
  const inventoryFile=val('--inventory')||path.resolve('editorial/route-thailand-known-poi-inventory.json');
  const historyFile=val('--history')||path.resolve('editorial/route-thailand-research-history.json');
  const preview=args.includes('--preview'),paid=args.includes('--paid'),
    fixedFive=args.includes('--fixed-five');
  if(paid===preview)throw Error('Choose exactly one of --preview (no calls) or --paid (opt-in API charge)');
  return {areaFile,workdir,planFile,inventoryFile,historyFile,preview,paid,fixedFive};
}
function inputs(options){
  const area=read(options.areaFile),plan=read(options.planFile),inventory=read(options.inventoryFile);
  const history=read(options.historyFile||
    path.resolve('editorial/route-thailand-research-history.json'));
  curator.verifyPlan(plan);curator.verifyInventory(inventory,plan);
  historyDb.verify(history);
  if(!/^[A-Z]{2}$/.test(area?.country_code||'')||
     area.country_code!==plan.country_code||area.country_code!==history.country_code||
     !area.region||!area.city||
     !Array.isArray(area.boxes)||!area.boxes.length||area.boxes.length>8)
    throw Error('Invalid Thailand campaign area');
  const outer=area.expansion_boxes||[];
  if(!Array.isArray(outer)||outer.length>5||
    [...area.boxes,...outer].some(b=>!Array.isArray(b)||b.length!==4||
      !b.every(Number.isFinite)||b[0]>=b[2]||b[1]>=b[3]||
      b[0]<-90||b[2]>90||b[1]<-180||b[3]>180))
    throw Error('Invalid country area or expansion geometry');
  return {area,plan,inventory,history};
}
function fixedBudgetReport(root){
  const cap=budgetPolicy.effectiveCapEur(root);
  const held=Number((budget.heldUsd(root)*1.2).toFixed(6));
  const discovery=Number((budget.heldForPlace(path.join(root,'places','_discovery'))*1.2).toFixed(6));
  return {requested_cap_eur:1,adjusted_cap_eur:cap,
    discovery_reserved_or_estimated_eur:discovery,total_reserved_or_estimated_eur:held,
    remaining_eur:Number((budget.leftUsd(root)*1.2).toFixed(6)),
    discovery_exceeds_adjusted_cap:discovery>cap+1e-9,
    already_incurred_above_adjusted_cap_eur:Math.max(0,Number((held-cap).toFixed(6))),
    historic_costs_not_refunded:true,
    ...(budgetPolicy.readCampaignBudget(root).resource_policy===budgetPolicy.RESOURCE_POLICY?{resource_policy:budgetPolicy.RESOURCE_POLICY,resource_pool:require('./lib/route-luna-resource-pool.cjs').snapshot(root)}:{})};
}
async function run(options,deps={}){
  if(options.k12FreezeOnly)throw Error('Paid K12 A/B freeze-only mode retired');
  // A tightened package deadline must not leak into a different new order.
  const prior=process.env[timeBudget.ENV];
  try{return await runCampaign(options,deps);}
  finally{if(options.fixedFive===true){if(prior===undefined)delete process.env[timeBudget.ENV];else process.env[timeBudget.ENV]=prior;}}
}
async function runCampaign(options,{discoveryFn=discovery.run,queueFn=queue.run,ledgerFactory=null}={}){
  const {area,plan,inventory,history}=inputs(options);
  const fixedFive=options.fixedFive===true;
  const national=options.nationalProportionalCohort===true;
  const regional=require('./lib/route-luna-bodensee-regional.cjs'),mixed=regional.assertArea(area);
  if(mixed&&(!fixedFive||national||!regional.assertEnvelope(plan)||!regional.assertEnvelope(inventory)||!regional.assertEnvelope(history)||(!options.preview&&process.env.ROUTE_LUNA_REGIONAL_AUTHORIZATION!==(regional.ROUND_AUTH[area.area_id]||regional.AUTH))))throw Error('Regional run requires explicitly authorized private fixed-five scope');
  if(national&&fixedFive)throw Error('National proportional policy is distinct from the fixed-five experiment');
  if(options.eligibilityOnly&&!national)throw Error('Eligibility-only execution requires national proportional policy');
  if(fixedFive&&plan.campaign.target_unique!==5)
    throw Error('Fixed-five EUR 1 experiment requires exactly five new places');
  if(fixedFive&&options.reusePreviouslyResearched===true)
    throw Error('Previously researched places cannot be repurchased in a NEW fixed-five campaign');
  if(options.preview){
    return {mode:'FREE_OFFLINE_PLAN_ONLY',area_id:area.area_id,
      category_gaps:curator.countByCategory(plan,inventory).map(c=>({
        key:c.key,target:c.target,registered:c.current,still_needed:c.remaining})),
      inventory_complete:inventory.complete,
      previously_researched_or_discovered:historyDb.listed(history,area.region).length,
      discovery_target:plan.campaign.discovery_target,
      budget_eur:fixedFive?1:budgetPolicy.researchEur(plan.campaign.target_unique),
      preanalysis_budget_included:false,provider_calls:0,publication_allowed:false};
  }
  // K1: reject experimental activation BEFORE a paid call or campaign write.
  const coordinatorMode=require('./lib/route-luna-coordinator-mode.cjs');
  const requestedCoordinator=coordinatorMode.requested();
  if(requestedCoordinator===true)coordinatorMode.assertLiveFixed({fixed_five_deep_research:fixedFive,research_budget_cap_cents:100,resource_policy:budgetPolicy.RESOURCE_POLICY,...(national?{national_discovery_cap_usd:0}:{}),...(fixedFive&&!national?coordinatorMode.newCampaignFields():{})});
  if(!options.paid||!process.env.OPENAI_API_KEY)
    throw Error('Paid Luna search requires --paid and OPENAI_API_KEY');
  if(fixedFive){
    const manifest=path.join(options.workdir,budgetPolicy.MANIFEST);
    if(!fs.existsSync(manifest)){
      fs.mkdirSync(options.workdir,{recursive:true});
      atomic(manifest,budgetPolicy.packageManifest(5,{
        fixed_five_eur100:true,country_code:area.country_code,resource_policy:budgetPolicy.RESOURCE_POLICY,
        // L20.3: shared factory; adaptive fields only under the explicit L20.3 authorization.
        ...coordinatorMode.newCampaignFields()}));
    }
    if(budgetPolicy.readCampaignBudget(options.workdir).policy!=='EUR100_FIXED_FIVE_DEEP_V1')
      throw Error('Fixed-five run must own an immutable EUR 1.00 manifest');
  }
  const manifest=budgetPolicy.assertGoal(options.workdir,plan.campaign.target_unique);
  coordinatorMode.assertMode(manifest,null,{execution:true});
  // L31: an atlas campaign must own its pinned photo atlas, covering every
  // campaign window, BEFORE any paid call.
  {const atlasLib=require('./lib/route-luna-photo-atlas.cjs');
   if(coordinatorMode.photoAtlas(manifest))atlasLib.installFromEnv(options.workdir);
   const atlas=atlasLib.forCampaign(options.workdir);
   if(atlas&&!atlasLib.covers(atlas,[...area.boxes,...(area.expansion_boxes||[])]))throw Error('Photo atlas does not cover the campaign area');}
  // L32: shared campaign ledger (parallel packages). Read before discovery,
  // retry an earlier unreported result first; unreachable ledger = no run.
  const ledgerBridge=coordinatorMode.sharedLedger(manifest)?require('./lib/route-luna-ledger-bridge.cjs'):null;
  let ledger=null,ledgerSnapshot=null;
  if(ledgerBridge){
    ledger=ledgerFactory?ledgerFactory(manifest):ledgerBridge.open(manifest);
    await ledgerBridge.retryPending(options.workdir,ledger);
    ledgerSnapshot=await ledgerBridge.start(options.workdir,ledger);
  }
  if(national!==(manifest.national_discovery_cap_usd!==undefined))
    throw Error('National eligibility mode must match the immutable campaign manifest');
  if(national&&!options.eligibilityOnly)budgetPolicy.nationalAllocation(options.workdir,{required:true});
  if(national&&manifest.resource_policy===budgetPolicy.RESOURCE_POLICY)require('./lib/route-luna-resource-pool.cjs').assertNationalOwner(options.workdir);
  if(!national&&!fixedFive)timeBudget.installFivePlaceDeadline(plan.campaign.target_unique);
  // Never share financial state with other campaigns, even on retry.
  fs.mkdirSync(options.workdir,{recursive:true});
  // The original queue locks its paid phase separately. Lock the discovery
  // phase too, so parallel processes cannot reserve against stale balances.
  const unlock=lock(options.workdir);
  let result;
  try{
    if(fixedFive){
      if(!timeBudget.beginFixedClock(options.workdir))timeBudget.installFivePlaceDeadline(plan.campaign.target_unique);
    }
    const metaFile=path.join(options.workdir,'luna-ai-campaign-identity.json');
    const signature=JSON.stringify({area,plan,inventory,history,fixedFive,...(national?{national:true}:{})});
    const prior=fs.existsSync(metaFile)?read(metaFile):null;
    if(prior&&prior.signature!==signature){
      const frozenFile=path.join(options.workdir,'luna-ai-candidate-pool.json');
      const discoveryFile=path.join(options.workdir,'luna-ai-discovery-checkpoint.json');
      const verdict=frozenIdentity.verify(prior.signature,signature,{
        seed:fs.existsSync(frozenFile)?read(frozenFile):null,
        checkpoint:fs.existsSync(discoveryFile)?read(discoveryFile):null});
      if(!verdict.compatible)
        throw Error('Workdir belongs to different campaign identity: '+verdict.reason);
      // Never replace the ORIGINAL signed identity or repay discovery. Log
      // that only THIS already-paid campaign's unpublished history grew.
      atomic(path.join(options.workdir,'luna-frozen-history-sync-review.json'),{
        ...verdict,schema:1,read_only_identity_validation:true,
        previously_paid_source_and_ledger_preserved:true,
        publication_allowed:false});
    }
    if(!prior)atomic(metaFile,{schema:1,signature,publication_allowed:false});
    const seeded=path.join(options.workdir,'luna-ai-candidate-pool.json');
    const clock=fixedFive?timeBudget.readFixedClock(options.workdir):null;
    if(clock?.eligible_count===0){
      if(fs.existsSync(seeded))throw Error('Invalid immutable zero fixed cohort with nonempty seed');
      // A frozen empty cohort has no further card or discovery authorization.
      require('./lib/route-luna-safe-continuation.cjs').ensureFinanciallySettled(options.workdir);
      const file=path.join(options.workdir,'luna-ai-campaign-result.json');
      const old=fs.existsSync(file)?read(file):{};
      const result={...old,stop_reason:'no_eligible_places',eligible_goal:0,requested_goal:5,
        outcome:{attempted:0,ready:0,premium_ready:0},resume_actions:[],remaining_eur:manifest.resource_policy===budgetPolicy.RESOURCE_POLICY?Number((budget.leftUsd(options.workdir)*1.2).toFixed(6)):0,
        total_reserved_eur:Number((budget.heldUsd(options.workdir)*1.2).toFixed(6)),
        proportional_budget:fixedBudgetReport(options.workdir),time_budget:timeBudget.fixedReport(options.workdir),
        publication_allowed:false};
      atomic(file,result);return result;
    }
    if(fs.existsSync(seeded)){
      const frozen=read(seeded);
      if(frozen.country_code!==area.country_code||
         frozen.area_id!==area.area_id||
         frozen.goal!==plan.campaign.target_unique||
         !Array.isArray(frozen.candidates))
        throw Error('Frozen campaign seed no longer matches saved inputs');
      // A resumed card/quality pass must NEVER repurchase place discovery.
      if(clock)timeBudget.freezeFixedClock(options.workdir,frozen.candidates.map(p=>p.candidate_ref));
      result={candidates:frozen.candidates,discovery_calls:0,
        selection:{selected:frozen.candidates,ready:true,resumed:true},
        frozen_paid_discovery_reused:true};
    }else {
      result=await discoveryFn({root:options.workdir,area,plan,inventory,history,
        includeHistoricalRecovery:!fixedFive&&options.reusePreviouslyResearched===true,
        fixedFive,nationalEligibilityOnly:national,
        continuationV2:true,imageResearchV2:true,eligibleCandidateFilter:options.eligibleCandidateFilter,
        ...(ledgerBridge?{ledgerExclude:ledgerBridge.exclusions(ledgerSnapshot)}:{})});
    }
  }finally{unlock();}
  const goal=plan.campaign.target_unique;
  const seedFile=path.join(options.workdir,'luna-ai-candidate-pool.json');
  const wasFrozenAtEntry=fs.existsSync(seedFile);
  const continuationV2=!wasFrozenAtEntry||read(seedFile).continuation_v2===true;
  const partialPreflight=fixedFive||national&&continuationV2;
  // New seeds may be REDUCED to independently eligible places. Frozen seeds
  // must never be reordered after any previous billable request.
  if(!partialPreflight&&!fs.existsSync(seedFile)&&Array.isArray(result.candidates)){
    const photoFile=path.join(options.workdir,'luna-free-image-screen.json');
    const originalFile=path.join(options.workdir,'luna-free-original-sources.json');
    if(fs.existsSync(photoFile)&&fs.existsSync(originalFile)){
      const photos=read(photoFile),sources=read(originalFile);
      if(photos.engine===imageScreen.VERSION&&sources.engine===sourceScreen.VERSION){
        const rejected=[];
        result.candidates=result.candidates.filter(p=>{
          const image=photos.entries?.[p.candidate_ref],
            original=sources.entries?.[p.candidate_ref];
          const valid=image?.source_url===p.source_url&&
            original?.source_url===p.source_url&&
            imageScreen.good(image)&&sourceScreen.verified(original);
          if(!valid)rejected.push({candidate_ref:p.candidate_ref,
            reason:'free_image_or_original_source_incomplete_not_a_paid_card'});
          return valid;
        });
        if(rejected.length)atomic(path.join(options.workdir,'luna-preflight-isolated-places.json'),{
          schema:1,excluded_only_from_new_paid_seed:rejected,
          valid_places_preserved:result.candidates.length,
          requires_independent_rights_and_original_source_evidence:true,
          publication_allowed:false});
      }
    }
  }
  // L32: reserve every selected place BEFORE the first paid research call.
  // Places another package holds or finished are dropped (partial batch).
  if(ledgerBridge&&!wasFrozenAtEntry&&result.financial_reconciliation_required!==true&&Array.isArray(result.candidates)&&result.candidates.length){
    const atlasData=require('./lib/route-luna-photo-atlas.cjs').forCampaign(options.workdir);
    const r=await ledgerBridge.reserveSelection(options.workdir,ledger,result.candidates,{holder:manifest.ledger_holder,atlas:atlasData});
    result.candidates=r.kept;
    if(r.dropped.length)result.shared_ledger_dropped=r.dropped;
  }
  if(ledgerBridge&&wasFrozenAtEntry)await ledgerBridge.confirm(options.workdir,ledger,manifest.ledger_holder);
  // Preserve the discovery checkpoint without freezing a new cohort while billing is unclear.
  if(result.financial_reconciliation_required===true){
    const stopped={...result,phase:'discovery_billing_reconciliation_required',publication_allowed:false};
    atomic(path.join(options.workdir,'luna-ai-campaign-result.json'),stopped);
    return stopped;
  }
  if(national&&options.eligibilityOnly){
    if(!Array.isArray(result.candidates))throw Error('National discovery returned no valid candidate list');
    // A time boundary is not proof of ineligibility. Resume free scouts and
    // discovery in the same package before freezing its eligible set.
    if(!wasFrozenAtEntry&&(!timeBudget.mayBeginPaid()||/time_budget/.test(result.selection_stop_reason||'')))
      return {eligibility_complete:false,eligibility_deferred:'time_budget',publication_allowed:false};
    if(!wasFrozenAtEntry){
      result.candidates=result.candidates.filter(options.eligibleCandidateFilter||(()=>true)).slice(0,goal);
      if(result.candidates.length===0){
        const empty={schema:1,eligibility_complete:true,eligible_candidate_refs:[],
          selection_stop_reason:result.selection_stop_reason||'no_eligible_places',publication_allowed:false};
        atomic(path.join(options.workdir,'luna-national-eligibility-result.json'),empty);
        if(fs.existsSync(path.join(options.workdir,'luna-ai-discovery-checkpoint.json')))
          historyDb.recordCampaign(options.workdir,area,history);
        return empty;
      }
    }
  }
  // A qualified partial batch is worth producing. Never make 4 good venues
  // wait for a fifth venue that may have no usable photographs or sources.
  // The national scheduler owns the remaining goal and may choose a new region.
  if(!Array.isArray(result.candidates)||result.candidates.length===0||
    result.candidates.length>10||(fixedFive&&result.candidates.length>goal)){
    // Do not erase prior research because an optional visitor detail or
    // other preflight material is incomplete. This offline work queue costs
    // nothing and does NOT bypass subsequent paid/final evidence gates.
    const checkpointFile=path.join(options.workdir,'luna-ai-discovery-checkpoint.json');
    // Default new-place campaigns must never silently switch to archived
    // Chiang Mai venues. Historic completion has its own opt-in path.
    const workQueue=effortSmart.buildWorkQueue({
      candidates:fs.existsSync(checkpointFile)?read(checkpointFile).found||[]:[],
      board:researchBoard.load(options.workdir),cohort:{},goal,context:manifest});
    atomic(path.join(options.workdir,'luna-effort-smart-work-queue.json'),workQueue);
    if(fixedFive&&Array.isArray(result.candidates)&&result.candidates.length===0){
      require('./lib/route-luna-safe-continuation.cjs').ensureFinanciallySettled(options.workdir);
      timeBudget.freezeFixedClock(options.workdir,[]);
    }
    const stopped={...result,candidates:undefined,
      effort_smart_work_queue_file:'luna-effort-smart-work-queue.json',
      partial_editorial_briefs_preserved:workQueue.selected_count,
      ...((fixedFive||national)&&Array.isArray(result.candidates)&&result.candidates.length===0?{stop_reason:'no_eligible_places',eligible_goal:0,requested_goal:goal,
        outcome:{attempted:0,ready:0,premium_ready:0},resume_actions:[]}:{}),
      phase:fixedFive?'fixed_five_selection_incomplete_no_replacements_or_paid_cards':
         'discovery_or_free_image_preflight_incomplete_no_place_creation',
      total_reserved_eur:Number((budget.heldUsd(options.workdir)*1.2).toFixed(6)),
      remaining_eur:fixedFive&&manifest.resource_policy!==budgetPolicy.RESOURCE_POLICY&&Array.isArray(result.candidates)&&result.candidates.length===0?0:Number((budget.leftUsd(options.workdir)*1.2).toFixed(6)),
      ...(fixedFive&&timeBudget.readFixedClock(options.workdir)?{time_budget:timeBudget.fixedReport(options.workdir),proportional_budget:fixedBudgetReport(options.workdir)}:{}),
      publication_allowed:false};
    atomic(path.join(options.workdir,'luna-ai-campaign-result.json'),stopped);
    if(fs.existsSync(path.join(options.workdir,'luna-ai-discovery-checkpoint.json')))
      historyDb.recordCampaign(options.workdir,area,history);
    return stopped;
  }
  const seed={schema:1,area_id:area.area_id,country_code:area.country_code,...regional.fields(area),
    discovery_mode:'luna_led',free_image_screen_required:!fixedFive,goal,
    ...coordinatorMode.manifestFields(manifest),
    ...(continuationV2?{continuation_v2:true}:{}),
    ...(!wasFrozenAtEntry||read(seedFile).image_research_v2===true?{image_research_v2:true}:{}),
    ...(!wasFrozenAtEntry||read(seedFile).strategy_based_research===true?{strategy_based_research:true}:{}),
    ...(national?{national_proportional_cohort:true,independent_place_budget:true}:{}),
    ...(fixedFive?{fixed_five_deep_research:true,
      ...(!wasFrozenAtEntry||read(seedFile).independent_place_budget===true?{independent_place_budget:true}:{})}:{}),
    publication_allowed:false,require_free_preflight_v2:false,
    candidates:result.candidates};
  regional.assertSeed(seed);
  require('./lib/route-luna-adaptive-images.cjs').assertPool(seed);
  if(fs.existsSync(seedFile)&&JSON.stringify(read(seedFile))!==JSON.stringify(seed))
    throw Error('Existing Luna-selected POI seed cannot be reordered on resume');
  // Fail closed on a missing / stale free photo result before even creating
  // paid card media folders. The reusable metadata avoids double requests.
  const imageReportFile=path.join(options.workdir,'luna-free-image-screen.json');
  if(!fs.existsSync(imageReportFile))throw Error('Missing free Commons image report');
  const imageReport=read(imageReportFile);
  if(imageReport.engine!==imageScreen.VERSION||
     seed.candidates.some(p=>(!partialPreflight&&!imageScreen.good(imageReport.entries?.[p.candidate_ref]))||
     imageReport.entries?.[p.candidate_ref]?.source_url!==p.source_url))
    throw Error('PAID_PREFLIGHT_BLOCK: Luna POIs lack 3 matching licensed image leads');
  const sourceFile=path.join(options.workdir,'luna-free-original-sources.json');
  if(!fs.existsSync(sourceFile))throw Error('Missing free original-venue source report');
  const sourceReport=read(sourceFile);
  if(sourceReport.engine!==sourceScreen.VERSION||
    seed.candidates.some(p=>(!partialPreflight&&!sourceScreen.verified(sourceReport.entries?.[p.candidate_ref]))||
      sourceReport.entries?.[p.candidate_ref]?.source_url!==p.source_url||
      national&&continuationV2&&sourceReport.entries?.[p.candidate_ref]?.explicit_temporary_public_closure===true))
    throw Error('PAID_PREFLIGHT_BLOCK: Luna POIs lack readable original venue pages');
  if(national&&options.eligibilityOnly){
    if(seed.candidates.length>goal||seed.candidates.some(p=>!(options.eligibleCandidateFilter||(()=>true))(p)))
      throw Error('National eligible candidate conflicts with a previously accepted identity');
    require('./lib/route-luna-paid-preflight-gate.cjs').verify(options.workdir,seed,{goal});
    atomic(seedFile,seed);
    const eligible={schema:1,eligibility_complete:true,eligible_candidate_refs:seed.candidates.map(p=>p.candidate_ref),
      selection_stop_reason:result.selection_stop_reason||'qualified_cohort_frozen',publication_allowed:false};
    atomic(path.join(options.workdir,'luna-national-eligibility-result.json'),eligible);
    historyDb.recordCampaign(options.workdir,area,history);
    return eligible;
  }
  if(!fs.existsSync(seedFile)||!coordinatorMode.replacementEnabled(manifest))atomic(seedFile,seed);
  if(fixedFive&&seed.independent_place_budget===true)
    timeBudget.freezeFixedClock(options.workdir,seed.candidates.map(p=>p.candidate_ref));
  if(coordinatorMode.replacementEnabled(manifest)){
    const release=lock(options.workdir);
    try{
      const rt=require('./lib/route-luna-adaptive-e1.cjs');rt.initialize(options.workdir);
      const state=rt.cohort(options.workdir);
      for(const e of state.view.current.filter(e=>e.origin==='original')){
        imageScreen.seedPhotoReports(options.workdir,[e.candidate],imageReport.entries,{offset:e.index-1,allowIncomplete:partialPreflight,areaId:seed.area_id});
        sourceScreen.seedOriginalSources(options.workdir,[e.candidate],sourceReport.entries,{allowIncomplete:partialPreflight});
      }
    }finally{release();}
  }else{
    imageScreen.seedPhotoReports(options.workdir,seed.candidates,imageReport.entries,
      {allowIncomplete:partialPreflight,areaId:seed.area_id});
    sourceScreen.seedOriginalSources(options.workdir,seed.candidates,sourceReport.entries,
      {allowIncomplete:partialPreflight});
  }
  if(options.reusePreviouslyResearched===true&&options.countryWorkdir&&
     options.recoveryDossiers){
    const restored=dossierRecovery.restore(options.countryWorkdir,options.workdir,
      seed.candidates,options.recoveryDossiers,area.country_code);
    if(restored.length)atomic(path.join(options.workdir,'luna-recovery-summary.json'),{
      schema:1,recovered_candidate_refs:restored,paid_research_repeated:false,
      publication_allowed:false});
  }
  // Called by the existing queue only after all pre-qualified replacements
  // are exhausted AND enough budget remains for a new card. Never invoke
  // the unbounded OSM/Wikipedia fallback in the Luna-led campaign.
  const replenish=async(_area,{known=[]}={})=>{
    const more=await discovery.run({root:options.workdir,area,plan,inventory,
      history,known,expansion:true,
      includeHistoricalRecovery:options.reusePreviouslyResearched===true});
    if(more.financial_reconciliation_required===true)
      throw Error('FINANCIAL_STATE_UNSAFE: unresolved discovery billing');
    const newPlaces=(more.available_new_candidates||[]).filter(p=>
      !known.some(k=>curator.looksDuplicate(k,p)));
    if(!newPlaces.length)return [];
    const updatedPhotos=read(imageReportFile);
    const updatedSources=read(sourceFile);
    // One weak replacement must not invalidate other ready replacements.
    const eligible=newPlaces.filter(p=>
      imageScreen.good(updatedPhotos.entries?.[p.candidate_ref])&&
      sourceScreen.verified(updatedSources.entries?.[p.candidate_ref])&&
      updatedPhotos.entries[p.candidate_ref].source_url===p.source_url&&
      updatedSources.entries[p.candidate_ref].source_url===p.source_url);
    if(!eligible.length)return [];
    imageScreen.seedPhotoReports(options.workdir,eligible,updatedPhotos.entries,
      {offset:known.length,areaId:seed.area_id});
    sourceScreen.seedOriginalSources(options.workdir,eligible,updatedSources.entries);
    return eligible;
  };
  // Before ANY historic last premium revision, first search for newer
  // ORIGINAL venue pages using only free GETs. No historical source, model
  // response, paid receipt, frozen ordering or image-license record is changed.
  if(!coordinatorMode.replacementEnabled(manifest)&&wasFrozenAtEntry&&(!fixedFive||!timeBudget.readFixedClock(options.workdir)||timeBudget.mayBeginPaid())&&
    fs.existsSync(path.join(options.workdir,'luna-dynamic-candidate-queue.json'))){
    const freeRefresh=require('./lib/route-luna-frozen-free-source-refresh.cjs');
    const preflight=await freeRefresh.refresh(options.workdir);
    // A single unavailable original page must not halt unrelated venues.
    // Completed per-place supplements are consumed by sourceReport; failed
    // supplements remain pending without authorizing unsupported claims.
    if(!preflight.ready_for_quality_revision)atomic(path.join(options.workdir,
      'luna-frozen-free-refresh-pending.json'),{schema:1,
      candidate_refs:preflight.candidates_needing_free_retry,
      other_places_continue:true,publication_allowed:false});
  }
  const ledgerBeat=ledgerBridge?ledgerBridge.heartbeats(ledger,Object.values(ledgerBridge.reservations(options.workdir)?.keys||{}),manifest.ledger_holder):null;
  let final;
  try{
  final=await queueFn({poolFile:seedFile,areaFile:options.areaFile,
    workdir:options.workdir},{discoverFn:(fixedFive||national)?async()=>{
      throw Error('FIXED_FIVE_NO_REPLACEMENT_DISCOVERY');
    }:replenish});
  }finally{if(ledgerBeat)ledgerBeat.stop();}
  // Preserve incomplete text drafts, image search methods and original source
  // evidence as a research DOSSIER, not as a silently discarded failure.
  const adaptiveReportEnabled=coordinatorMode.replacementEnabled(manifest),reportRelease=adaptiveReportEnabled?lock(options.workdir):null;
  try{
  const audit=adaptiveReportEnabled?require('./lib/route-luna-adaptive-report.cjs').write(options.workdir):null;
  if(audit&&audit.registry_head_sha256!==final.adaptive_campaign_audit?.registry_head_sha256)throw Error('FINANCIAL_STATE_UNSAFE: final report registry head changed');
  const queueFile=path.join(options.workdir,'luna-dynamic-candidate-queue.json');
  const researchedCandidates=adaptiveReportEnabled?require('./lib/route-luna-admitted-candidates.cjs').load(options.workdir,{expectedHead:audit.registry_head_sha256}).entries.map(e=>e.candidate):fs.existsSync(queueFile)?
    read(queueFile).candidates||seed.candidates:seed.candidates;
  const cardRows={};
  for(let i=0;i<researchedCandidates.length;i++){
    const filename=path.join(options.workdir,'places',
      String(i+1).padStart(3,'0'),'place-result.json');
    if(fs.existsSync(filename)){
      const row=read(filename);
      if(row.place_ref===researchedCandidates[i].candidate_ref)
        cardRows[row.place_ref]=row;
    }
  }
  const updatedBoard=researchBoard.snapshot(options.workdir,
    researchedCandidates,{
      images:read(imageReportFile).entries,
      sources:read(sourceFile).entries,cards:cardRows});
  const researchMetrics=researchBoard.saveMetrics(options.workdir,
    updatedBoard,budget.heldUsd(options.workdir)*1.2);
  // Suggest entries for the shared 500-place register. Never change the
  // catalog, publish or pretend this incomplete inventory is comprehensive.
  const exportFile=path.join(options.workdir,'route-ready-cards.json');
  const cards=(!audit||audit.export.matches_current_proofs)&&fs.existsSync(exportFile)?read(exportFile).cards||[]:[];
  const additions=cards.filter(c=>c.category?.primary&&c.place_ref)
    .map(c=>({name:c.title,region:c.geography?.region||area.region,
      primary_category:c.category.primary,status:'draft',
      candidate_ref:c.place_ref,latitude:c.geography.latitude,
      longitude:c.geography.longitude,
      visitor_entrance_verified:false}));
  atomic(path.join(options.workdir,'luna-inventory-update-proposal.json'),{
    schema:1,country_code:area.country_code,source_campaign:area.area_id,
    inventory_complete:inventory.complete,
    proposed_additions:additions,auto_merged_into_repo:false,
    published:false,publication_allowed:false});
  const report={schema:1,engine:'ROUTE-Luna-led-category-balanced-five-v1',
    area_id:area.area_id,discovery:{attempts:result.discovery_calls,
      accepted_prospects:result.accepted_prospects,
      photo_screened_candidates:result.free_photo_screen?.checked||0,
      photo_promising_candidates:result.free_photo_screen?.metadata_promising||0,
      original_source_promising_candidates:result.free_source_screen?.named_original_sources||0,
      prior_researched_candidates_excluded:historyDb.listed(history,mixed?null:area.region).length,
      qualified_cited_candidates:result.selection,
      inventory_was_complete:inventory.complete},
    outcome:final.counts,stop_reason:final.stop_reason,
    ...(audit?{adaptive_campaign_audit:audit,adaptive_current_premium_count:audit.counts.confirmed_current_premium,adaptive_requested_goal_met:audit.counts.goal_met,evidence_consistency:require('./lib/route-luna-evidence-consistency.cjs').compare(final,audit)}:{}),
    research_progress:researchMetrics,
    incomplete_dossiers_preserved:researchMetrics.incomplete_drafts_saved,
    proposed_inventory_additions:additions.length,
    quality_phase:final.quality_phase||null,
    ...(final.coordinated_continuation?{coordinated_continuation:final.coordinated_continuation}:{}),
    ...(final.resource_pool?{resource_pool:{...final.resource_pool,cards:final.resource_pool.cards.filter(c=>c.package_id===final.resource_pool.package_id)},resource_transfer_attempts:final.resource_transfer_attempts||[]}:{}),
    ...(seed.strategy_based_research===true?{resume_actions:final.resume_actions||[],
      ...(final.cohort_outcomes?{cohort_outcomes:final.cohort_outcomes,eligible_goal:final.eligible_goal,
        requested_goal:final.requested_goal,outcome_counts:final.outcome_counts,
        all_eligible_premium:final.all_eligible_premium,requested_goal_met:final.requested_goal_met,
        private_draft_storage:final.private_draft_storage}:{} )}:{}),
    reserved_or_estimated_eur:Number((budget.heldUsd(options.workdir)*1.2).toFixed(6)),
    remaining_eur:Number((budget.leftUsd(options.workdir)*1.2).toFixed(6)),
    ...(fixedFive&&timeBudget.readFixedClock(options.workdir)?{time_budget:timeBudget.fixedReport(options.workdir),proportional_budget:fixedBudgetReport(options.workdir)}:{}),
    category_targets:curator.countByCategory(plan,inventory).map(c=>({
      key:c.key,target:c.target,existing:c.current,remaining:c.remaining})),
    public_release_performed:false,publication_allowed:false};
  // L32: report every researched place (premium / rejected with blocker and
  // cost) and the rest of the package spend to the shared ledger.
  if(ledgerBridge){
    const atlasData=require('./lib/route-luna-photo-atlas.cjs').forCampaign(options.workdir);
    const rows=ledgerBridge.outcomes(options.workdir,researchedCandidates,ledgerBridge.reservations(options.workdir)?.keys||{},atlasData);
    const sent=await ledgerBridge.report(options.workdir,ledger,{holder:manifest.ledger_holder,rows,packageSpendEur:report.reserved_or_estimated_eur});
    report.shared_ledger={campaign_id:manifest.ledger_campaign_id,holder:manifest.ledger_holder,reported:sent.reported.length,
      pending:sent.pending.length,heartbeat_failures:ledgerBeat?ledgerBeat.failures.length:0};
  }
  atomic(path.join(options.workdir,'luna-ai-campaign-result.json'),report);
  historyDb.recordCampaign(options.workdir,area,history);
  return report;
  }finally{if(reportRelease)reportRelease();}
}
async function main(args){
  const options=opts(args);
  const report=await run(options);
  console.log(JSON.stringify(report,null,2));
  // Partial/zero-result batches are valid, checkpointed research outcomes;
  // only an exception (e.g. ambiguous billing) sets a failing process exit.
  // Otherwise a national workflow would skip all subsequent regional work.
}
module.exports={opts,inputs,run,main};
if(require.main===module)main(process.argv.slice(2)).catch(e=>{
  console.error(e);process.exitCode=1;
});

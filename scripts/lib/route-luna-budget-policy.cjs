'use strict';
// Versioned ROUTE Luna budget contract. Amounts are integer cents.
const fs=require('node:fs'),path=require('node:path');
const EUR_PER_USD=1.2;
const CENTS_PER_PLACE=10;
// Country research aims for EUR 0.10/place; EUR 0.13/place is the
// explicitly allowed absolute ceiling, not a promise of 100% yield.
const HARD_CENTS_PER_PLACE=13;
const PLACES_PER_REFERENCE_BATCH=5;
const REFERENCE_BATCH_CENTS=50;
const PREANALYSIS_COUNTRY_CENTS=200;
const MANIFEST='luna-campaign-budget.json';
const NATIONAL_ALLOCATION='luna-national-eligible-cohort.json';
const RESOURCE_POLICY='LUNA_ORIGINAL_AUTHORIZATION_SHARED_V1';
const MICRO=1000000;
const usdMicros=eur=>Math.floor(eur/EUR_PER_USD*MICRO+1e-8);
const measuredMicros=usd=>Math.round(usd*MICRO);
function centsForPlaces(n){
  if(!Number.isSafeInteger(n)||n<1||n>50000)
    throw Error('Requested number of places must be 1..50000');
  return n*CENTS_PER_PLACE;
}
function eur(cents){
  if(!Number.isSafeInteger(cents)||cents<0)throw Error('Invalid EUR cents');
  return Number((cents/100).toFixed(2));
}
function researchEur(count){return eur(centsForPlaces(count));}
function hardResearchEur(count){
  if(!Number.isSafeInteger(count)||count<1||count>50000)
    throw Error('Requested number of places must be 1..50000');
  return eur(count*HARD_CENTS_PER_PLACE);
}
function preanalysisEur(){return eur(PREANALYSIS_COUNTRY_CENTS);}
function packageManifest(goal,context={}){
  if(!Number.isSafeInteger(goal)||goal<1||goal>5)
    throw Error('A Luna execution package must contain 1..5 cards');
  const fixed=context.fixed_five_eur100===true;
  if(fixed&&(goal!==5||context.country_hard_ceiling||context.shared_credit_cents))
    throw Error('Fixed-five experiment requires five places and exactly EUR 1.00 shared cap');
  const national=context.national_discovery_cap_usd;
  if(national!==undefined&&(!Number.isFinite(national)||national<0||
     national>researchEur(goal)/EUR_PER_USD+1e-9||fixed||
     context.country_hard_ceiling||context.shared_credit_cents||
     !context.package_id||!context.country_code))
    throw Error('Invalid national eligibility discovery allowance');
  const bonus=context.shared_credit_cents??0;
  if(!Number.isSafeInteger(bonus)||bonus<0||bonus>goal*CENTS_PER_PLACE)
    throw Error('Shared savings must be earned whole cents, capped at 10 cents per card');
  if(bonus&&context.country_hard_ceiling)
    throw Error('Cannot mix old proportional hard ceiling with earned shared savings');
  const enhanced=context?.country_hard_ceiling===true;
  const cappedCents=fixed?100:goal*(enhanced?HARD_CENTS_PER_PLACE:CENTS_PER_PLACE)+bonus;
  const cap=eur(cappedCents);
  return {schema:1,policy:fixed?'EUR100_FIXED_FIVE_DEEP_V1':bonus?'EUR010_EARNED_SAVINGS_V3':
    enhanced?'EUR013_PER_REQUESTED_PLACE_V2':'EUR010_PER_REQUESTED_PLACE_V1',
    currency:'EUR',goal,price_per_place_eur:fixed?0.20:0.10,
    research_budget_target_eur:fixed?1.00:researchEur(goal),
    research_budget_cap_eur:cap,research_budget_cap_cents:cappedCents,
    shared_credit_cents:bonus,
    reference_five_place_budget_eur:fixed?1.00:0.50,
    ...(fixed?{fixed_five_deep_research:true,discovery_ceiling_eur:0.15}:{}),
    ...(context.resource_policy===RESOURCE_POLICY?{resource_policy:RESOURCE_POLICY}:{}),
    ...require('./route-luna-coordinator-mode.cjs').manifestFields(context),
    preanalysis_included:false,publication_allowed:false,
    ...(national!==undefined?{national_discovery_cap_usd:national}:{}),
    ...(context?.country_code?{country_code:context.country_code}:{}),
    ...(context?.package_id?{package_id:context.package_id}:{})};
}
function readCampaignBudget(root){
  const file=path.join(root,MANIFEST);
  if(!fs.existsSync(file)){
    // Historical five-card ledgers are still valid and capped at EUR 0.50.
    return {...packageManifest(5),origin:'legacy_five_card_compatibility'};
  }
  const data=JSON.parse(fs.readFileSync(file,'utf8'));
  const enhanced=data?.policy==='EUR013_PER_REQUESTED_PLACE_V2';
  const fixed=data?.policy==='EUR100_FIXED_FIVE_DEEP_V1';
  const shared=data?.policy==='EUR010_EARNED_SAVINGS_V3';
  const validGoal=Number.isInteger(data?.goal)&&data.goal>=1&&data.goal<=5;
  const bonus=data?.shared_credit_cents??0;
  const validBonus=Number.isSafeInteger(bonus)&&bonus>=0&&
    validGoal&&bonus<=data.goal*CENTS_PER_PLACE&&
    (!shared||bonus>0);
  const expected=validGoal?(fixed?100:
    data.goal*(enhanced?HARD_CENTS_PER_PLACE:CENTS_PER_PLACE)+
    (shared?bonus:0)):null;
  if(data?.schema!==1||(!fixed&&!enhanced&&!shared&&data.policy!=='EUR010_PER_REQUESTED_PLACE_V1')||
     (fixed&&(data.goal!==5||data.fixed_five_deep_research!==true||
       data.discovery_ceiling_eur!==0.15||data.research_budget_target_eur!==1.00))||
    (data.resource_policy!==undefined&&(data.resource_policy!==RESOURCE_POLICY||!fixed&&data.national_discovery_cap_usd===undefined))||
    data.currency!=='EUR'||data.publication_allowed!==false||
    !validGoal||!validBonus||(!shared&&bonus!==0)||
    data.research_budget_cap_cents!==expected||
    data.research_budget_cap_eur!==eur(expected))
    throw Error('Invalid immutable Luna campaign budget manifest');
  if(data.national_discovery_cap_usd!==undefined&&
     (data.policy!=='EUR010_PER_REQUESTED_PLACE_V1'||!data.package_id||!data.country_code||
      !Number.isFinite(data.national_discovery_cap_usd)||data.national_discovery_cap_usd<0||
      data.national_discovery_cap_usd>data.research_budget_cap_eur/EUR_PER_USD+1e-9))
    throw Error('Invalid immutable national discovery allowance');
  const mode=require('./route-luna-coordinator-mode.cjs');
  mode.manifestFields(data);
  return data;
}
function assertGoal(root,goal){
  if(!Number.isInteger(goal)||goal<1||goal>5)
    throw Error('Card campaigns only execute 1..5 places per package');
  const budget=readCampaignBudget(root);
  if(budget.goal!==goal)throw Error('Campaign budget and card goal mismatch');
  return budget;
}
function proportionalCap(manifest,eligible){
  if(!Number.isSafeInteger(eligible)||eligible<0||eligible>manifest.goal)throw Error('Invalid eligible cohort size');
  return eur(Math.floor(manifest.research_budget_cap_cents*eligible/manifest.goal));
}
function independentCohort(root){
  const file=path.join(root,'luna-ai-candidate-pool.json');
  if(!fs.existsSync(file)){
    const clock=require('./route-luna-time-budget.cjs').readFixedClock(root);
    if(clock?.eligible_count===0){
      const manifest=readCampaignBudget(root);
      if(manifest.fixed_five_deep_research!==true)throw Error('Invalid immutable zero fixed cohort');
      return {count:0,cap_eur:manifest.resource_policy===RESOURCE_POLICY?manifest.research_budget_cap_eur:0,per_place_eur:manifest.research_budget_cap_eur/manifest.goal};
    }
    return null;
  }
  const seed=JSON.parse(fs.readFileSync(file,'utf8'));
  if(seed.independent_place_budget!==true||seed.national_proportional_cohort===true)return null;
  const manifest=readCampaignBudget(root);
  if(seed.fixed_five_deep_research!==true||manifest.fixed_five_deep_research!==true||
    seed.goal!==manifest.goal||seed.publication_allowed!==false||!Array.isArray(seed.candidates)||
    seed.candidates.length<1||seed.candidates.length>manifest.goal||
    new Set(seed.candidates.map(x=>x.candidate_ref)).size!==seed.candidates.length)
    throw Error('Invalid immutable independent cohort');
  const clock=require('./route-luna-time-budget.cjs').readFixedClock(root);
  if(clock&&clock.eligible_count!==null&&JSON.stringify(clock.candidate_refs)!==JSON.stringify(seed.candidates.map(p=>p.candidate_ref)))
    throw Error('Invalid immutable fixed cohort budget/time identity');
  return {count:seed.candidates.length,cap_eur:manifest.resource_policy===RESOURCE_POLICY?manifest.research_budget_cap_eur:proportionalCap(manifest,seed.candidates.length),
    per_place_eur:manifest.research_budget_cap_eur/manifest.goal};
}
// Country eligibility is a two-stage contract. Discovery charges from ALL
// original packages, including zero-yield packages, are deducted once before
// equal independent per-place card allowances are fixed. The established
// national 10-cent target and 13-cent all-in ceiling are not raised.
function nationalDiscoveryCapUsd(goal,requested,authorizedResearchEur){
  centsForPlaces(requested);
  if(!Number.isSafeInteger(goal)||goal<1||goal>5||goal>requested||
     !Number.isFinite(authorizedResearchEur)||authorizedResearchEur<0)
    throw Error('Invalid national discovery calculation');
  // Existing fixed-five discovery allocation is EUR 0.15 / five requested.
  // No extra discovery allowance is added to the approved national budget.
  return usdMicros(Math.min(0.03*goal,authorizedResearchEur*goal/requested,
    researchEur(goal)))/MICRO;
}
function allocateNational({requested,country_code,plan_identity_sha256,
  authorized_research_eur,preparation_eur=0,packages,resource_policy}){
  centsForPlaces(requested);
  if((resource_policy!==undefined&&resource_policy!==RESOURCE_POLICY)||! /^[A-Z]{2}$/u.test(country_code||'')||
     !/^[a-f0-9]{64}$/u.test(plan_identity_sha256||'')||
     !Number.isFinite(authorized_research_eur)||authorized_research_eur<=0||
     !Number.isFinite(preparation_eur)||preparation_eur<0||
     authorized_research_eur+preparation_eur>hardResearchEur(requested)+1e-8||
     !Array.isArray(packages)||!packages.length)
    throw Error('Invalid national eligibility inputs');
  const ids=new Set(),refs=new Set();
  let planned=0,spent=0;
  const rows=packages.map(p=>{
    if(!/^[a-z0-9][a-z0-9_-]{0,110}$/u.test(p?.package_id||'')||ids.has(p.package_id)||
       !Number.isSafeInteger(p.goal)||p.goal<1||p.goal>5||
       !Array.isArray(p.candidate_refs)||p.candidate_refs.length>p.goal||
       !Number.isFinite(p.discovery_usd)||p.discovery_usd<0||
       measuredMicros(p.discovery_usd)>usdMicros(nationalDiscoveryCapUsd(p.goal,requested,authorized_research_eur)*EUR_PER_USD))
      throw Error('Invalid national eligibility package');
    ids.add(p.package_id);planned+=p.goal;
    for(const ref of p.candidate_refs){
      if(typeof ref!=='string'||!ref||refs.has(ref))throw Error('Duplicate or invalid national eligible candidate');
      refs.add(ref);
    }
    const discovery=measuredMicros(p.discovery_usd);spent+=discovery;
    return {package_id:p.package_id,goal:p.goal,candidate_refs:[...p.candidate_refs],
      discovery_usd:discovery/MICRO};
  });
  if(planned!==requested)throw Error('National eligibility must cover every original package');
  const eligible=refs.size;
  const shared=resource_policy===RESOURCE_POLICY;
  // R3: eligibility changes output count, not the original authorized ceiling.
  const target=(shared?requested:eligible)*CENTS_PER_PLACE/100;
  const hard=Math.max(0,(shared?requested:eligible)*HARD_CENTS_PER_PLACE/100-preparation_eur);
  const proportion=shared?authorized_research_eur:authorized_research_eur*eligible/requested;
  const cap=usdMicros(Math.min(target,hard,proportion));
  const work=eligible?Math.floor(Math.max(0,cap-spent)/eligible):0;
  return {schema:1,policy:'NATIONAL_ELIGIBILITY_INDEPENDENT_V1',
    ...(shared?{resource_policy:RESOURCE_POLICY}:{}),
    country_code,plan_identity_sha256,requested,eligible,
    authorized_research_eur,preparation_eur,
    original_target_eur:researchEur(requested),
    adjusted_target_eur:target,adjusted_hard_research_ceiling_eur:hard,
    adjusted_authorized_ceiling_eur:proportion,
    effective_research_cap_usd:cap/MICRO,
    discovery_spent_usd:spent/MICRO,
    discovery_already_exceeds_adjusted_cap:spent>cap,
    work_usd_per_card:work/MICRO,
    unallocated_rounding_usd:Math.max(0,cap-spent-work*eligible)/MICRO,
    packages:rows.map(p=>({...p,package_cap_usd:
      (measuredMicros(p.discovery_usd)+p.candidate_refs.length*work)/MICRO})),
    publication_allowed:false};
}
function nationalAllocation(root,{required=false}={}){
  const manifest=readCampaignBudget(root);
  if(manifest.national_discovery_cap_usd===undefined)return null;
  if(path.basename(path.dirname(path.resolve(root)))!=='packages'||
     path.basename(root)!==manifest.package_id)
    throw Error('Invalid national eligibility package path');
  const orderRoot=path.resolve(root,'..','..');
  const file=path.join(orderRoot,NATIONAL_ALLOCATION);
  if(!fs.existsSync(file)){
    if(required)throw Error('National eligibility must be frozen before paid card work');
    return null;
  }
  const order=JSON.parse(fs.readFileSync(file,'utf8'));
  const expected=allocateNational(order);
  if(JSON.stringify(order)!==JSON.stringify(expected)||order.country_code!==manifest.country_code||order.resource_policy!==manifest.resource_policy)
    throw Error('Invalid immutable national eligibility allocation');
  const state=JSON.parse(fs.readFileSync(path.join(orderRoot,'country-execution-state.json'),'utf8'));
  if(state.plan_identity_sha256!==order.plan_identity_sha256||
     state.proportional_eligibility?.authorized_research_eur!==order.authorized_research_eur||
     state.proportional_eligibility?.resource_policy!==order.resource_policy||
     state.proportional_eligibility?.phase!=='cards'&&state.proportional_eligibility?.phase!=='finished')
    throw Error('National eligibility allocation belongs to a different order or phase');
  const row=order.packages.find(p=>p.package_id===manifest.package_id);
  if(!row||row.goal!==manifest.goal)throw Error('National allocation missing package');
  const seedFile=path.join(root,'luna-ai-candidate-pool.json');
  if(row.candidate_refs.length){
    const seed=JSON.parse(fs.readFileSync(seedFile,'utf8'));
    if(seed.national_proportional_cohort!==true||seed.independent_place_budget!==true||
       seed.goal!==manifest.goal||
       JSON.stringify(seed.candidates.map(p=>p.candidate_ref))!==JSON.stringify(row.candidate_refs))
      throw Error('National eligible cohort identity changed');
  }
  return {...row,work_usd_per_card:order.work_usd_per_card,
    ...(order.resource_policy===RESOURCE_POLICY?{resource_policy:RESOURCE_POLICY,order_root:orderRoot}:{}),
    discovery_already_exceeds_adjusted_cap:order.discovery_already_exceeds_adjusted_cap};
}
function effectiveCapEur(root){
  const manifest=readCampaignBudget(root);
  if(manifest.national_discovery_cap_usd!==undefined)
    return Number((usdCap(root)*EUR_PER_USD).toFixed(6));
  return independentCohort(root)?.cap_eur??manifest.research_budget_cap_eur;
}
function usdCap(root){
  const manifest=readCampaignBudget(root);
  if(manifest.national_discovery_cap_usd!==undefined){
    const allocation=nationalAllocation(root);
    if(allocation?.resource_policy===RESOURCE_POLICY)
      return require('./route-luna-resource-pool.cjs').snapshot(root).package_cap_usd;
    return allocation?.package_cap_usd??manifest.national_discovery_cap_usd;
  }
  return Math.floor(effectiveCapEur(root)/EUR_PER_USD*1e6)/1e6;
}
function plannedBudget(placeCount,{countryPreanalysisAlreadySaved=false}={}){
  const research=researchEur(placeCount);
  const prep=countryPreanalysisAlreadySaved?0:preanalysisEur();
  return {schema:1,pricing:'EUR010_PER_PLACE_SEPARATE_COUNTRY_PREANALYSIS',
    requested_places:placeCount,
    cards_research_budget_eur:research,
    cards_research_budget_cents:centsForPlaces(placeCount),
    reference_five_cards_eur:0.50,
    hard_research_budget_ceiling_eur:hardResearchEur(placeCount),
    hard_research_budget_ceiling_cents:placeCount*HARD_CENTS_PER_PLACE,
    preparation_ceiling_eur:preanalysisEur(),
    preparation_budget_due_eur:prep,
    preanalysis_already_reusable:Boolean(countryPreanalysisAlreadySaved),
    total_budget_ceiling_eur:Number((research+prep).toFixed(2)),
    preparation_billable_without_separate_approval:false,
    card_research_billable_without_separate_approval:false};
}
module.exports={EUR_PER_USD,CENTS_PER_PLACE,HARD_CENTS_PER_PLACE,
  hardResearchEur,PLACES_PER_REFERENCE_BATCH,
  REFERENCE_BATCH_CENTS,PREANALYSIS_COUNTRY_CENTS,MANIFEST,
  centsForPlaces,eur,researchEur,preanalysisEur,packageManifest,
  readCampaignBudget,assertGoal,proportionalCap,independentCohort,effectiveCapEur,usdCap,plannedBudget,
  RESOURCE_POLICY,NATIONAL_ALLOCATION,nationalDiscoveryCapUsd,allocateNational,nationalAllocation};

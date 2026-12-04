'use strict';
// R1/R3: a common cap with a protected first chance for each frozen card.
// No shadow spending ledger: real cost and reserved charge entries are the
// sole monetary authority. A release certificate records only a scheduling
// decision, never a payment or publication grant.
const fs=require('node:fs'),path=require('node:path');
const {read,atomic}=require('../route-area-review.cjs');
const policy=require('./route-luna-budget-policy.cjs');
const FILE='luna-resource-release.json',MICRO=1000000;
const units=n=>{
 if(!Number.isFinite(n)||n<0||!Number.isSafeInteger(Math.round(n*MICRO)))
   throw Error('FINANCIAL_STATE_UNSAFE invalid resource amount');
 return Math.round(n*MICRO);
},usd=n=>n/MICRO;
const cardDir=(folder,index)=>path.join(folder,'places',String(index).padStart(3,'0'));
function assertNationalOwner(root){
 const manifest=policy.readCampaignBudget(root);
 if(manifest.resource_policy!==policy.RESOURCE_POLICY||manifest.national_discovery_cap_usd===undefined)return;
 const orderRoot=path.resolve(root,'..','..');
 let owner;
 try{owner=read(path.join(orderRoot,'.review.lock'));}catch{}
 if(owner?.schema!==2||owner.pid!==process.pid||owner.hostname!==require('node:os').hostname()||!owner.token)
   throw Error('FINANCIAL_STATE_UNSAFE national shared resources require the exclusive country executor lock');
 require('./route-luna-safe-continuation.cjs').ensureFinanciallySettled(orderRoot);
}
function snapshot(root){
 const manifest=policy.readCampaignBudget(root);
 if(manifest.resource_policy!==policy.RESOURCE_POLICY)throw Error('Resource pool requires original authorization policy');
 if(require('./route-luna-coordinator-mode.cjs').replacementEnabled(manifest)&&fs.existsSync(path.join(root,require('./route-luna-replacement-transaction.cjs').FILE))){
  const view=require('./route-luna-admitted-candidates.cjs').load(root);
  if(view.admissions)return require('./route-luna-adaptive-e1.cjs').resourceSnapshot(root);
 }
 const core=require('../route-luna-five-sequential.cjs');
 let cap,base,packages,packageId,discovery=0,spent=0;
 if(manifest.national_discovery_cap_usd!==undefined){
  const allocation=policy.nationalAllocation(root,{required:true});
  const order=read(path.join(allocation.order_root,policy.NATIONAL_ALLOCATION));
  cap=units(order.effective_research_cap_usd);base=units(order.work_usd_per_card);
  packageId=manifest.package_id;
  packages=order.packages.map(p=>({id:p.package_id,folder:path.join(allocation.order_root,'packages',p.package_id),refs:p.candidate_refs,discovery:p.discovery_usd}));
  const known=new Set(packages.map(p=>p.id));
  for(const item of fs.readdirSync(path.join(allocation.order_root,'packages'),{withFileTypes:true}))
    if(item.isDirectory()&&!known.has(item.name))throw Error('FINANCIAL_STATE_UNSAFE unexpected package outside frozen cohort');
 }else{
  const c=policy.independentCohort(root);
  cap=Math.floor(manifest.research_budget_cap_eur/policy.EUR_PER_USD*MICRO);
  const refs=c?.count?read(path.join(root,'luna-ai-candidate-pool.json')).candidates.map(p=>p.candidate_ref):[];
  const time=require('./route-luna-time-budget.cjs'),clock=time.readFixedClock(root);
  if(refs.length&&(!clock||clock.eligible_count===null))
    throw Error('FINANCIAL_STATE_UNSAFE resource cohort not frozen');
  const actual=time.verifyFrozenDebit(root,clock)?.held_usd??core.heldForPlace(path.join(root,'places','_discovery'));
  base=refs.length?Math.floor(Math.max(0,cap-units(actual))/refs.length):0;
  packageId='fixed';packages=[{id:packageId,folder:root,refs,discovery:actual}];
 }
 const cards=[],byPackage=new Map();
 for(const p of packages){
  if(manifest.national_discovery_cap_usd!==undefined){
    const local=policy.readCampaignBudget(p.folder);
    if(local.resource_policy!==policy.RESOURCE_POLICY||local.package_id!==p.id||
       local.country_code!==manifest.country_code)
      throw Error('FINANCIAL_STATE_UNSAFE national resource package identity mismatch');
    if(p.refs.length){
      const seed=read(path.join(p.folder,'luna-ai-candidate-pool.json'));
      if(seed?.national_proportional_cohort!==true||seed.independent_place_budget!==true||
         JSON.stringify(seed.candidates?.map(x=>x.candidate_ref))!==JSON.stringify(p.refs))
        throw Error('FINANCIAL_STATE_UNSAFE national resource cohort identity mismatch');
    }
  }
  const actual=units(core.heldForPlace(path.join(p.folder,'places','_discovery')));
  const refillAllowed=p.id==='fixed'&&require('./route-luna-coordinator-mode.cjs').scaleResilience(manifest);
  if(actual!==units(p.discovery)&&(!refillAllowed||actual<units(p.discovery)))throw Error('FINANCIAL_STATE_UNSAFE discovery changed after frozen resource allocation');
  discovery+=actual;
  const total=units(core.heldUsd(p.folder));spent+=total;byPackage.set(p.id,total);
  let counted=actual;
  const improvements=require('./route-luna-r7-improvements.cjs');
  const early=improvements.enabled(manifest)&&manifest.national_discovery_cap_usd===undefined;
  const seed=early&&p.refs.length?read(path.join(p.folder,'luna-ai-candidate-pool.json')):null;
  const allStarted=early&&p.refs.every((_,i)=>fs.existsSync(path.join(cardDir(p.folder,i+1),'place-result.json')));
  for(let i=0;i<p.refs.length;i++){
    const dir=cardDir(p.folder,i+1),held=units(core.heldForPlace(dir));counted+=held;
    const filename=path.join(dir,FILE);
    let release=null;
    if(fs.existsSync(filename)){
      try{release=read(filename);}catch{throw Error('FINANCIAL_STATE_UNSAFE unreadable resource release certificate');}
      if(release?.schema!==1||release.resource_policy!==policy.RESOURCE_POLICY||
         release.candidate_ref!==p.refs[i]||release.publication_allowed!==false||
         release.base_usd!==usd(base)||!['premium_complete','terminal_incomplete'].includes(release.reason)||
         typeof release.evidence_signature!=='string'||!release.evidence_signature||
         !Number.isFinite(release.held_usd_at_release)||release.held_usd_at_release<0||
         units(release.held_usd_at_release)>held)
        throw Error('FINANCIAL_STATE_UNSAFE invalid resource release certificate');
    }
    const originalProtection=release?0:Math.max(0,base-held);
    let protection=originalProtection;
    if(allStarted&&!release&&originalProtection>0){
      const rowFile=path.join(dir,'place-result.json'),stateFile=path.join(dir,'luna-completion-state.json');
      if(fs.existsSync(stateFile))protection=improvements.reducedProtection(dir,seed.candidates[i],read(rowFile),read(stateFile),originalProtection);
    }
    cards.push({package_id:p.id,index:i+1,candidate_ref:p.refs[i],held_usd:usd(held),
      base_usd:usd(base),protected_usd:usd(protection),...(early?{temporary_shared_protection_usd:usd(originalProtection-protection)}:{}),
      released:release?.reason||null});
  }
  if(counted!==total)throw Error('FINANCIAL_STATE_UNSAFE unexpected place charges outside frozen resource cohort');
 }
 if(spent>cap)throw Error('FINANCIAL_STATE_UNSAFE original research ceiling exceeded');
 const remaining=cap-spent,protectedTotal=cards.reduce((n,c)=>n+units(c.protected_usd),0);
 const profiled=require('./route-luna-site-policy.cjs').visitorProfileEnabled(manifest);
 for(const c of cards){
   c.available_usd=usd(Math.max(0,Math.min(remaining,remaining-(protectedTotal-units(c.protected_usd)))));
   // Released allocation is still visible for read-only exhaustion/transfer
   // diagnostics, never a new spending entitlement for the old candidate.
   if(profiled)c.new_charge_available_usd=c.released?0:c.available_usd;
 }
 const outside=cards.filter(c=>c.package_id!==packageId).reduce((n,c)=>n+units(c.protected_usd),0);
 const local=byPackage.get(packageId)||0;
 return {resource_policy:policy.RESOURCE_POLICY,package_id:packageId,original_cap_usd:usd(cap),
  total_held_usd:usd(spent),discovery_held_usd:usd(discovery),remaining_usd:usd(remaining),
  protected_usd:usd(protectedTotal),shared_available_usd:usd(Math.max(0,remaining-protectedTotal)),
  package_cap_usd:usd(local+Math.max(0,remaining-outside)),cards,publication_allowed:false};
}
// L20.2h: separate positive completion from a scheduling pause. This
// is an extra guard, not a substitute for any existing release check.
function releaseDiagnosisAllows(reason,potential,{firstChance=false,remainingMs=null,signature=null,terminalVerdict=null}={}){
 if(potential?.policy!=='LUNA_RESEARCH_POTENTIAL_V1'||potential.channels?.billing?.blocked||
    potential.execution_state==='billing_reconciliation'||potential.pending_checkpoint||
    potential.has_concrete_work||!Array.isArray(potential.actions)||potential.actions.length)return false;
 if(reason==='premium_complete')return potential.machine_ready===true&&potential.editorial_approved===true;
 if(reason!=='terminal_incomplete')return false;
 return firstChance===true&&potential.machine_ready===false&&potential.editorial_approved===false&&
   !potential.resource_deferral_present&&!potential.technical_blocker_present&&!potential.deadline_expired&&
   !potential.channels?.images?.technical_pause&&!potential.channels?.information?.technical_pause&&
   !potential.channels?.images?.budget_pause&&!potential.channels?.information?.budget_pause&&!potential.channels?.quality?.budget_pause&&
   !potential.channels?.images?.distinct_angle&&!potential.channels?.information?.distinct_strategy&&
   typeof signature==='string'&&/^[a-f0-9]{64}$/u.test(signature)&&potential.evidence_signature===signature&&
   terminalVerdict?.eligible===true&&
   ['no_specific_planning_problem','current_plan_completed_without_further_work'].includes(terminalVerdict.reason)&&
   Number.isFinite(remainingMs)&&remainingMs>require('./route-luna-time-budget.cjs').MIN_SAFE_PAID_REQUEST_WINDOW_MS;
}
function resourceDiagnosis(card,certificate,potential,checked){
 if(!card)return null;
 const signature=card.released==='terminal_incomplete'?potential?.evidence_signature:card.released==='premium_complete'?checked?.proof_digest:null;
 const matches=card.released?Boolean(signature&&certificate?.candidate_ref===card.candidate_ref&&signature===certificate.evidence_signature):null;
 const current=card.released==='terminal_incomplete'?
   matches&&potential?.exhaustion_established===true:
   card.released==='premium_complete'?
     matches&&potential?.editorial_approved===true&&!potential?.pending_checkpoint:
     null;
 return {schema:1,candidate_ref:card.candidate_ref,held_usd:card.held_usd,protected_usd:card.protected_usd,
   allocation_available_usd:card.available_usd,new_charge_available_usd:card.new_charge_available_usd??card.available_usd,
   released:card.released||null,release_evidence_matches:matches,release_current:current,
   pending_checkpoint:potential?.pending_checkpoint===true,
   requires_new_authorization_for_released_place:Boolean(card.released),
   publication_allowed:false,authorizes_paid_request:false};
}
function release(root,p,index,row,checked){
 const manifest=policy.readCampaignBudget(root);
 if(manifest.resource_policy!==policy.RESOURCE_POLICY||!row||row.not_started)return false;
 const dir=cardDir(root,index+1),filename=path.join(dir,FILE);
 if(fs.existsSync(filename)||row.place_ref!==p.candidate_ref||row.publication_allowed!==false)return false;
 const quality=require('./route-luna-quality-pass.cjs'),queue=require('../route-luna-five-queue.cjs');
 const completion=require('./route-luna-complete-place.cjs');
 let reason=null,evidenceSignature=null;
 if(checked?.proof_digest&&queue.publicationReady(row,checked)&&quality.editorialApproved(row,checked)){
   if(require('./route-luna-adaptive-images.cjs').requirementsEnabled(row)&&completion.galleryOpportunity(root,dir,p,row,checked,fs.existsSync(path.join(dir,'luna-completion-state.json'))?read(path.join(dir,'luna-completion-state.json')):{},require('../route-luna-five-sequential.cjs').placeLeftUsd(root,dir)))return false;
   reason='premium_complete';evidenceSignature=checked.proof_digest;
 }else{
   // Only unchanged, explicitly exhausted work can release an incomplete
   // first chance. A pause, budget refusal, unreviewed picture or pending
   // evidence is not a terminal result.
   const stFile=path.join(dir,'luna-completion-state.json');
   const st=fs.existsSync(stFile)?read(stFile):null;
   const terminal=require('./route-luna-cohort-outcome.cjs').TERMINAL;
   if(st&&terminal.has(st.status)&&!st.image_crawler_failure&&!checked?.automatic_card_ready&&
      !row.completion_last_error&&!row.error&&!row.rescue_error&&
      !row.initial_research_retry_required&&!row.initial_audit_window&&
      !row.completion_adaptive_window&&!row.completion_official_window&&!row.local_visual_pending&&
      !row.photo_search_pending&&!Number.isSafeInteger(st.image_pending_round)&&
      !require('./route-luna-web-search-firewall.cjs').pendingSearch(dir)&&
      !fs.existsSync(path.join(dir,'luna-isolated-place-error.json'))&&
      st.last_work_input_signature&&
      completion.workInputSignature(dir,p,row)===st.last_work_input_signature&&
      !completion.rescueEligible(dir,p,row,st,{remainingUsd:1})&&
      !Object.values(completion.openImageWork(dir,p,row)).some(x=>Array.isArray(x)&&x.length)){
     const mediaFile=path.join(dir,'media-batch-01.json');
     const media=fs.existsSync(mediaFile)?read(mediaFile).reports?.[0]||{}:{};
     const sources=completion.sourceReport(dir,p),ai=require('./route-area-ai.cjs');
     const all=ai.collectEvidence(sources,{all:true});
     const seen=new Set(ai.reviewedLunaIds(all,row,fs.existsSync(path.join(dir,'source-batch-01.json'))?read(path.join(dir,'source-batch-01.json')).reports?.[0]:null));
     const need=completion.missingSourceNeed(p,sources.sources,row,{checked});
     const wall=require('./route-luna-web-search-firewall.cjs');
     const pendingFile=path.join(dir,'luna-extra-sources.json');
     const pendingOriginal=fs.existsSync(pendingFile)&&read(pendingFile).pending_original_fetch;
     // L26.3 (new campaigns only): the release follows the same L24.9 rule as
     // the state assessment and the continuation plan. With ONLY visual
     // blockers left, unread text and new source strategies cannot complete
     // the place, so they no longer keep an exhausted image search alive.
     const visualOnly=row.open_policy!==undefined&&require('./route-luna-proof-diagnosis.cjs').onlyVisualBlockers(checked);
     if(!completion.pendingVisuals(media,row).length&&!pendingOriginal&&
        (visualOnly||!all.some(e=>!seen.has(e.evidence_id)))&&
        (visualOnly||!need.length||!wall.nextStrategy(wall.load(dir),need))){
       reason='terminal_incomplete';evidenceSignature=st.last_work_input_signature;
     }
   }
 }
 if(!reason)return false;
 const profiled=require('./route-luna-site-policy.cjs').visitorProfileEnabled(manifest);
 if(profiled){
   const finance=require('./route-luna-coordinator-finance.cjs'),execution=require('./route-luna-coordinator-execution.cjs');
   const bound=finance.scope(root,index,p),host=execution.currentHost(bound,row,checked);
   const potential=host.inspection.research_potential;
   const firstChance=require('./route-luna-replacement-recommendation.cjs').firstChance(p,row,
      fs.existsSync(path.join(dir,'source-batch-01.json'))?read(path.join(dir,'source-batch-01.json')):null,
      fs.existsSync(path.join(dir,'media-batch-01.json'))?read(path.join(dir,'media-batch-01.json')):null);
   const verdict=reason==='terminal_incomplete'?execution.terminalAssessment(bound,row,checked):null;
   if(!releaseDiagnosisAllows(reason,potential,{firstChance,remainingMs:host.resources.remaining_ms,signature:evidenceSignature,terminalVerdict:verdict}))return false;
 }
 // A coordinator campaign cannot donate an incomplete card merely because
 // legacy strategies ended. K10 will provide a validated terminal verdict
 // after all coordinator work is resolved. Until then retain protection.
 if(manifest.coordinator_policy!==undefined){
   if(reason==='terminal_incomplete'&&!profiled){
     const bound=require('./route-luna-coordinator-finance.cjs').scope(root,index,p);
     if(!require('./route-luna-coordinator-execution.cjs').terminalEligible(bound,row,checked))return false;
   }
   const checkpoint=require('./route-luna-coordinator-memory.cjs'),v=checkpoint.view(dir);
   if([...v.plans.values()].some(p=>!p.closed)||[...v.actions.values()].some(a=>!a.outcome))return false;
 }
 assertNationalOwner(root);
 require('./route-luna-safe-continuation.cjs').ensureFinanciallySettled(root);
 const resources=snapshot(root),card=resources.cards.find(c=>c.package_id===resources.package_id&&c.index===index+1);
 if(!card||card.candidate_ref!==p.candidate_ref)throw Error('Resource release identity mismatch');
 atomic(filename,{schema:1,resource_policy:policy.RESOURCE_POLICY,candidate_ref:p.candidate_ref,
  reason,evidence_signature:evidenceSignature,base_usd:card.base_usd,
  held_usd_at_release:card.held_usd,released_at:new Date().toISOString(),publication_allowed:false});
 return true;
}
module.exports={FILE,snapshot,release,assertNationalOwner,releaseDiagnosisAllows,resourceDiagnosis};

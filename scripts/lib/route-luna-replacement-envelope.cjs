'use strict';
// L20.10e: read-only resource projection and bounded completion planning.
// The original money/clock and actual ledgers are the authority. Neither
// a planning hold nor a successful calculation is permission to pay.
const fs=require('node:fs'),path=require('node:path'),{isDeepStrictEqual:eq}=require('node:util');
const {read}=require('../route-area-review.cjs'),registry=require('./route-luna-admitted-candidates.cjs'),reserve=require('./route-luna-lazy-reserve.cjs'),finance=require('./route-luna-coordinator-finance.cjs'),budget=require('./route-luna-budget-policy.cjs'),clock=require('./route-luna-time-budget.cjs'),safe=require('./route-luna-safe-continuation.cjs'),pool=require('./route-luna-resource-pool.cjs'),rec=require('./route-luna-replacement-recommendation.cjs'),editor=require('./route-editorial-ai.cjs'),core=require('../route-luna-five-sequential.cjs'),ai=require('./route-area-ai.cjs'),quality=require('./route-luna-quality-pass.cjs'),plan=require('./route-luna-continuation-plan.cjs'),completion=require('./route-luna-complete-place.cjs'),image=require('./route-luna-free-image-screen.cjs'),source=require('./route-luna-free-original-source-screen.cjs');
const {RESILIENCE_POLICY}=require('./route-luna-coordinator-mode.cjs');
const VERSION='LUNA_REPLACEMENT_COMPLETION_ENVELOPE_V1',MICRO=1000000;
const ACTIVE_HOLD_POLICY='LUNA_L24_CONSERVATIVE_ACTIVE_HOLD_V1';
// Existing provider AbortSignal.timeout(110000); do not infer duration from
// 30s start floor. 120s local-work margin is provisional, not measured p95.
const PROVIDER_WINDOW_MS=110000,LOCAL_NEW_MS=120000,LOCAL_QUALITY_MS=60000;
// L21 calibration (R5-R8 archives, 393 accounted receipts, report
// route-luna-stage-timing-report.cjs): no paid stage settled later than
// 16.8 s (p90 <= 14.2 s). Time is now RESERVED per stage at 30 s (~1.8x the
// observed maximum). The 110 s provider abort window stays the hard upper
// bound of a single request; it is no longer the planning reservation.
// Money reservations are unchanged. Local margins are unchanged.
const STAGE_RESERVATION_MS=30000;
const NEW_CARD_WINDOW_MS=7*STAGE_RESERVATION_MS+LOCAL_NEW_MS;
const ACTIVE_HOLD_STAGES=3;
const ACTIVE_HOLD_MARGIN_MS=LOCAL_QUALITY_MS+PROVIDER_WINDOW_MS-STAGE_RESERVATION_MS;
// A scoped planning packet, NOT a global context limit or truncation rule.
// Future exact worker calls exceeding a stage envelope require revalidation.
const TEXT_WINDOW_TOKENS=65536;
const hash=finance.hash,isHash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/u.test(x);
function fail(s){throw Error('FINANCIAL_STATE_UNSAFE: replacement envelope '+s);}
const money=n=>{if(!Number.isFinite(n)||n<0||!Number.isSafeInteger(Math.round(n*MICRO)))fail('invalid money');return Math.round(n*MICRO);};
const ceilMoney=n=>Math.ceil(n*MICRO-1e-9);
const usd=n=>n/MICRO;
const optional=(dir,f)=>fs.existsSync(path.join(dir,f))?read(path.join(dir,f)):null;
const dirFor=(root,index)=>path.join(root,'places',String(index).padStart(3,'0'));
function checkedSpend(dir,p=null){
 if(!fs.existsSync(dir))return 0;
 let total=0;
 for(const n of fs.readdirSync(dir,{withFileTypes:true})){
  if(n.isSymbolicLink())fail('linked ledger or workspace');
  if(!n.isFile())continue;
  if(n.name==='paid-calls.json'||/^ai-ledger-.*\.json$/u.test(n.name)){
   const l=read(path.join(dir,n.name));
   if(l?.schema!==1||!l.entries||Array.isArray(l.entries))fail('bad ledger shape');
   for(const e of Object.values(l.entries)){
    if(!['settled','settled_unusable'].includes(e?.status)||p&&e.place_ref!==undefined&&e.place_ref!==p.candidate_ref)fail('unsettled or foreign charge');
    if(money(e.cost_usd)>money(e.reserved_max_usd))fail('cost exceeds reservation');
    total+=e.cost_usd;
   }
  }else if(n.name==='source-discovery-01.checkpoint.json'){
   const l=read(path.join(dir,n.name));
   for(const e of Object.values(l.luna||{})){
    if(e?.status!=='settled'||money(e.cost_estimated_usd)>money(e.reserved_max_usd))fail('unsettled or invalid source charge');
    total+=e.cost_estimated_usd;
   }
  }
 }
 if(money(total)!==money(core.heldForPlace(dir)))fail('actual worker ledger total mismatch');
 return money(total);
}
function rejectUncountedLedgers(root){
 const rootPlaces=path.join(root,'places'),dirs=[root];
 for(let i=0;i<dirs.length;i++){
  if(i>=10000)fail('oversized ledger inventory');
  for(const n of fs.readdirSync(dirs[i],{withFileTypes:true})){
   const f=path.join(dirs[i],n.name);
   if(n.isSymbolicLink())fail('linked campaign entry');
   if(n.isDirectory()){if(!['node_modules','.git'].includes(n.name))dirs.push(f);continue;}
   if(n.name==='paid-calls.json'||/^ai-ledger-.*\.json$/u.test(n.name)||n.name==='source-discovery-01.checkpoint.json'){
    if(path.dirname(dirs[i])!==rootPlaces)fail('ledger outside counted place directories');
   }
  }
 }
}
function projection(root,{expectedHead}={}){
 root=path.resolve(root);
 const owner=finance.owner(root),view=registry.load(root,{expectedHead:expectedHead??null}),manifest=budget.readCampaignBudget(root),fixed=clock.readFixedClock(root);
 safe.ensureFinanciallySettled(root);rejectUncountedLedgers(root);
 const debit=clock.verifyFrozenDebit(root,fixed),discovery=checkedSpend(path.join(root,'places','_discovery'));
 const originalDiscovery=money(debit.held_usd);
 if(discovery<originalDiscovery)fail('frozen discovery debit mismatch');
 const cap=Math.floor(manifest.research_budget_cap_eur/budget.EUR_PER_USD*MICRO+1e-8);
 const base=Math.floor((cap-originalDiscovery)/view.original_count);
 if(base<0)fail('negative original allocation');
 const cards=view.entries.map(e=>{
  const dir=dirFor(root,e.index),held=checkedSpend(dir,e.candidate),cert=optional(dir,pool.FILE),original=e.origin==='original';
  const baseUsd=original?usd(base):0;
  if(cert&&(cert.schema!==1||cert.resource_policy!==budget.RESOURCE_POLICY||cert.candidate_ref!==e.candidate.candidate_ref||
    cert.publication_allowed!==false||cert.base_usd!==baseUsd||!isHash(cert.evidence_signature)||
    !['terminal_incomplete','premium_complete'].includes(cert.reason)||money(cert.held_usd_at_release)!==held))fail('invalid release or post-release spend');
  if(e.state==='parked'&&cert?.reason!=='terminal_incomplete')fail('parked candidate lacks exact settled terminal release');
  return {index:e.index,slot:e.slot,candidate_ref:e.candidate.candidate_ref,state:e.state,origin:e.origin,held_usd:usd(held),
    original_base_usd:baseUsd,original_protection_usd:original&&!cert?usd(Math.max(0,base-held)):0,
    certificate:cert,completion_hold_unknown:!original&&e.state==='current'&&!cert,new_charge_available_usd:0};
 });
 const held=discovery+cards.reduce((sum,c)=>sum+money(c.held_usd),0);
 if(held!==money(core.heldUsd(root))||held>cap)fail('unaccounted charges or original cap exceeded');
 if(view.admissions===0){
  const legacy=pool.snapshot(root);
  if(money(legacy.original_cap_usd)!==cap||money(legacy.total_held_usd)!==held||money(legacy.discovery_held_usd)!==discovery||
     legacy.cards.some(c=>money(c.base_usd)!==base||money(c.held_usd)!==money(cards.find(e=>e.index===c.index)?.held_usd)))fail('original allocation diverged');
 }
 const deadline=Math.min(fixed.original_deadline_ms,clock.deadline()??Infinity);
 if(finance.owner(root)!==owner||registry.load(root,{expectedHead:view.head_sha256}).binding!==view.binding)fail('owner or registry changed');
 return {policy:VERSION,registry_binding:view.binding,registry_head_sha256:view.head_sha256,original_cap_usd:usd(cap),
  original_base_usd:usd(base),discovery_held_usd:usd(discovery),total_held_usd:usd(held),remaining_usd:usd(cap-held),
  original_deadline_ms:fixed.original_deadline_ms,effective_deadline_ms:deadline,remaining_ms:Math.max(0,deadline-Date.now()),
  cards,all_paid_execution_blocked:true,publication_allowed:false};
}
// Price real existing builders, then reserve a conservative scoped future
// payload envelope for each stage. The bound is NOT a prediction or quality
// cap; never truncate real evidence to fit. No payload leaves this module.
function exactReservation(call){
 if(!call||!isHash(call.request_sha256))throw Error('Missing worker call');
 const expected=editor.expectedRequestUsd(call.payload);
 const model=call.payload.model;
 // The established pure-text worker rounds nearest to six decimals for
 // small packets; the generic request pricer rounds UP. Compare integer
 // micro-dollars, not binary floating additions. Accept only the exact
 // existing text-pricer contract, never a genuine under-reservation.
 if(!Number.isFinite(call.reservation_usd)||call.reservation_usd<0)throw Error('Worker quote under-reserved');
 const reserved=money(call.reservation_usd),required=ceilMoney(expected);
 if(Math.abs(call.reservation_usd-usd(reserved))>1e-12)throw Error('Worker quote under-reserved');
 if(reserved<required){
  const pureText=model===core.MODEL&&Array.isArray(call.payload.input)&&call.payload.input.every(x=>typeof x.content==='string')&&!call.payload.tools?.length;
  if(!pureText||required-reserved!==1||reserved!==money(editor.expectedTextRequestUsd(call.payload)))throw Error('Worker quote under-reserved');
 }
 return usd(Math.max(required,reserved));
}
function stage(name,call){
 const exact=money(exactReservation(call));
 const model=call.payload.model,price=editor.PRICES[model],out=call.payload.max_output_tokens;
 if(!price||call.payload.tools?.length)throw Error('Unbounded tool stage');
 const visual=model===core.VISUAL_MODEL;
 if(!visual&&model!==core.MODEL)throw Error('Unknown worker model');
 // visual worker existing 25k text ceiling + max 5 low-detail photos.
 const tokens=visual?25000+5*4096:TEXT_WINDOW_TOKENS;
 const upper=ceilMoney((tokens*price.input+out*price.output)/MICRO);
 if(exact>upper)throw Error('Worker exceeds scoped planning window');
 return {stage:name,model,quote_sha256:call.request_sha256,quoted_usd:usd(exact),hold_usd:usd(upper),window_ms:STAGE_RESERVATION_MS,provider_abort_ms:PROVIDER_WINDOW_MS};
}
function pack(stages,localMs){
 return {known:true,stages,required_usd:usd(stages.reduce((n,x)=>n+money(x.hold_usd),0)),required_ms:stages.reduce((n,x)=>n+x.window_ms,localMs),
  local_margin_ms:localMs,premium_success_guaranteed:false};
}
function qualityStages(p,row,proof,sourceHints=[]){
 const sections=row.quality_enrichment?.sections||{summary_de:'',highlight_de:'',background_de:'',practical_de:'',tip_de:''};
 const copy=quality.copyCall(p,row,proof,sourceHints),audit=quality.auditCall(p,proof,sections);
 return [stage('premium_copy',copy),stage('premium_audit',audit),stage('premium_revision_copy',copy),stage('premium_revision_audit',audit)];
}
// Match the actual initial extraction worker's expanded Luna text mode.
// The existing 24-item legacy limit is not the limit for a Luna evidence
// window. No evidence is dropped here merely to make a quote fit.
function initialExtractQuote(p,evidence){
 return ai.buildCall('extract',p,evidence,null,{model:core.MODEL,allowSparse:true,expandedLunaEvidence:true,compactDraft:true});
}
function newCard(root,lead){
 const p=lead.candidate,im=optional(root,'luna-free-image-screen.json')?.entries?.[p.candidate_ref],
   sr=optional(root,'luna-free-original-sources.json')?.entries?.[p.candidate_ref];
 if(hash([im||null,sr||null])!==lead.preflight_sha256)return {known:false,reason:'reserve_preflight_changed'};
 // Missing evidence is not a low-quality verdict. It means this short
 // complete-path envelope cannot yet be established; keep lead untouched.
 const openCampaign=require('./route-luna-coordinator-mode.cjs').openEvidence(require('./route-luna-budget-policy.cjs').readCampaignBudget(root));
 if(!(image.good(im)||openCampaign&&image.anchorProspect(im))||!source.verified(sr))return {known:false,reason:'reserve_completion_path_unknown'};
 const report={place_ref:p.candidate_ref,sources:sr.original_source_records||[]},evidence=ai.lunaEvidence(report);
 if(!evidence.some(e=>e.field!=='geographic_place_identity'))return {known:false,reason:'reserve_original_evidence_window_unknown'};
 let quoteStage='initial_visual_review';
 try{
  // Metadata is NOT image proof. Dummy byte marker is solely to exercise
  // the existing conservative request pricer; never returned or submitted.
  const photos=image.checkedPhotos([...(im.photos||[]),...(im.alternatives||[])]).slice(0,5).map(x=>({...x,preview_url:'https://upload.wikimedia.org/quote-only',visual_input_data_url:'data:image/jpeg;base64,AA=='}));
  const visual=stage(quoteStage,core.visualCallFor(require('./route-luna-budget-policy.cjs').readCampaignBudget(root))(p,photos));
  quoteStage='initial_extract';
  const extract=stage(quoteStage,initialExtractQuote(p,evidence));
  quoteStage='independent_fact_audit';
  const audit=stage(quoteStage,ai.buildCall('skeptic',p,evidence,{facts:[],proposed_copy:{}},{model:core.MODEL,maxOutputTokens:950,allowSparse:true,expandedSkepticEvidence:true,expandedLunaEvidence:true}));
  quoteStage='premium_copy_and_audit';
  const editorial=qualityStages(p,{strategy_based_research:true,coordinator_execution_policy:require('./route-luna-coordinator-mode.cjs').EARLY},{},[]);
  return pack([visual,extract,audit,...editorial],LOCAL_NEW_MS);
 }catch(error){
  // Keep the existing fail-closed verdict. A private diagnostic includes
  // only bounded known builder error categories, never evidence or prompts.
  const msg=String(error?.message||'');
  const cause=error?.code==='LUNA_CONTEXT_REQUIRES_WINDOWS'?'requires_context_windows':
   msg==='Missing worker call'?'missing_worker_call':
   msg==='Worker quote under-reserved'?'under_reserved':
   msg==='Worker exceeds scoped planning window'?'outside_planning_window':
   msg==='Unknown worker model'?'unknown_worker_model':
   msg==='Unbounded tool stage'?'unbounded_tool_stage':
   /Keine passenden Belege/u.test(msg)?'invalid_evidence_window':
   /Eingabe zu lang/u.test(msg)?'oversized_visual_context':
   /not a function/u.test(msg)?'builder_interface_unavailable':
   'worker_quote_error';
  if(/FINANCIAL_STATE_UNSAFE/u.test(msg))throw error;
  return {known:false,reason:'reserve_worker_envelope_unknown',quote_stage:quoteStage,quote_failure:cause};
 }
}
// Existing base protection and required completion hold overlap: take MAX,
// never add both; sunk expenses already appear in remaining_usd.
function fit({remaining_usd,remaining_ms,cards,newCard:next}){
 const left=money(remaining_usd);
 if(!Number.isSafeInteger(remaining_ms)||remaining_ms<0)throw Error('Invalid original remaining time');
 if(!next?.known||cards.some(c=>!c.completion?.known))return {fits:false,reason:'remaining_work_envelope_unknown'};
 const active=cards.reduce((n,c)=>n+Math.max(money(c.original_protection_usd),money(c.completion.required_usd)),0);
 const required=active+money(next.required_usd),time=next.required_ms+cards.reduce((n,c)=>n+c.completion.required_ms,0);
 if(!Number.isSafeInteger(time)||time<0)throw Error('Invalid completion window');
 const common={protected_active_usd:usd(active),required_total_usd:usd(required),required_total_ms:time,remaining_usd,remaining_ms};
 if(required>left)return {...common,fits:false,reason:'insufficient_original_budget_for_remaining_work'};
 if(time+clock.MIN_SAFE_PAID_REQUEST_WINDOW_MS>=remaining_ms)return {...common,fits:false,reason:'insufficient_original_time_for_remaining_work'};
 return {...common,fits:true,reason:'bounded_completion_path_fits'};
}
function activeEnvelope(root,e,card,goal,premiumCount){
 const d=rec.currentDossier(root,e.candidate,e.index-1),{row,proof,state}=d;
 if(!row||!proof||row.not_started)return {known:false,reason:'active_first_chance_pending'};
 const allocation=pool.snapshot(root).cards.find(c=>c.index===e.index);
 const p=e.candidate,available=Math.max(allocation?.available_usd||0,0.002),
  inspection=plan.inspect(root,d.dir,p,row,proof,state,available),potential=inspection.research_potential;
 // L30.1 (open-evidence campaigns): a place whose remaining work cannot be
 // priced keeps ITS OWN conservative bounded hold instead of blocking every
 // exchange in the package. Unclear charges (billing) still block.
 const ownHold=Boolean(potential)&&row.open_policy!==undefined&&!potential.channels?.billing?.blocked&&potential.execution_state!=='billing_reconciliation';
 if(!potential||potential.channels?.billing?.blocked)return {known:false,reason:'active_work_or_pause_unknown'};
 const unknown=reason=>{
  if(row.resilience_policy!==RESILIENCE_POLICY||card.certificate&&!ownHold||potential.execution_state==='billing_reconciliation'||
     (e.origin!=='original'&&!Number.isFinite(allocation?.completion_hold_usd)))return {known:false,reason};
  // Keep the entire remaining first-chance allocation (or the committed
  // allocation of an admitted card) and allow a bounded continuation slice.
  // Its three stages include one full provider abort window and local work.
  const required_usd=Math.max(card.original_protection_usd,allocation?.completion_hold_usd||0);
  return {known:true,policy:ACTIVE_HOLD_POLICY,reason,reservation_basis:e.origin==='original'?'remaining_original_allocation':'remaining_committed_allocation',
   ...(ownHold?{own_bounded_hold:true}:{}),
   required_usd,required_ms:ACTIVE_HOLD_STAGES*STAGE_RESERVATION_MS+ACTIVE_HOLD_MARGIN_MS,
   remaining_stage_count:ACTIVE_HOLD_STAGES,local_margin_ms:ACTIVE_HOLD_MARGIN_MS,premium_success_guaranteed:false};
 };
 if(potential.pending_checkpoint||potential.technical_blocker_present||potential.optional_gallery_pending||potential.resource_deferral_present)
  return ownHold?unknown('active_work_or_pause_own_hold'):{known:false,reason:'active_work_or_pause_unknown'};
 const ready=require('../route-luna-five-queue.cjs').publicationReady(row,proof);
 if(card.certificate?.reason==='premium_complete'&&ready&&quality.editorialApproved(row,proof)&&
    card.certificate.evidence_signature===proof.proof_digest&&!potential.actions.length)return pack([],0);
 if(card.certificate?.reason==='terminal_incomplete'){
  const verdict=rec.freshFromCampaign(root,p,e.index-1,{goal,premiumCount});
  if(verdict?.decision==='consider_reserve_candidate')return pack([],0);
  // L24 integration: a released place may not charge again without a new
  // authorization (resource pool: new_charge_available_usd 0). When its
  // terminal evidence is no longer current (e.g. an outdated season removed
  // by L24.6), it is preserved, not exchanged, and its paid envelope in THIS
  // campaign is exactly zero, so it does not block every refill/exchange.
  const released=pool.snapshot(root).cards.find(c=>c.index===e.index);
  if(row.resilience_policy===RESILIENCE_POLICY&&released?.released==='terminal_incomplete'&&released.new_charge_available_usd===0)
    return {...pack([],0),reason:'released_place_requires_new_authorization',terminal_evidence_current:false,exchange_eligible:false};
  return ownHold?unknown('active_terminal_evidence_not_current_own_hold'):{known:false,reason:'active_terminal_evidence_not_current'};
 }
 if(card.certificate||!ready||quality.editorialApproved(row,proof)||
    !potential.actions.length||potential.actions.some(a=>a.channel!=='quality'||a.kind!=='premium_copy_information_or_audit')||
    row.quality_enrichment?.audit?.decision==='needs_more_information'||row.quality_enrichment?.research_feedback)return unknown('active_completion_path_unknown');
 // Known machine-ready, editorial-only path. An actual existing copy/audit
 // is priced; future revision/audit windows are reserved conservatively.
 try{return pack(qualityStages(p,row,proof),LOCAL_QUALITY_MS);}catch{return unknown('active_worker_envelope_unknown');}
}
function review(root,{advice,expectedHead,vacancy=false}={}){
 const first=require('./route-luna-replacement-revalidation.cjs').review(root,{advice,expectedHead,vacancy});
 const blocked=(reason,extra={})=>({schema:1,policy:VERSION,decision:'preserve_existing_candidate',reason,...extra,authorizes_replacement:false,authorizes_paid_request:false,authorizes_resource_release:false,publication_allowed:false});
 if(first.decision!=='consider_validated_reserve')return blocked(first.reason,{revalidation:first});
 const owner=finance.owner(root),view=registry.load(root,{expectedHead}),resources=projection(root,{expectedHead});
 if(view.admissions!==0&&!fs.existsSync(path.join(root,require('./route-luna-replacement-transaction.cjs').FILE)))return blocked('admitted_resource_scope_not_integrated');
 const selected=reserve.load(root).available.find(x=>x.candidate.candidate_ref===first.evidence.reserve_ref);
 if(!selected||selected.preflight_sha256!==first.evidence.reserve_preflight_sha256||selected.candidate_sha256!==first.evidence.reserve_candidate_sha256)return blocked('reserve_changed');
 return reviewResources(root,{first,expectedHead,owner,view,resources,selected,blocked});
}
function activeHolds(root,view,resources,{previous_index,premium_count}){
 return resources.cards.filter(c=>c.index!==previous_index&&c.state!=='parked').map(c=>{
  const e=view.entries.find(x=>x.index===c.index);
  return {index:c.index,candidate_ref:c.candidate_ref,held_usd_at_plan:c.held_usd,original_protection_usd:c.original_protection_usd,
   completion:activeEnvelope(root,e,c,view.original_goal,premium_count),ledger_baseline:require('./route-luna-adaptive-e1.cjs').ledgerInventory(root,e.index)};
 });
}
function reviewResources(root,{first,expectedHead,owner,view,resources,selected,blocked}){
 const next=newCard(root,selected),holds=activeHolds(root,view,resources,first.evidence);
 const current=projection(root,{expectedHead});
 if(finance.owner(root)!==owner||current.total_held_usd!==resources.total_held_usd||!eq(current.cards,resources.cards)||
    current.effective_deadline_ms!==resources.effective_deadline_ms)return blocked('resources_changed');
 const outcome=fit({remaining_usd:current.remaining_usd,remaining_ms:current.remaining_ms,cards:holds,newCard:next});
 if(!outcome.fits)return blocked(outcome.reason,{outcome,reserve_completion:next,active_holds:holds});
 const evidence={policy:VERSION,prior_evidence_sha256:first.evidence_sha256,registry_head_sha256:expectedHead,owner_sha256:hash(owner),
   original_cap_usd:current.original_cap_usd,original_base_usd:current.original_base_usd,discovery_held_usd:current.discovery_held_usd,
   total_held_usd:current.total_held_usd,original_deadline_ms:current.original_deadline_ms,effective_deadline_ms:current.effective_deadline_ms,
   reserve_completion:next,active_holds:holds,required_total_usd:outcome.required_total_usd,required_total_ms:outcome.required_total_ms};
 return {...blocked(outcome.reason,{outcome,evidence,evidence_sha256:hash(evidence),revalidation:first,
  requires_atomic_fresh_revalidation:true,requires_exact_worker_stage_reservation:true}),decision:'consider_resource_feasible_reserve'};
}
module.exports={VERSION,ACTIVE_HOLD_POLICY,PROVIDER_WINDOW_MS,STAGE_RESERVATION_MS,NEW_CARD_WINDOW_MS,exactReservation,stage,pack,fit,projection,review,activeHolds,initialExtractQuote};

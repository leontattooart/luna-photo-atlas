'use strict';
// E1: read-only diagnosis and input identity for the EXISTING final sweep.
// Never authorizes a request, changes a receipt, or grants publication.
const fs=require('node:fs'),path=require('node:path');
const {read}=require('../route-area-review.cjs'),ai=require('./route-area-ai.cjs');
const wall=require('./route-luna-web-search-firewall.cjs');
const optional=(dir,name,fallback)=>fs.existsSync(path.join(dir,name))?read(path.join(dir,name)):fallback;
const hash=value=>ai.hash(JSON.stringify(value));
// H2/H7: a read-only host scheduling preference, NOT a paid authorization.
// Existing financial/time gates and exact receipt replay remain authoritative.
// L21.5: image-led copy that passed its independent image-led audit.
function imageLedAudited(row){
 return row?.editorial_content_tier==='image_led'&&row.image_led_copy_approved===true&&Boolean(row.image_led_audit)&&!row.ai_audit;
}
function selectChannel({actions=[],receipt_work=[],free_work=[],gallery=null,approved=false,machineReady=false,identityGap=false,sourceGap=false,imageBlocked=false,sourceAvailable=false,visualAvailable=false,imageAvailable=false}={}){
 const has=x=>actions.includes(x);
 if(receipt_work.length)return 'receipt';
 if(has('start_frozen_place')||has('initial_research_retry'))return 'initial';
 if(machineReady){
   // A local gallery task can improve the card before its first text audit;
   // never put speculative paid gallery searches ahead of mandatory quality.
   if(gallery&&(gallery.receipt||gallery.initialFree||gallery.free?.length||gallery.visual?.length&&gallery.gallery_allowance_usd>.001))return 'gallery_local';
   if(!approved&&has('premium_copy_information_or_audit'))return 'quality';
   if(gallery)return 'gallery_optional'; // no concrete editorial action is currently available
   return 'none';
 }
 if(identityGap&&sourceAvailable)return 'information';
 if(free_work.length||visualAvailable)return 'images';
 if(sourceAvailable&&(sourceGap||imageBlocked||!imageAvailable))return 'information';
 if(imageAvailable||has('existing_completion_strategy'))return 'images';
 if(sourceAvailable)return 'information';
 return 'none';
}
function channelPriority(channel){
 return ({receipt:120,initial:100,quality:90,information:75,images:70,gallery_local:45,gallery_optional:20,none:0})[channel]||0;
}
// L20.2d: one read-only projection of the existing E1 inventory. An
// offered action is not a request reservation or proof of past execution.
const POTENTIAL_POLICY='LUNA_RESEARCH_POTENTIAL_V1';
const TERMINAL_STATUSES=new Set(['image_strategies_exhausted','coordinator_scope_exhausted_without_gain','image_rescue_not_justified_or_exhausted',
 'source_strategies_exhausted_after_no_new_relevant_evidence','source_strategies_exhausted_or_no_specific_gap']);
const BUDGET_PAUSES=new Set(['deferred_budget','image_search_deferred_budget','budget_unavailable']);
const TECHNICAL_PAUSES=new Set(['image_crawler_technical_retryable','image_led_deferred_for_safe_retry','technical_error','technical_retryable_nonfinancial','completion_error_recoverable']);
const arr=x=>Array.isArray(x)?x:[];
function researchPotential(p,row,checked,inspection={},state={},{
 remainingUsd=0,timeExpired=false,coordinatorDecision=null,terminalEvidence=null,unreadable=false
}={}){
 if(!p?.candidate_ref||row?.place_ref&&row.place_ref!==p.candidate_ref||
    checked?.place_ref&&checked.place_ref!==p.candidate_ref)throw Error('Research potential candidate mismatch');
 if(!Number.isFinite(remainingUsd)||remainingUsd<0)throw Error('Invalid research potential allowance');
 const d=inspection,inputs=d.potential_inputs||{},q=row?.quality_enrichment||{},follow=q.information_followup_state||{};
 const billing=Boolean(d.billing_blocked||d.coordinator_pending?.phase==='billing_reconciliation'||
   coordinatorDecision?.decision==='billing_reconciliation'||inputs.billing_recovery_confirmed!==true&&(state.status==='blocked_charge_unknown'||
   follow.phase==='blocked_charge_unknown'));
 const machine=checked?.automatic_card_ready===true;
 const approved=machine&&(d.approved===true||d.editorial_approved===true);
 const current=Boolean(d.evidence_signature&&state.last_work_input_signature===d.evidence_signature);
 const sameAllowance=current&&remainingUsd<=Math.max(Number(state.deferred_at_allowance_usd||0),Number(state.image_deferred_at_allowance_usd||0))+1e-9;
 const deferrals=state.e1_channel_deferrals||{};
 const sourcePaused=inputs.source_budget_paused===true||current&&remainingUsd<=Math.max(Number(state.source_deferred_at_allowance_usd||0),Number(state.deferred_at_allowance_usd||0))+1e-9&&(deferrals.source===true||BUDGET_PAUSES.has(deferrals.source));
 const imagePaused=sameAllowance&&(BUDGET_PAUSES.has(deferrals.images)||state.status==='image_search_deferred_budget');
 const factsPaused=sameAllowance&&(deferrals.facts===true||BUDGET_PAUSES.has(deferrals.facts)||deferrals.image_led_copy===true);
 const genericBudget=sameAllowance&&BUDGET_PAUSES.has(state.status);
 const premiumBudget=typeof inputs.premium_budget_paused==='boolean'?inputs.premium_budget_paused:require('./route-luna-quality-pass.cjs').feedbackBudgetPaused(row,remainingUsd,null);
 const techImages=Boolean(d.technical_image_blocker||state.image_crawler_failure||state.status==='image_crawler_technical_retryable'||deferrals.images==='image_crawler_technical_retryable');
 const techSources=Boolean(d.technical_source_blocker||inputs.technical_source_hint);
 const technical=Boolean(unreadable||d.error||row?.unreadable_original_checkpoint_preserved||row?.initial_research_retry_required||row?.completion_last_error||row?.error||row?.rescue_error||row?.quality_pass_error&&!wall.isPrechargeRefusal(row.quality_pass_status)||TECHNICAL_PAUSES.has(state.status)||TECHNICAL_PAUSES.has(row?.status)||techImages||techSources);
 const budget=remainingUsd<=.001||sourcePaused||imagePaused||factsPaused||genericBudget||premiumBudget||
   coordinatorDecision?.decision==='deferred'&&coordinatorDecision.reason!=='authorized_time_expired'||
   coordinatorDecision?.decision==='propose_planning'&&coordinatorDecision.authorization_status!== 'fits_original_authorization';
 const expired=timeExpired||coordinatorDecision?.reason==='authorized_time_expired';
 const inventory=[],seen=new Set();
 function offer(kind,channel,mode,{refs=[],reason=null,paused=false,technical=false}={}){
   if(seen.has(kind))return;
   seen.add(kind);
   // Only an exact settled response or a local plan closure is a
   // deadline-independent checkpoint. A saved audit draft may cost money.
   const availability=billing?'billing_reconciliation':
     mode==='settled_receipt'?'receipt_pending':
     expired?'deferred_time':
     mode==='checkpoint'?'checkpoint_pending':
     mode==='local'?'local_work_available':
     mode==='unresolved'?'specific_gap_unresolved':
     paused||remainingUsd<=.001?'deferred_budget':
     technical?'technical_retryable':'resource_check_required';
   inventory.push({kind,channel,mode,availability,reason,refs:[...new Set(refs.filter(x=>typeof x==='string'&&x))].sort(),
     authorizes_paid_request:false});
 }
 const offered=new Set(arr(d.actions));
 const optionalGallery=inputs.optional_gallery||{};
 const optionalVisualPaused=offered.has('optional_gallery_research')&&(optionalGallery.budget_deferred||!(optionalGallery.allowance_usd>.001));
 const free=new Set(arr(d.free_work)),receipts=new Set(arr(d.receipt_work));
 for(const k of free)offer(k,'images','local',{reason:'existing_free_image_work'});
 for(const k of receipts){
   const exact=['visual_receipt','photo_receipt'].includes(k)||
     k==='source_receipt_or_unstarted_intent'&&['settled','settled_unusable'].includes(inputs.source_receipt_status);
   const channel=k.startsWith('source_')?'information':k==='visual_receipt'||k==='photo_receipt'?'images':k==='premium_audit'?'quality':'information';
   offer(k,channel,exact?'settled_receipt':k==='source_receipt_or_unstarted_intent'?'paid_search':'paid_review',
     {reason:exact?'existing_settled_response':k==='source_receipt_or_unstarted_intent'?'unstarted_source_intent_not_paid':'saved_work_not_proof_of_settled_payment',paused:channel==='quality'?premiumBudget:channel==='images'?imagePaused:sourcePaused||factsPaused});
 }
 if(inputs.pending_original_fetch)offer('pending_original_fetch','information','checkpoint',{reason:'saved_original_fetch_checkpoint'});
 if(d.coordinator_pending){
   const phase=d.coordinator_pending.phase;
   offer('coordinator_'+phase,'coordinator',['settle_plan_receipt','close_plan'].includes(phase)?'settled_receipt':'checkpoint',{reason:'existing_coordinator_checkpoint'});
 }
 if(offered.has('start_frozen_place'))offer('start_frozen_place','initial','paid_review',{reason:'first_research_opportunity',paused:genericBudget});
 if(offered.has('initial_research_retry'))offer('initial_research_retry','initial','paid_review',{paused:genericBudget,reason:'preserved_initial_research_retry'});
 if(offered.has('review_existing_images'))offer('review_existing_images','images','paid_review',{refs:arr(d.unreviewed_images),paused:imagePaused||optionalVisualPaused,reason:'unreviewed_original_image_candidates'});
 if(offered.has('review_unused_original_evidence'))offer('review_unused_original_evidence','information','paid_review',{refs:arr(d.unused_originals).map(x=>Array.isArray(x)?JSON.stringify(x):null),paused:factsPaused,reason:'unused_original_evidence'});
 if(offered.has('targeted_source_strategy'))offer('targeted_source_strategy','information','paid_search',{refs:[inputs.source_strategy_key,d.source_strategy],paused:sourcePaused,reason:'distinct_source_strategy'});
 if(offered.has('resolve_missing_geographic_evidence'))offer('resolve_missing_geographic_evidence','information','paid_search',{refs:[inputs.source_strategy_key,d.source_strategy],paused:sourcePaused,reason:'existing_geographic_gap'});
 if(offered.has('image_led_copy_or_audit'))offer('image_led_copy_or_audit','information','paid_review',{paused:factsPaused,reason:'existing_image_led_route'});
 if(offered.has('premium_copy_information_or_audit'))offer('premium_copy_information_or_audit','quality','paid_review',{refs:[d.source_strategy],paused:premiumBudget,reason:'mandatory_editorial_work'});
 if(offered.has('existing_completion_strategy')){
   if(d.distinct_image_angle)offer('distinct_image_search_angle','images','paid_search',{refs:[d.distinct_image_angle.semantic_key],paused:imagePaused,technical:techImages,reason:'distinct_grounded_image_angle'});
   else offer('existing_completion_strategy','undetermined','unresolved',{reason:'generic_worker_offer_not_proof_of_distinct_action'});
 }
 if(offered.has('optional_gallery_research')){
   const o=inputs.optional_gallery||{};
   if(o.initial_free)offer('optional_gallery_initial_free','images','local',{reason:'initial_free_gallery_pass'});
   for(const k of arr(o.free))offer(k,'images','local',{reason:'existing_free_gallery_work'});
   if(o.visual?.length)offer('review_existing_images','images','paid_review',{refs:o.visual,paused:o.budget_deferred||!(o.allowance_usd>.001),reason:'optional_gallery_visual_review'});
   if(d.distinct_image_angle)offer('distinct_image_search_angle','images','paid_search',{refs:[d.distinct_image_angle.semantic_key],paused:o.budget_deferred||!(o.allowance_usd>.001),technical:techImages,reason:'soft_gallery_target'});
   if(!o.initial_free&&!arr(o.free).length&&!arr(o.visual).length&&!o.receipt&&!d.distinct_image_angle)
     offer('optional_gallery_research','images','unresolved',{reason:'soft_gallery_worker_offer'});
 }
 if(coordinatorDecision?.decision==='propose_planning'||offered.has('coordinator_plan'))
   offer('coordinator_plan','coordinator','paid_review',{refs:[coordinatorDecision?.key],paused:coordinatorDecision?.authorization_status!=='fits_original_authorization',reason:'existing_coordinator_planning_verdict'});
 // New/unknown worker actions remain visible, never silently classed as
 // successful or exhausted. A generic offer is not an executable path.
 for(const k of offered)if(!seen.has(k)&&!['existing_completion_strategy','optional_gallery_research'].includes(k))
   offer(k,'undetermined','unresolved',{reason:'unclassified_existing_worker_offer'});
 // A durable intent without its exact replayable receipt is still
 // outstanding work. Do not treat it as a new available paid operation.
 const rawCheckpoints=[
   ...(row?.photo_search_pending&&!receipts.has('photo_receipt')?['photo_search_intent_unresolved']:[]),
   ...(row?.local_visual_pending&&!receipts.has('visual_receipt')?['visual_review_intent_unresolved']:[]),
   ...(Number.isSafeInteger(state.image_pending_round)&&!receipts.has('photo_receipt')?['image_round_intent_unresolved']:[]),
   ...(q.repair_pending?['editorial_repair_checkpoint']:[]),
   ...(['semantic_pending','source_pending','draft_pending','review_pending','review_received','blocked_charge_unknown','deferred_budget','deferred_time'].includes(follow.phase)?['editorial_information_checkpoint']:[])
 ];
 for(const k of rawCheckpoints)offer(k,k.startsWith('editorial_')?'quality':'images','unresolved',{reason:'durable_checkpoint_without_exact_available_action'});
 const pending=Boolean(d.coordinator_pending||receipts.size||inputs.pending_original_fetch||rawCheckpoints.length);
 const available=inventory.some(x=>['local_work_available','resource_check_required','checkpoint_pending','receipt_pending'].includes(x.availability));
 const exhausted=Boolean(!approved&&!machine&&!billing&&!expired&&!technical&&!budget&&!pending&&!inventory.length&&!offered.size&&
   !d.new_evidence&&!arr(d.unused_originals).length&&!arr(d.unreviewed_images).length&&!d.source_strategy&&!d.distinct_image_angle&&
   current&&TERMINAL_STATUSES.has(state.status)&&terminalEvidence?.candidate_ref===p.candidate_ref&&
   terminalEvidence?.reason==='terminal_incomplete'&&terminalEvidence.evidence_signature===d.evidence_signature&&terminalEvidence.validated_resource_release===true);
 const execution=billing?'billing_reconciliation':
   inventory.some(x=>x.availability==='receipt_pending')?'receipt_pending':
   approved&&!pending&&!inventory.length&&!technical?'no_required_work':
   expired?'deferred_time':available?'work_available':pending?'checkpoint_pending':
   technical?'technical_retryable':budget?'deferred_budget':exhausted?'exhausted_current_scope':
   approved?'no_required_work':!row||row.not_started?'not_started':'specific_unresolved_gap';
 return {schema:1,policy:POTENTIAL_POLICY,candidate_ref:p.candidate_ref,
   place_state:approved?'premium_approved':machine?'machine_ready_pending_quality':!row||row.not_started?'not_started':exhausted?'exhausted_current_scope':'incomplete',
   execution_state:execution,editorial_approved:approved,machine_ready:machine,
   mandatory_research_incomplete:!approved,optional_gallery_pending:d.optional_gallery_work===true,
   soft_gallery_target_unmet:(d.gallery_progress||checked?.pictures?.gallery_progress)?.gallery_target_met===false,
   channels:{images:{technical_pause:techImages,budget_pause:imagePaused,distinct_angle:d.distinct_image_angle?.semantic_key||null},
     information:{technical_pause:techSources,budget_pause:sourcePaused||factsPaused,source_need:arr(inputs.source_need),distinct_strategy:inputs.source_strategy_key||d.source_strategy||null},
     quality:{budget_pause:premiumBudget},billing:{blocked:billing}},
   actions:inventory,has_concrete_work:available,pending_checkpoint:pending,
   remaining_usd:remainingUsd,deadline_expired:expired,resource_deferral_present:budget,technical_blocker_present:technical,
   evidence_signature:d.evidence_signature||null,exhaustion_established:exhausted,
   exhaustion_basis:exhausted?'validated_current_terminal_resource_release':null,
   diagnosis_only:true,authorizes_paid_request:false,authorizes_replacement:false,publication_allowed:false};
}
// L20.2e: choose among host-offered actions only. Ranking is a
// deterministic preference, not an estimated probability, cap or permission.
function ordinaryActionKey(candidateRef,action){
 return hash(['LUNA_ORDINARY_ACTION_V1',candidateRef,action.kind,action.channel,action.mode,[...new Set(arr(action.refs))].sort()]);
}
function availabilityRevision(potential){
 if(!potential||potential.policy!==POTENTIAL_POLICY)return null;
 return hash(['LUNA_RESEARCH_AVAILABILITY_V1',potential.candidate_ref,potential.execution_state,
   Math.round(potential.remaining_usd*1e6),potential.deadline_expired,potential.channels,
   arr(potential.actions).map(a=>[ordinaryActionKey(potential.candidate_ref,a),a.availability]).sort((a,b)=>a[0].localeCompare(b[0])),
   potential.pending_checkpoint,potential.technical_blocker_present,potential.resource_deferral_present]);
}
function chooseAction(potential,{completed=[]}={}){
 if(!potential||potential.policy!==POTENTIAL_POLICY||potential.execution_state==='billing_reconciliation')return null;
 const completedSet=new Set(completed),ready=potential.machine_ready===true,approved=potential.editorial_approved===true;
 const identity=potential.channels?.information?.source_need?.includes('venue_identity');
 const candidates=arr(potential.actions).filter(a=>!completedSet.has(a.kind)&&!completedSet.has(ordinaryActionKey(potential.candidate_ref,a))&&
   ['receipt_pending','checkpoint_pending','local_work_available','resource_check_required'].includes(a.availability)&&
   a.channel!=='undetermined'&&a.kind!=='coordinator_plan');
 const score=a=>{
   if(a.availability==='receipt_pending')return 120;
   if(a.channel==='coordinator')return 118;
   if(a.kind==='start_frozen_place'||a.kind==='initial_research_retry')return 110;
   if(a.kind==='pending_original_fetch')return 108;
   if(!ready&&identity&&['resolve_missing_geographic_evidence','targeted_source_strategy'].includes(a.kind))return 105;
   if(ready&&a.channel==='quality'&&!approved)return 95;
   if(a.mode==='local')return ready?90:100;
   if(a.kind==='review_existing_images')return ready?35:85;
   if(a.channel==='information')return a.mode==='paid_review'?83:75;
   if(a.channel==='images')return ready?25:70;
   return 65;
 };
 const best=candidates.sort((a,b)=>score(b)-score(a)||a.kind.localeCompare(b.kind))[0];
 if(!best)return null;
 const receipt=best.availability==='receipt_pending';
 const channel=receipt?'receipt':best.channel==='coordinator'?'receipt':
   best.channel==='images'&&ready?(best.mode==='local'||best.kind==='review_existing_images'?'gallery_local':'gallery_optional'):best.channel;
 return {kind:best.kind,channel,mode:best.mode,availability:best.availability,refs:best.refs,action_key:ordinaryActionKey(potential.candidate_ref,best),
   reason:best.reason,priority:score(best),authorizes_paid_request:false,publication_allowed:false};
}
function profiled(row){return require('./route-luna-site-policy.cjs').visitorProfileEnabled(row||{});}
function withPotential(p,row,checked,state,remaining,d){
 if(!profiled(row))return d;
 const potential=researchPotential(p,row,checked,d,state,{remainingUsd:remaining});
 const selected=chooseAction(potential);
 return {...d,research_potential:potential,research_availability_revision:availabilityRevision(potential),next_research_action:selected,ordinary_preferred_channel:d.preferred_channel||null,
   preferred_channel:selected?.channel||d.preferred_channel||'none'};
}
function inspect(root,dir,p,row,checked,state={},remaining=0){
 const coordinatorPending=require('./route-luna-coordinator-e1.cjs').fromCampaign(root,dir,p);
 if(coordinatorPending)return withPotential(p,row,checked,state,remaining,{actions:coordinatorPending.phase==='billing_reconciliation'?[]:['coordinator_'+coordinatorPending.phase],approved:false,billing_blocked:coordinatorPending.phase==='billing_reconciliation',local_or_receipt_work:['settle_plan_receipt','close_plan'].includes(coordinatorPending.phase),new_evidence:false,source_strategy:null,coordinator_pending:coordinatorPending});
 return inspectOrdinary(root,dir,p,row,checked,state,remaining);
}
function inspectOrdinary(root,dir,p,row,checked,state={},remaining=0){
 return withPotential(p,row,checked,state,remaining,ordinaryInventory(root,dir,p,row,checked,state,remaining));
}
function ordinaryInventory(root,dir,p,row,checked,state={},remaining=0){
 if(!row||row.not_started)return {actions:['start_frozen_place'],local_or_receipt_work:false,new_evidence:false,source_strategy:null,preferred_channel:'initial'};
 const c=require('./route-luna-complete-place.cjs'),quality=require('./route-luna-quality-pass.cjs');
 const media=optional(dir,'media-batch-01.json',{}).reports?.[0]||{};
 const report=c.sourceReport(dir,p),all=ai.collectEvidence(report,{all:true});
 const seen=new Set(ai.reviewedLunaIds(all,row,optional(dir,'source-batch-01.json',{}).reports?.[0]||null));
 const unused=all.filter(e=>!seen.has(e.evidence_id)).map(e=>[e.evidence_id,e.page_sha256]);
 const adaptiveImages=require('./route-luna-adaptive-images.cjs');
 const galleryProgress=adaptiveImages.requirementsEnabled(row)?adaptiveImages.galleryProgress(p,checked?.pictures,report.sources):null;
 const optionalGallery=galleryProgress&&checked?.automatic_card_ready?c.galleryOpportunity(root,dir,p,row,checked,state,remaining):null;
 const gap=!checked?.pictures?.cover_photo||(checked?.pictures?.visually_plausible_with_license_record||0)<adaptiveImages.requiredForProof(row,checked)||Boolean(optionalGallery);
 const visual=gap?c.pendingVisuals(media,row).map(x=>x.id):[];
 const imageWork=gap?c.openImageWork(dir,p,row,report,media):{};
 const pending=wall.pendingSearch(dir);
 const q=row.quality_enrichment||{},follow=q.information_followup_state||{};
 const ledger=optional(dir,'paid-calls.json',{entries:{}}).entries||{};
 const settled=key=>['settled','settled_unusable'].includes(ledger[key]?.status);
 const paidStage=kind=>Object.values(ledger).some(e=>e.kind===kind&&['settled','settled_unusable'].includes(e.status));
 const replay=[
   ...(pending&&['settled','settled_unusable','unstarted_intent'].includes(pending.status)?['source_receipt_or_unstarted_intent']:[]),
   ...(row.local_visual_pending&&settled(row.local_visual_pending.request_sha256)?['visual_receipt']:[]),
   ...(Number.isSafeInteger(state.image_pending_round)&&paidStage('photo_deep_search_'+state.image_pending_round)?['photo_receipt']:[]),
   ...(row.completion_adaptive_window||row.completion_official_window?['saved_extraction_audit_window']:[]),
   // L21.5: an approved image-led copy carries its own independent image-led
   // audit instead of ai_audit. Its stored prose is not an unaudited source
   // extraction, so it is not outstanding work. An explicit durable
   // initial_audit_window always remains outstanding.
   ...(row.initial_audit_window||row.extraction&&!row.ai_audit&&!imageLedAudited(row)?['initial_audit']:[]),
   ...(q.sections&&!q.audit?['premium_audit']:[]),
   ...(row.image_led_editorial_work?.draft&&!row.image_led_copy_approved?['image_led_draft']:[])
 ];
 const free=[...Object.entries(imageWork).flatMap(([k,v])=>v.length?[k]:[]),
   ...(!fs.existsSync(path.join(dir,'media-batch-01.json'))?['rebuild_media_report']:[])];
 const need=c.missingSourceNeed(p,report.sources,row,{checked});
 const geo=require('./route-luna-geographic-reconciliation.cjs');
 const geoGap=row.image_research_v2===true&&geo.locationProofGap(row);
 const ledgerState=wall.load(dir);
 const candidateStrategy=wall.nextStrategy(ledgerState,need,geoGap?geo.locationQuestion(p):null);
 const improvements=require('./route-luna-r7-improvements.cjs'),early=improvements.enabled(row);
 const sourceDecision=early?improvements.sourceSearchAllowed(p,report.sources,row,state,geoGap?['venue_identity']:need):{allowed:true};
 const imageDecision=early?c.imageSearchDecision(root,dir,p,media,row,state,optional(root,'luna-free-image-screen.json',{}).entries?.[p.candidate_ref],report.sources):{allowed:true};
 const strategy=sourceDecision.allowed&&candidateStrategy&&wall.permit(ledgerState,{need,strategyAware:true,strategy:candidateStrategy.id,targetKey:candidateStrategy.targetKey}).allowed?candidateStrategy:null;
 const sourceGap=need.length>0||Boolean(checked?.blockers?.some(x=>/source|fact|german_copy|geographic|identity/i.test(x)));
 const sameInput=state.last_work_input_signature&&state.last_work_input_signature===c.workInputSignature(dir,p,row);
 const sourceBudgetPaused=Boolean(galleryProgress&&state.e1_channel_deferrals?.source&&sameInput&&remaining<=Number(state.deferred_at_allowance_usd||0)+1e-9);
 // L24.9: with only visual blockers left, unused text evidence and new source
 // strategies are not completion work (paid receipts above still are).
 const diagnosis=require('./route-luna-proof-diagnosis.cjs');
 const blockerFocus=row.resilience_policy!==undefined&&diagnosis.onlyVisualBlockers(checked);
 const availableStrategy=sourceBudgetPaused||blockerFocus?null:strategy;
 const unusedForWork=blockerFocus?[]:unused;
 const sourceAvailable=Boolean(availableStrategy||unusedForWork.length&&(sourceGap||!imageDecision.allowed)||checked?.image_led_eligibility?.allowed&&!row.image_led_copy_approved&&!state.image_led_attempted);
 const sourcePreflight=profiled(row)?optional(root,'luna-free-original-sources.json',{}).entries?.[p.candidate_ref]:null;
 const potentialInputs=profiled(row)?{premium_budget_paused:quality.feedbackBudgetPaused(row,remaining,quality.feedbackInputSignature(dir,p,report)),source_need:need,source_strategy_key:availableStrategy?.targetKey||null,
   source_budget_paused:sourceBudgetPaused,source_receipt_status:pending?.status||null,
   pending_original_fetch:Boolean(optional(dir,'luna-extra-sources.json',{}).pending_original_fetch),
   technical_source_hint:need.length>0&&report.sources.length===0&&sourcePreflight?.source_url===p.source_url&&
     (sourcePreflight.status==='temporary_source_provider_failure'||arr(sourcePreflight.probe_statuses).some(x=>require('./route-source-failure.cjs').isTransient(x.status))),
   optional_gallery:optionalGallery?{initial_free:optionalGallery.initialFree===true,free:optionalGallery.free||[],visual:optionalGallery.visual||[],receipt:optionalGallery.receipt===true,budget_deferred:optionalGallery.budget_deferred===true,allowance_usd:optionalGallery.gallery_allowance_usd}:null}:null;
 const diagnosticInputs=potentialInputs?{potential_inputs:potentialInputs}:{};
 const actions=[];
 const approved=checked?.automatic_card_ready===true&&quality.editorialApproved(row,checked)&&
   require('../route-luna-five-queue.cjs').publicationReady(row,checked);
 // H9: even a fully audited card cannot hide a financial blocker or
 // an unfinished exact receipt. Preserve the historical non-gallery path.
 if(!galleryProgress&&approved&&!optionalGallery)return {actions:[],approved:true,local_or_receipt_work:false,new_evidence:false,source_strategy:null};
 const resolution=require('./route-luna-billing-resolution.cjs');
 const recoverableSource=['settled','settled_unusable','unstarted_intent'].includes(pending?.status);
 const chargeBlocked=state.status==='blocked_charge_unknown'&&!recoverableSource&&!resolution.confirmed(dir,state.billing_pause_requests)||
   state.status==='image_search_charge_or_provider_unresolved'&&!(Number.isSafeInteger(state.image_pending_round)&&paidStage('photo_deep_search_'+state.image_pending_round))||
   follow.phase==='blocked_charge_unknown'&&!recoverableSource&&!resolution.confirmed(dir,follow.billing_pause_requests);
 if(chargeBlocked||pending&&!recoverableSource||galleryProgress&&Object.values(ledger).some(e=>!['settled','settled_unusable'].includes(e.status)))
   return {actions:[],billing_blocked:true,local_or_receipt_work:false,new_evidence:false,source_strategy:null,...diagnosticInputs,...(potentialInputs?{editorial_approved:approved,receipt_work:replay}: {})};
 if(potentialInputs)potentialInputs.billing_recovery_confirmed=true; // existing chargeBlocked/ledger guard above passed
 if(approved&&!optionalGallery&&!replay.length)return {actions:[],approved:true,editorial_approved:true,local_or_receipt_work:false,new_evidence:false,source_strategy:null,...diagnosticInputs};
 if(row.initial_research_retry_required||row.status==='technical_error')actions.push('initial_research_retry');
 actions.push(...replay,...free);
 if(!checked?.automatic_card_ready){
   if(visual.length)actions.push('review_existing_images');
   if(unusedForWork.length)actions.push('review_unused_original_evidence');
   if(availableStrategy)actions.push('targeted_source_strategy');
   if(checked?.image_led_eligibility?.allowed&&(!row.image_research_v2||!geoGap&&!row.image_led_copy_approved&&(!state.image_led_attempted||state.image_led_attempt_signature!==c.workInputSignature(dir,p,row))))actions.push('image_led_copy_or_audit');
   if(geoGap&&availableStrategy)actions.push('resolve_missing_geographic_evidence');
   const newGalleryAngle=Boolean(galleryProgress&&gap&&imageDecision.allowed&&imageDecision.angle&&remaining>.001);
   if(newGalleryAngle||c.rescueEligible(dir,p,row,state,{remainingUsd:Math.max(remaining,.002)})&&(!early||!gap||imageDecision.allowed||replay.length||free.length||visual.length||unusedForWork.length))actions.push('existing_completion_strategy');
 }else{
   if(optionalGallery){
     actions.push('optional_gallery_research');
     if(visual.length)actions.push('review_existing_images');
   }
   const next=require('./route-luna-next-safe-action.cjs').decide(p,row,checked,{completion:state,budgetUsd:remaining,fixedFive:true});
   const feedback=quality.researchFeedback(q.audit,p,row);
   const knowledge=require('./route-luna-knowledge-base.cjs');
   const local=feedback&&follow.phase==='unresolved_exact_question_not_answered'&&knowledge.matchResearchGap(knowledge.snapshot(p,report.sources,checked),feedback,{place:p,existingSections:q.sections,excludedIds:follow.semantic_rejected_existing_item_ids||[],excludedReviewKeys:follow.semantic_rejected_review_keys||[]});
   const newFeedback=feedback&&follow.phase==='unresolved_exact_question_not_answered'&&(local?.semantic_review_possible||quality.nextFeedbackStrategy(dir,row,feedback,follow));
   if((galleryProgress||!optionalGallery)&&!approved&&(newFeedback||!['premium_revision_limit_review','premium_information_gap_requires_editor','human_rights_and_publication_review','billing_manual_only'].includes(next)||
      q.repair_pending||['deferred_budget','deferred_time','blocked_charge_unknown'].includes(follow.phase)))
     actions.push('premium_copy_information_or_audit');
 }
 const current=c.workInputSignature(dir,p,row);
 const technicalImagePause=Boolean(galleryProgress&&gap&&(state.status==='image_crawler_technical_retryable'||state.e1_channel_deferrals?.images==='image_crawler_technical_retryable'||imageDecision.reason==='free_provider_unavailable'));
 const preferred=galleryProgress?selectChannel({actions,receipt_work:replay,free_work:free,gallery:optionalGallery,approved,machineReady:checked?.automatic_card_ready===true,identityGap:Boolean(geoGap||need.includes('venue_identity')),sourceGap,sourceAvailable,visualAvailable:visual.length>0,imageAvailable:Boolean(imageDecision.allowed&&imageDecision.angle),imageBlocked:!imageDecision.allowed}):null;
 return {actions:[...new Set(actions)],approved:false,...diagnosticInputs,...(galleryProgress?{preferred_channel:preferred,editorial_approved:approved}:{}),local_or_receipt_work:replay.length+free.length>0,
   new_evidence:Boolean(state.last_work_input_signature&&current!==state.last_work_input_signature),
   source_strategy:row.image_research_v2===true&&checked?.automatic_card_ready?(quality.nextFeedbackStrategy(dir,row,quality.researchFeedback(q.audit,p,row)||{research_need:[]},follow)?.id||null):availableStrategy?.id||null,unused_originals:unusedForWork,unreviewed_images:visual,
   ...(blockerFocus?{blocker_focus:{policy:diagnosis.BLOCKER_FOCUS,only_visual_blockers:true,deferred_unused_originals:unused.length}}:{}),
   free_work:free,receipt_work:replay,evidence_signature:current,
   ...(galleryProgress?{gallery_progress:galleryProgress,optional_gallery_work:Boolean(optionalGallery),image_search_decision:imageDecision.reason||null,distinct_image_angle:imageDecision.angle||null}:{}),
   ...(row.image_research_v2===true&&gap&&media.image_webcrawler_failure?{technical_image_blocker:media.image_webcrawler_failure}:technicalImagePause?{technical_image_blocker:'image_channel_technical_pause'}:
     // L25.2: an unresolved temporary free-image provider failure with retries left.
     row.image_policy!==undefined&&gap&&require('./route-luna-image-screen-retry.cjs').transientPending(root,dir,p)?{technical_image_blocker:'transient_free_image_provider_failure'}:{} ),
   ...(early?{early_image_stalled:gap&&!technicalImagePause&&['unchanged_zero_gain','no_distinct_grounded_image_strategy'].includes(imageDecision.reason),early_source_stalled:!sourceDecision.allowed,early_image_provider_unavailable:gap&&imageDecision.reason==='free_provider_unavailable'}:{})};
}
function fingerprint(dir,p,row,checked,state={},remaining=0,local={}){
 const c=require('./route-luna-complete-place.cjs');
 const ledger=optional(dir,'paid-calls.json',{entries:{}}).entries||{};
 const sources=optional(dir,'luna-extra-sources.json',{});
 const q=row?.quality_enrichment||{},follow=q.information_followup_state||{},image=row?.image_led_editorial_work||{};
 const sourceSearch=wall.load(dir);
 // No elapsed time, transient error strings, attempt counters or timestamps.
 // These cannot turn a previous identical input into a new funded action.
 return hash([p.candidate_ref,row?.not_started||false,Math.round(remaining*1e6),
   row?c.workInputSignature(dir,p,row):null,checked?.automatic_card_ready||false,
   checked?.blockers||[],row?.extraction,row?.ai_audit,row?.initial_fact_status,
   row?.initial_audit_window,row?.completion_adaptive_window,row?.completion_official_window,
   row?.reviewed_extraction_evidence_versions,row?.extraction_evidence_ids,
   row?.local_visual_pending,row?.photo_search_pending,row?.local_visual_unusable_ids,
   row?.initial_research_retry_required||false,
   (row?.photo_search_history||[]).map(x=>[x.strategy_id,x.input_key,x.status,x.attempted_file_pages,x.new_candidates]),
   row?.photo_cited_followup_attempts,state.image_pending_round,state.free_rounds,
   state.image_led_attempted,state.image_led_result,state.official_reextraction_checked,
   image.status,image.draft,image.last_audit,image.pending_repair_call,image.repair_keys,
   q.sections,q.audit,q.approved,q.repair_keys,q.repair_pending,follow.phase,follow.resume_phase,
   ...(row?.gallery_requirements_policy?[checked?.editorial_context_digest,q.editorial_gallery_binding?.evidence_digest,state.e1_channel_deferrals,state.gallery_optional_no_gain_key,checked?.pictures?.gallery_progress?.research_profile_revision]:[]),
   follow.semantic_window,follow.rewritten_sections,follow.question,follow.answerability,
   follow.semantic_rejected_review_keys,follow.semantic_rejected_existing_item_ids,follow.last_retry_strategy,follow.deferred_input_signature,
   ...(row?.image_research_v2===true?[follow.source_result,follow.free_source_progress,follow.last_retry_free_progress,follow.retry_distinct_source===true]:[]),
   Object.entries(ledger).sort(([a],[b])=>a.localeCompare(b)).map(([k,e])=>[k,e.status,e.cost_usd,e.reserved_max_usd]),
   sourceSearch.searches.map(x=>[x.request_signature,x.status,x.found_fields]),
   sources.attempted_urls,sources.pending_original_fetch,
   (sources.unconfirmed_source_records||[]).map(x=>[x.record?.page_sha256,x.status,x.reviewed_ids]),local]);
}
// This is the old resource sweep's fixed-point iteration. Its worker is
// the existing queue callback. One attempt per real input per invocation.
async function sweep(count,{describe,work,mayContinue,priority=null,boundary=null,isActive=null}){
 const seen=Array.from({length:count},()=>new Map()),attempts=[];
 let changed=true;
 while(changed&&mayContinue()){
  changed=false;
  const order=Array.from({length:count},(_,i)=>i).filter(i=>!isActive||isActive(i));
  if(priority){const scores=order.map(i=>priority(i));order.sort((a,b)=>scores[b]-scores[a]||a-b);}
  for(const i of order){
   if(!mayContinue())break;
   const before=describe(i);
   const prior=seen[i].get(before.key);
   if(!before.actions.length||prior!==undefined&&before.remaining_usd<=prior+1e-9)continue;
   seen[i].set(before.key,before.remaining_usd);
   const result=await work(i,before);
   const after=describe(i);
   attempts.push({candidate_ref:before.candidate_ref,actions:before.actions,
     allowance_before_usd:before.remaining_usd,allowance_after_usd:after.remaining_usd,
     input_before:before.key,input_after:after.key,...result,publication_allowed:false});
   if(before.key!==after.key||after.remaining_usd>before.remaining_usd+1e-9||result?.released===true)changed=true;
  }
  if(boundary&&mayContinue()){
   const next=await boundary();
   if(!Number.isSafeInteger(next?.count)||next.count<count||next.count>count+1)throw Error('Invalid adaptive E1 boundary count');
   if(next.count>count){seen.push(new Map());count=next.count;changed=true;}
   if(next.changed===true&&next.count===seen.length)changed=true;
  }
 }
 return attempts;
}
module.exports={imageLedAudited,inspect,inspectOrdinary,fingerprint,sweep,selectChannel,channelPriority,researchPotential,chooseAction,ordinaryActionKey,availabilityRevision,POTENTIAL_POLICY};

'use strict';
// L20.10g: one authoritative append-only cohort, one existing E1 sweep.
// This module prepares local state only. It never grants paid execution.
const fs=require('node:fs'),path=require('node:path'),{isDeepStrictEqual:eq}=require('node:util');
const {read,atomic}=require('../route-area-review.cjs'),registry=require('./route-luna-admitted-candidates.cjs'),tx=require('./route-luna-replacement-transaction.cjs'),reserve=require('./route-luna-lazy-reserve.cjs'),env=require('./route-luna-replacement-envelope.cjs'),finance=require('./route-luna-coordinator-finance.cjs'),safe=require('./route-luna-safe-continuation.cjs'),clock=require('./route-luna-time-budget.cjs'),mode=require('./route-luna-coordinator-mode.cjs'),budget=require('./route-luna-budget-policy.cjs'),image=require('./route-luna-free-image-screen.cjs'),source=require('./route-luna-free-original-source-screen.cjs'),recommend=require('./route-luna-replacement-recommendation.cjs'),revalidation=require('./route-luna-replacement-revalidation.cjs');
const VERSION='LUNA_ADAPTIVE_E1_RUNTIME_V1',QUEUE='luna-dynamic-candidate-queue.json';
const fail=s=>{throw Error('FINANCIAL_STATE_UNSAFE: adaptive E1 '+s);};
const dirFor=(root,index)=>path.join(root,'places',String(index).padStart(3,'0'));
function original(root){return read(path.join(root,'luna-ai-candidate-pool.json'));}
function state(root,{prepared=false}={}){
 const x=tx.inspect(root);
 if(x.phase!=='idle'&&!(prepared&&x.phase==='prepared'))fail('transaction must recover before scheduling');
 safe.ensureFinanciallySettled(root);
 return x;
}
function initialize(root){
 root=path.resolve(root);finance.owner(root);
 registry.initialize(root);
 // Do not recreate an absent reserve after a research workspace has started.
 const v=registry.load(root);
 if(!fs.existsSync(path.join(root,reserve.FILE))&&(v.admissions||v.entries.some(e=>fs.existsSync(dirFor(root,e.index)))))fail('missing original reserve on resume');
 reserve.initialize(root);tx.initialize(root);tx.recover(root);
 return state(root);
}
function cohort(root,{prepared=false}={}){
 const x=state(root,{prepared}),seed=original(root);
 return {...x,seed,pool:{...seed,candidates:x.view.entries.map(e=>e.candidate),coordinated_continuation:true}};
}
function isCurrent(x,index){return x.view.entries[index]?.state==='current';}
function mirror(root,signature,x=cohort(root)){
 const file=path.join(root,QUEUE),old=fs.existsSync(file)?read(file):null,all=x.pool.candidates;
 // Registry + independent committed transaction are authoritative. Queue
 // may lag a committed rename, but may never be ahead, reordered or foreign.
 if(old&&(old.schema!==1||old.signature!==signature||!Array.isArray(old.candidates)||
   old.candidates.length<x.view.original_count||old.candidates.length>all.length||
   !eq(old.candidates,all.slice(0,old.candidates.length))))fail('foreign or non-prefix queue');
 const prefixHead=old?.candidates.length===x.view.original_count?x.view.journal.genesis_sha256:
   x.view.journal.events[(old?.candidates.length||0)-x.view.original_count-1]?.event_sha256;
 if(old?.registry_head_sha256!==undefined&&old.registry_head_sha256!==prefixHead)fail('queue head mismatch');
 const next={...(old||{schema:1,signature,created_at:new Date().toISOString()}),candidates:all,discovery_status:'frozen',
   registry_head_sha256:x.view.head_sha256,adaptive_policy:VERSION,publication_allowed:false};
 if(!eq(old,next))atomic(file,next);
 return next;
}
function prepare(root,x,e){
 if(e.origin!=='reserve'||e.state!=='current')return {status:'not_new_current_reserve'};
 if(x.phase!=='idle'||finance.owner(root)!==x.token)fail('cannot seed while transition pending');
 const dir=dirFor(root,e.index),row=path.join(dir,'place-result.json');
 if(fs.existsSync(row)){
  if(read(row).place_ref!==e.candidate.candidate_ref)fail('foreign started reserve');
  return {status:'already_started'};
 }
 const record=x.body.committed[e.admitted_by_sequence-1],p=e.candidate;
 if(!record||record.event.admitted_index!==e.index)fail('missing committed admission origin');
 const im=read(path.join(root,'luna-free-image-screen.json')).entries?.[p.candidate_ref],
       sr=read(path.join(root,'luna-free-original-sources.json')).entries?.[p.candidate_ref];
 if(finance.hash([im||null,sr||null])!==record.prior_evidence.reserve_preflight_sha256||
   im?.candidate_ref!==p.candidate_ref||sr?.candidate_ref!==p.candidate_ref||im?.source_url!==p.source_url||sr?.source_url!==p.source_url)
  return {status:'reserve_preflight_changed_preserved'};
 image.seedPhotoReports(root,[p],{[p.candidate_ref]:im},{offset:e.index-1,allowIncomplete:true,areaId:x.seed.area_id});
 source.seedOriginalSources(root,[p],{[p.candidate_ref]:sr},{allowIncomplete:true});
 return {status:'candidate_bound_free_preflight_seeded'};
}
function sync(root,signature,items,proofs,traces){
 const x=cohort(root);mirror(root,signature,x);
 for(const e of x.view.entries){
  const i=e.index-1,dir=dirFor(root,e.index);
  if(e.state==='parked'){
   if(!fs.existsSync(path.join(dir,'place-result.json')))fail('missing parked row');
   items[i]=read(path.join(dir,'place-result.json'));proofs[i]=null;
  }else if(!items[i]){
   const file=path.join(dir,'place-result.json');
   if(fs.existsSync(file)){
    const d=recommend.currentDossier(root,e.candidate,i);items[i]=d.row;proofs[i]=d.proof;
   }else{
    items[i]={place_ref:e.candidate.candidate_ref,name:e.candidate.name,status:'unstarted',not_started:true,publication_allowed:false};
    proofs[i]=null;
   }
  }
  if(items[i]?.place_ref!==e.candidate.candidate_ref)fail('row/index mismatch');
  if(!traces[i])traces[i]=[];
 }
 return x;
}
// Only after an E1 sweep pass, never in the middle of a worker or receipt.
// All original candidates must have had a chance; fresh L20.2 verdict and
// L20.10e resource review are repeated by the transaction itself.
// L20.3 (2.3): durable private exchange log. Every boundary outcome with the
// concrete per-candidate reasons, so a live run can show WHY a candidate was
// kept (time, money, evidence, unfinished research, reserve). Diagnostic only.
const EXCHANGE_LOG='luna-adaptive-exchange-log.json',EXCHANGE_LOG_LIMIT=400;
function logExchange(root,entry){
 const file=path.join(root,EXCHANGE_LOG);
 let old={schema:1,entries:[],total:0};
 try{if(fs.existsSync(file)){const d=read(file);if(d?.schema===1&&Array.isArray(d.entries))old=d;}}catch{}
 const total=(Number.isSafeInteger(old.total)?old.total:old.entries.length)+1;
 const entries=[...old.entries,{...entry,at:new Date().toISOString()}].slice(-EXCHANGE_LOG_LIMIT);
 const counts={};for(const x of entries)for(const c of x.checks||[]){const k=c.admit_reason||c.admit_status||c.advice_reason||c.advice;counts[k]=(counts[k]||0)+1;}
 atomic(file,{schema:1,policy:'LUNA_ADAPTIVE_EXCHANGE_LOG_V1',total,retained:entries.length,reason_counts:counts,entries,authorizes_paid_request:false,publication_allowed:false});
}
const adviceReason=a=>Array.isArray(a?.reasons)?a.reasons.join('|'):a?.reason||null;
// Only after an E1 sweep pass, never in the middle of a worker or receipt.
// All original candidates must have had a chance; fresh L20.2 verdict and
// L20.10e resource review are repeated by the transaction itself.
async function boundary(root,{signature,items,proofs,traces,scouted=new Set(),allowFreeScout=false}={}){
 let x=sync(root,signature,items,proofs,traces);
 // L25.2: before any exhaustion or exchange decision, give current places
 // with a temporarily failed free image screen their bounded free retry.
 if(allowFreeScout&&mode.imageIdentity(budget.readCampaignBudget(root))){
  const retry=require('./route-luna-image-screen-retry.cjs'),retried=[];
  for(const e of x.view.current){
   const r=await retry.retry(root,dirFor(root,e.index),e.candidate);
   if(r.status==='retried')retried.push({index:e.index,candidate_ref:e.candidate.candidate_ref,added:r.added,screen_status:r.screen_status});
  }
  if(retried.some(r=>r.added>0)){
   logExchange(root,{status:'transient_image_retry',retried,checks:[]});
   return {status:'transient_image_retry',count:x.view.entries.length,registry_head_sha256:x.view.head_sha256,changed:true,retried,publication_allowed:false};
  }
 }
 const goal=revalidation.goalState(root,x.view);
 const checks=[];
 const result=(status,extra={})=>{
  const out={status,count:x.view.entries.length,registry_head_sha256:x.view.head_sha256,publication_allowed:false,...(checks.length?{checks}:{}),...extra};
  logExchange(root,{status,premium_count:goal.known?goal.count:null,original_goal:x.view.original_goal,remaining_admissions:x.view.remaining_admissions,
   remaining_ms:(()=>{try{return env.projection(root,{expectedHead:x.view.head_sha256}).remaining_ms;}catch{return null;}})(),
   ...(extra.admitted_index?{admitted_index:extra.admitted_index,parked_index:extra.parked_index}:{}),checks});
  return out;
 };
 if(!goal.known||goal.count>=x.view.original_goal||!x.view.remaining_admissions)return result(!goal.known?'first_chance_or_pending_work':goal.count>=x.view.original_goal?'goal_met':'reserve_admission_bound_exhausted');
 if(!clock.mayBeginPaid()||env.projection(root,{expectedHead:x.view.head_sha256}).remaining_ms<=clock.MIN_SAFE_PAID_REQUEST_WINDOW_MS)return result('original_time_unavailable');
 const refill=mode.scaleResilience(budget.readCampaignBudget(root))?require('./route-luna-candidate-refill.cjs'):null;
 const vacancy=Boolean(refill&&x.view.current.length<x.view.original_goal);
 const admitLead=async(check,options,{scout=allowFreeScout}={})=>{
  let inventory=reserve.load(root);
  // Lazy free scouts only in response to a current positive exhaustion
  // verdict, never bulk research or new paid discovery. No free scouting in
  // the offline fixture path. Keep technical/missing evidence distinct.
  // L20.3 (2.1): continue with the next unchecked lead while no CHECKED lead
  // has a known completion path (one free lead per boundary, bounded).
  if(scout&&!reserve.selectLead(inventory)){
   const lead=inventory.rows.find(v=>['free_preflight_needed','technical_hold'].includes(v.status)&&!scouted.has(v.candidate.candidate_ref));
   if(lead&&env.projection(root,{expectedHead:x.view.head_sha256}).remaining_ms>2*env.PROVIDER_WINDOW_MS){
    scouted.add(lead.candidate.candidate_ref);check.free_scouted_ref=lead.candidate.candidate_ref;
    await image.scanBatch({root,candidates:[lead.candidate],continuationV2:true,maxChecks:72});
    if(clock.mayBeginPaid())await source.scanBatch({root,candidates:[lead.candidate],continuationV2:true,maxChecks:72,
     ...(require('./route-luna-coordinator-mode.cjs').focusedDiscovery(require('./route-luna-budget-policy.cjs').readCampaignBudget(root))?{informationBreadth:true}:{})});
    inventory=reserve.load(root);
   }else check.free_scout=lead?'insufficient_time_for_free_scout':'no_unchecked_reserve_lead';
  }
  check.checked_reserve_leads=inventory.available.length;check.feasible_reserve_ref=reserve.selectLead(inventory)?.candidate.candidate_ref||null;
  const decision=tx.admit(root,{...options,expectedHead:x.view.head_sha256});
  check.admit_status=decision.status;check.admit_reason=decision.reason||decision.review?.reason||null;
  if(decision.status!=='committed')return null;
  x=sync(root,signature,items,proofs,traces);
  const added=x.view.entries.find(v=>v.index===decision.admitted_index);
  const seeded=prepare(root,x,added);
  return result('admitted',{admitted_index:added.index,parked_index:decision.previous_index,preflight_status:seeded.status,changed:true});
 };
 if(vacancy){
  const check={vacant_slot:true};checks.push(check);
  const admitted=await admitLead(check,{vacancy:true});
  if(admitted)return admitted;
 }
 let refillAdvice=null;
 for(const e of x.view.current){
  const advice=recommend.freshFromCampaign(root,e.candidate,e.index-1,{goal:x.view.original_goal,premiumCount:goal.count});
  const check={index:e.index,candidate_ref:e.candidate.candidate_ref,advice:advice?.decision||null,advice_reason:adviceReason(advice)};
  checks.push(check);
  if(advice.decision!=='consider_reserve_candidate')continue;
  refillAdvice??=advice;
  const admitted=await admitLead(check,{advice});
  if(admitted)return admitted;
 }
 if(refill&&allowFreeScout&&(vacancy||refillAdvice)){
  const assessment=refill.assess(root,{view:x.view,goal}),check={refill_policy:refill.VERSION,refill_assessment:assessment};
  checks.push(check);
  if(assessment.fits){
   const search=await refill.run(root,{assessment});
   check.discovery_calls=search.discovery_calls;check.discovery_stop_reason=search.selection_stop_reason;
   safe.ensureFinanciallySettled(root);
   const admitted=await admitLead(check,vacancy?{vacancy:true}:{advice:refillAdvice},{scout:false});
   if(admitted)return admitted;
   if(search.discovery_calls>0)return result('refill_research_saved',{changed:true});
  }
 }
 return result('no_current_feasible_exchange');
}
// Additional cards receive only the remainder of the last committed
// bounded completion hold, never an original share. Existing first-chance
// protection and additional hold overlap. Unknown holds cannot donate.
function ledgerInventory(root,index){
 const dir=dirFor(root,index),rows=[];
 if(!fs.existsSync(dir))return rows;
 for(const n of fs.readdirSync(dir).sort()){
  if(n!=='paid-calls.json'&&!/^ai-ledger-.*\.json$/u.test(n)&&n!=='source-discovery-01.checkpoint.json')continue;
  const data=read(path.join(dir,n));
  if(n==='source-discovery-01.checkpoint.json'&&data.mode!=='luna'&&!data.luna)continue;
  const entries=n==='source-discovery-01.checkpoint.json'?data.luna:data.entries;
  if(!entries||Array.isArray(entries)||typeof entries!=='object')fail('invalid stage ledger inventory');
  for(const [key,e] of Object.entries(entries).sort(([a],[b])=>a.localeCompare(b))){
   if(!['settled','settled_unusable'].includes(e?.status))fail('unsettled stage ledger');
   rows.push({id:n+':'+key,kind:n==='paid-calls.json'?e.kind:n==='source-discovery-01.checkpoint.json'?'source_discovery':e.stage,
    reservation_usd:e.reserved_max_usd,model:e.model||null,digest:finance.hash(e)});
  }
 }
 return rows;
}
function stageKind(kind){
 if(kind==='visual_review')return 'initial_visual_review';
 if(kind==='extract')return 'initial_extract';
 if(kind==='independent_ai_skeptic')return 'independent_fact_audit';
 if(kind==='quality_distinct_five_sections')return 'premium_copy';
 if(/^quality_copy_revision_\d+$/u.test(kind||''))return 'premium_revision_copy';
 if(kind==='quality_distinct_sections_audit')return 'premium_audit';
 return null;
}
function plannedStages(x){
 const last=x.body.committed.at(-1),planned=new Map((last.evidence.active_holds||[]).map(h=>[h.index,h]));
 planned.set(last.event.admitted_index,{index:last.event.admitted_index,candidate_ref:last.event.candidate.candidate_ref,held_usd_at_plan:0,ledger_baseline:[],completion:last.evidence.reserve_completion});
 return planned;
}
// Exact request admission is a read-only check, not a live payment grant.
// Consume stage windows from actual settled ledger entries, not trace
// labels or provider/model estimates. No stage is removed from proof gates.
function remainingStages(root,e,h){
 if(!h?.completion?.known||!Array.isArray(h.ledger_baseline))return null;
 const rows=ledgerInventory(root,e.index),prior=new Map(h.ledger_baseline.map(r=>[r.id,r]));
 if(prior.size!==h.ledger_baseline.length||h.ledger_baseline.some(r=>!rows.some(x=>x.id===r.id&&eq(x,r))))fail('committed stage ledger baseline changed');
 const recent=rows.filter(r=>!prior.has(r.id));
 if(h.completion.policy===env.ACTIVE_HOLD_POLICY){
  const stages=h.completion.remaining_stage_count-recent.length;
  if(!Number.isSafeInteger(stages)||stages<0)return null;
  return {conservative:true,remaining_stage_count:stages,remaining_ms:stages*env.STAGE_RESERVATION_MS+h.completion.local_margin_ms};
 }
 if(!Array.isArray(h.completion.stages))return null;
 const stages=h.completion.stages.map(s=>({...s}));
 function consume(kind,reservation,model){
  const k=stageKind(kind);
  const i=stages.findIndex(s=>(s.stage===k||k==='premium_audit'&&s.stage==='premium_revision_audit')&&
    (!model||s.model===model)&&Number.isFinite(reservation)&&reservation>0&&reservation<=s.hold_usd+1e-9);
  if(i<0)return false;stages.splice(i,1);return true;
 }
 for(const r of recent)if(!consume(r.kind,r.reservation_usd,r.model))return null;
 return {stages,remaining_ms:stages.reduce((n,s)=>n+s.window_ms,h.completion.local_margin_ms||0)};
}
function stageCheck(root,dir,kind,call){
 const blocked=(reason,status='budget_exhausted')=>({fits:false,status,reason,authorizes_paid_request:false,publication_allowed:false});
 const manifest=budget.readCampaignBudget(root);
 if(!mode.replacementEnabled(manifest))return {fits:true,status:'legacy_scope_unchanged',authorizes_paid_request:false};
 if(!fs.existsSync(path.join(root,tx.FILE)))return blocked('missing_independent_admission_checkpoint');
 const x=cohort(root,{prepared:true});
 if(x.phase!=='idle')return blocked('pending_admission_transaction');
 const index=x.view.entries.find(e=>dirFor(x.root,e.index)===path.resolve(dir))?.index;
 const e=x.view.entries[index-1];
 if(!e||e.state!=='current')return blocked('parked_or_foreign_stage');
 if(!x.view.admissions)return {fits:true,status:'original_cohort_scope_unchanged',authorizes_paid_request:false};
 const resource=resourceSnapshot(root),card=resource.cards.find(c=>c.index===index);
 if(card.released||resource.unknown_completion_hold)return blocked('released_or_unknown_hold');
 const planned=plannedStages(x),remaining=env.projection(root,{expectedHead:x.view.head_sha256});
 let totalTime=0,target=null;
 for(const current of x.view.current){
  const c=resource.cards.find(v=>v.index===current.index);
  if(c.released)continue;
  const plan=remainingStages(root,current,planned.get(current.index));
  if(!plan)return blocked('unplanned_remaining_stage_work');
  totalTime+=plan.remaining_ms;
  if(current.index===index)target=plan;
 }
 if(!target||!Number.isSafeInteger(totalTime)||totalTime+clock.MIN_SAFE_PAID_REQUEST_WINDOW_MS>=remaining.remaining_ms)return blocked('original_time_cannot_cover_remaining_stages','time_budget_exhausted');
 let quotedUsd;
 if(target.conservative){
  if(target.remaining_stage_count<=0)return blocked('conservative_active_hold_stage_limit');
  try{quotedUsd=env.exactReservation(call);}catch{return blocked('unsupported_or_underreserved_exact_call');}
 }else{
  let exact;
  try{exact=env.stage(stageKind(kind),call);}catch{return blocked('unsupported_or_underreserved_exact_call');}
  if(!stageKind(kind)||!target.stages.some(st=>(st.stage===exact.stage||exact.stage==='premium_audit'&&st.stage==='premium_revision_audit')&&st.model===exact.model&&exact.quoted_usd<=st.hold_usd+1e-9))return blocked('exact_stage_not_in_committed_envelope');
  quotedUsd=exact.quoted_usd;
 }
 if(Math.round(quotedUsd*1e6)>Math.round(card.new_charge_available_usd*1e6)||Math.round(quotedUsd*1e6)>Math.round(remaining.remaining_usd*1e6))return blocked('exact_reservation_exceeds_remaining_hold');
 return {fits:true,status:'fits_committed_stage_envelope',authorizes_paid_request:false,publication_allowed:false};
}
function resourceSnapshot(root){
 const x=cohort(root,{prepared:true}),p=env.projection(root,{expectedHead:x.view.head_sha256});
 if(!x.view.admissions)fail('adaptive projection requires an admission');
 const planned=plannedStages(x);
 const micros=n=>Math.round(n*1e6),usd=n=>n/1e6;
 let unknown=false;
 const cards=p.cards.map(c=>{
  const h=planned.get(c.index),released=c.certificate?.reason||null;
  let hold=0;
  if(c.state==='current'&&!released){
   if(!h?.completion?.known||h.candidate_ref!==c.candidate_ref||!Number.isFinite(h.held_usd_at_plan)||h.held_usd_at_plan<0||h.held_usd_at_plan>c.held_usd)unknown=true;
   else hold=Math.max(0,micros(h.completion.required_usd)-micros(c.held_usd-h.held_usd_at_plan));
  }
  return {package_id:'fixed',index:c.index,candidate_ref:c.candidate_ref,state:c.state,base_usd:c.original_base_usd,
   held_usd:c.held_usd,protected_usd:usd(Math.max(micros(c.original_protection_usd),hold)),released,
   completion_hold_usd:usd(hold),temporary_shared_protection_usd:0};
 });
 const remaining=micros(p.remaining_usd),protectedTotal=cards.reduce((n,c)=>n+micros(c.protected_usd),0);
 for(const c of cards){
  c.available_usd=unknown?0:usd(Math.max(0,Math.min(remaining,remaining-protectedTotal+micros(c.protected_usd))));
  c.new_charge_available_usd=c.state==='parked'||c.released||unknown?0:Math.min(c.available_usd,c.completion_hold_usd||c.protected_usd);
 }
 return {resource_policy:budget.RESOURCE_POLICY,package_id:'fixed',original_cap_usd:p.original_cap_usd,total_held_usd:p.total_held_usd,
  discovery_held_usd:p.discovery_held_usd,remaining_usd:p.remaining_usd,protected_usd:usd(protectedTotal),shared_available_usd:unknown?0:usd(Math.max(0,remaining-protectedTotal)),
  package_cap_usd:p.original_cap_usd,cards,unknown_completion_hold:unknown,publication_allowed:false};
}
module.exports={EXCHANGE_LOG,VERSION,initialize,cohort,isCurrent,mirror,prepare,sync,boundary,resourceSnapshot,ledgerInventory,stageCheck};

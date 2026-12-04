'use strict';
// L20.10h: private audit projection, not an import or payment decision.
// All amounts are actual recorded charges or unresolved reservations, never
// model estimates of success. Reuse the unchanged ready-export gates.
const fs=require('node:fs'),path=require('node:path'),{isDeepStrictEqual:eq}=require('node:util');
const {read,atomic,lock}=require('../route-area-review.cjs'),tx=require('./route-luna-replacement-transaction.cjs'),registry=require('./route-luna-admitted-candidates.cjs'),finance=require('./route-luna-coordinator-finance.cjs'),budget=require('./route-luna-budget-policy.cjs'),clock=require('./route-luna-time-budget.cjs'),safe=require('./route-luna-safe-continuation.cjs'),envelope=require('./route-luna-replacement-envelope.cjs'),resources=require('./route-luna-resource-pool.cjs'),reserve=require('./route-luna-lazy-reserve.cjs'),recommend=require('./route-luna-replacement-recommendation.cjs'),exporter=require('./route-luna-ready-export.cjs'),core=require('../route-luna-five-sequential.cjs');
const VERSION='LUNA_ADAPTIVE_CAMPAIGN_AUDIT_V1',FILE='luna-adaptive-campaign-audit.json';
const fail=s=>{throw Error('FINANCIAL_STATE_UNSAFE: adaptive report '+s);};
const hash=finance.hash,arr=x=>Array.isArray(x)?x:[],num=x=>Number.isSafeInteger(x)&&x>=0?x:null;
const optional=(dir,f)=>fs.existsSync(path.join(dir,f))?read(path.join(dir,f)):null;
const usd=n=>Number(n.toFixed(6)),eur=n=>Number((n*budget.EUR_PER_USD).toFixed(6));
const dirName=i=>String(i).padStart(3,'0');
function money(x){if(!Number.isFinite(x)||x<0)fail('invalid receipt money');return x;}
function ledgerRows(root,dir,ref){
 const out=[];
 if(!fs.existsSync(dir))return out;
 if(!fs.lstatSync(dir).isDirectory())fail('nonregular place directory');
 for(const n of fs.readdirSync(dir).sort()){
  if(n!=='paid-calls.json'&&!/^ai-ledger-.*\.json$/u.test(n)&&n!=='source-discovery-01.checkpoint.json')continue;
  const file=path.join(dir,n);if(!fs.lstatSync(file).isFile())fail('nonregular ledger');
  const data=read(file),source=n==='source-discovery-01.checkpoint.json';
  if(source&&data.mode!=='luna'&&!data.luna)continue;
  const entries=source?data.luna:data.entries;
  if(data.schema!==1||!entries||typeof entries!=='object'||Array.isArray(entries))fail('malformed ledger inventory');
  for(const [key,e] of Object.entries(entries).sort(([a],[b])=>a.localeCompare(b))){
   if(!e||typeof e.status!=='string'||ref&&e.place_ref!==undefined&&e.place_ref!==ref)fail('foreign or malformed receipt');
   const settled=source?e.status==='settled':['settled','settled_unusable'].includes(e.status);
   const max=money(e.reserved_max_usd),actual=settled?money(source?e.cost_estimated_usd:e.cost_usd):null;
   if(actual!==null&&actual>max+1e-9)fail('receipt above reservation');
   out.push({ledger:n,request_key:key,stage:source?'source_discovery':n==='paid-calls.json'?e.kind:e.stage,
    status:e.status,settled,settled_unusable:e.status==='settled_unusable',
    accounting_basis:source&&settled?'recorded_source_cost_estimate':'provider_ledger',
    reserved_max_usd:max,settled_usd:actual,unresolved_reserved_usd:settled?0:max,
    receipt_sha256:hash(e)});
  }
 }
 return out;
}
function totals(rows){
 const settled=rows.reduce((n,r)=>n+(r.settled_usd??0),0),unresolved=rows.reduce((n,r)=>n+r.unresolved_reserved_usd,0);
 return {recorded_settled_usd:usd(settled),unresolved_reserved_usd:usd(unresolved),held_usd:usd(settled+unresolved),
   recorded_settled_eur:eur(settled),unresolved_reserved_eur:eur(unresolved),held_eur:eur(settled+unresolved),
   receipts:rows.length,settled_receipts:rows.filter(r=>r.settled).length,
   unusable_paid_receipts:rows.filter(r=>r.settled_unusable).length,unresolved_receipts:rows.filter(r=>!r.settled).length,
   source_cost_estimate_receipts:rows.filter(r=>r.accounting_basis==='recorded_source_cost_estimate').length};
}
function scan(root,view){
 // Do not miss any nested/foreign charge. Do not expose provider outputs,
 // prompt bodies, source text, API keys, or private credentials.
 const dirs=[root],placeRoot=path.join(root,'places'),allowed=new Set(['_discovery',...view.entries.map(e=>dirName(e.index))]);
 for(let i=0;i<dirs.length;i++){
  if(i>=10000)fail('oversized ledger inventory');
  for(const n of fs.readdirSync(dirs[i],{withFileTypes:true})){
   const f=path.join(dirs[i],n.name);
   if(n.isSymbolicLink())fail('linked campaign entry');
   if(n.isDirectory()){if(!['node_modules','.git'].includes(n.name))dirs.push(f);continue;}
   if(n.name==='paid-calls.json'||/^ai-ledger-.*\.json$/u.test(n.name)||n.name==='source-discovery-01.checkpoint.json'){
    if(path.dirname(dirs[i])!==placeRoot||!allowed.has(path.basename(dirs[i])))fail('uncounted ledger location');
   }
  }
 }
 const discoveryDir=path.join(placeRoot,'_discovery'),discovery=ledgerRows(root,discoveryDir,null),byIndex=new Map();
 if(totals(discovery).held_usd!==core.heldForPlace(discoveryDir))fail('discovery amount mismatch');
 for(const e of view.entries){
  const dir=path.join(placeRoot,dirName(e.index)),rows=ledgerRows(root,dir,e.candidate.candidate_ref);
  if(totals(rows).held_usd!==core.heldForPlace(dir))fail('place amount mismatch');
  byIndex.set(e.index,rows);
 }
 const all=[...discovery,...[...byIndex.values()].flat()],total=totals(all);
 // Existing core rounds each place separately; retain that authoritative
 // rounded amount and expose any sub-micro-dollar rounding difference.
 const held=usd(totals(discovery).held_usd+[...byIndex.values()].reduce((n,rows)=>n+totals(rows).held_usd,0));
 if(held!==core.heldUsd(root))fail('unaccounted total');
 return {discovery,byIndex,total:{...total,held_usd:held,held_eur:eur(held),rounding_delta_usd:usd(held-total.held_usd)}};
}
function imageYield(row,proof,media,{historic=false}={}){
 const rounds=arr(row?.photo_search_history).map(r=>({round:num(r.round),strategy_id:r.strategy_id||null,
   status:r.status||null,provider_status:r.provider_status||null,new_candidates:num(r.new_candidates),
   cited_candidates:num(r.cited_candidates),attempted_file_pages:arr(r.attempted_file_pages).length}));
 const settled=rounds.filter(r=>r.status==='settled'),measured=settled.filter(r=>r.new_candidates!==null),g=proof?.pictures?.gallery_progress;
 return {proof_basis:proof?(historic?'historic_dossier_not_current_approval':'fresh_current_proof'):'not_verified',
   metadata_candidates:num(g?.found_image_candidates)??num(proof?.pictures?.media_candidates)??num(media?.image_candidates)??num(row?.gallery_candidate_count),
   visually_reviewed_images:num(proof?.pictures?.inspected_by_luna),
   accepted_images:proof?num(g?.accepted_images)??arr(proof.pictures?.candidates_with_proof).length:null,
   minimum_verified_images:num(g?.minimum_verified_images)??num(proof?.pictures?.minimum_required_verified_images),
   target_images:num(g?.target_images),minimum_met:g?.gallery_minimum_met??null,target_met:g?.gallery_target_met??null,
   paid_search_history_rounds:rounds.length,settled_search_rounds: settled.length,
   measured_settled_search_rounds:measured.length,zero_gain_settled_rounds:measured.filter(r=>r.new_candidates===0).length,
   new_metadata_candidates_from_measured_rounds:measured.reduce((n,r)=>n+r.new_candidates,0),rounds,
   metadata_is_not_verified_image_or_approval:true};
}
// Compare exactly the JSON data model persisted by atomic(), not the
// in-memory JS object shape. Optional undefined properties are omitted
// by the existing serializer AND existing card digest. Explicit null,
// changed fields, array order, every actual card value and all envelope
// metadata still matter. Do not repair/re-sign an old export here.
function compareExport(regenerated,stored){
 const valid=x=>!!x&&Array.isArray(x.cards)&&typeof x.export_sha256==='string'&&hash(x.cards)===x.export_sha256;
 const storedValid=valid(stored),currentValid=valid(regenerated);
 const result=(status,extra={})=>({status,stored_digest_valid:storedValid,reconstructed_digest_valid:currentValid,
  matches_current_proofs:status==='matches_current_proofs',...extra});
 if(!stored)return result('stored_export_missing');
 if(!storedValid)return result('stored_digest_invalid');
 if(!regenerated)return result('current_proofs_unavailable');
 if(!currentValid)return result('reconstructed_digest_invalid');
 const current=JSON.parse(JSON.stringify(regenerated));
 if(current.export_sha256!==stored.export_sha256||!eq(current.cards,stored.cards)){
  const changed=[];
  for(let i=0;i<Math.max(current.cards.length,stored.cards.length);i++)
   if(!eq(current.cards[i],stored.cards[i]))changed.push(i);
  return result('card_content_changed',{changed_card_indices:changed});
 }
 if(!eq(current,stored)){
  const keys=[...new Set([...Object.keys(current),...Object.keys(stored)])].sort();
  return result('export_metadata_changed',{changed_metadata_fields:keys.filter(k=>k!=='cards'&&(!Object.hasOwn(current,k)||!Object.hasOwn(stored,k)||!eq(current[k],stored[k])))});
 }
 return result('matches_current_proofs');
}

function build(root){
 root=path.resolve(root);
 const x=tx.inspect(root),v=x.view,seed=read(path.join(root,'luna-ai-candidate-pool.json')),fixed=clock.readFixedClock(root);
 const accounting=scan(root,v),cap=Math.floor(budget.readCampaignBudget(root).research_budget_cap_eur/budget.EUR_PER_USD*1e6)/1e6;
 let settlement='all_found_ledgers_settled';
 try{safe.ensureFinanciallySettled(root);}catch(error){
  if(!/unresolved (provider charge|Luna source charge|durable source intent|durable coordinator intent)/u.test(String(error.message||error)))throw error;
  settlement='reconciliation_required';
 }
 if(accounting.total.unresolved_receipts)settlement='reconciliation_required';
 const stable=x.phase==='idle',settled=settlement==='all_found_ledgers_settled';
 const financial=stable&&settled?envelope.projection(root,{expectedHead:v.head_sha256}):null;
 const resource=financial?resources.snapshot(root):null;
 const inventory=financial?reserve.load(root):null;
 const rows=[],proofs=[],details=[],uncertain=[];
 for(const e of v.entries){
  const p=e.candidate,dir=path.join(root,'places',dirName(e.index)),row=optional(dir,'place-result.json'),media=optional(dir,'media-batch-01.json')?.reports?.[0]||null;
  if(row&&(row.place_ref!==p.candidate_ref||row.publication_allowed!==false)||media?.place_ref&&media.place_ref!==p.candidate_ref)fail('foreign dossier');
  const historic=e.state==='parked',receipts=accounting.byIndex.get(e.index),cost=totals(receipts),allocation=resource?.cards.find(c=>c.index===e.index&&c.candidate_ref===p.candidate_ref);
  const event=v.journal.events.find(z=>z.previous_index===e.index);
  let checked=null,proofStatus=historic?'historic_only':!row||row.not_started?'not_started':'not_verified';
  // Report reconstruction uses the normal current proof workspace for active
  // rows only; it may refresh local evidence caches. Parked bytes never touched.
  if(!historic&&row&&!row.not_started&&financial){
   try{checked=recommend.currentDossier(root,p,e.index-1).proof;proofStatus=checked?'fresh':'not_verified';}
   catch(error){if(/FINANCIAL_STATE_UNSAFE/u.test(String(error.message||error)))throw error;proofStatus='technical_proof_unavailable';}
  }
  if(!historic&&row&&!row.not_started&&!checked)uncertain.push(p.candidate_ref);
  // Passing a null proof to publicationReady would allow an old saved
  // gate. Never do so in the actual report or reconstructed ready export.
  rows.push(!historic&&checked?row:null);proofs.push(!historic?checked:null);
  details.push({index:e.index,slot:e.slot,candidate_ref:p.candidate_ref,name:p.name,country_code:p.country_code,
   origin:e.origin,state:e.state,dossier_exists:Boolean(row),research_started:Boolean(row&&!row.not_started||receipts.length),
   row_status:row?.status||'unstarted',proof_status:proofStatus,current_proof_sha256:checked?.proof_digest||null,
   historical_proof_sha256:historic?row?.auto_release_gate?.proof_digest||null:null,
   outcome:historic?'parked_dossier_preserved':row?.research_outcome?.outcome||null,
   parked_reason:historic?'current_mandatory_research_exhausted_after_first_chance':null,
   parked_event_sha256:event?.event_sha256||null,replaced_by_ref:event?.candidate.candidate_ref||null,
   admission_event_sha256:e.admitted_by_sequence?v.journal.events[e.admitted_by_sequence-1]?.event_sha256:null,
   costs:cost,receipts,protected_remaining_usd:allocation?.protected_usd??null,
   bounded_completion_hold_usd:allocation?.completion_hold_usd??null,new_charge_allowance_usd:0,
   resource_release:allocation?.released??null,
   images:imageYield(row,historic?row?.auto_release_gate:checked,media,{historic}),
   publication_allowed:false});
 }
 const pool={...seed,candidates:v.entries.map(e=>e.candidate)};
 const regenerated=financial?exporter.readyExport(pool,rows,proofs,{goal:v.original_goal}):null;
 const currentRefs=regenerated?.cards.map(c=>c.place_ref)||[],premiumRefs=regenerated?.cards.filter(c=>c.editorial_review_status==='independently_audited').map(c=>c.place_ref)||[];
 if(currentRefs.some(ref=>!v.current.some(e=>e.candidate.candidate_ref===ref))||premiumRefs.length>v.original_goal)fail('invalid current ready set');
 const exportFile=optional(root,'route-ready-cards.json');
 const exportComparison=compareExport(regenerated,exportFile);
 for(const d of details){
  const unknown=d.state!=='parked'&&(!regenerated||uncertain.includes(d.candidate_ref));
  d.current_ready=unknown?null:currentRefs.includes(d.candidate_ref);d.current_premium=unknown?null:premiumRefs.includes(d.candidate_ref);
 }
 const deadline=Math.min(fixed.original_deadline_ms,clock.deadline()??Infinity),at=Date.now();
 const total=accounting.total,remaining=usd(Math.max(0,cap-total.held_usd));
 const body={schema:1,policy:VERSION,registry_binding:v.binding,registry_head_sha256:v.head_sha256,
   transaction_phase:x.phase,financial_status:settlement,report_complete:stable&&settled&&uncertain.length===0,
   counts:{requested_premium_goal:v.original_goal,initial_candidates:v.original_count,admissions:v.admissions,
     all_registered:v.entries.length,current_slots:v.current.length,parked:v.parked.length,
     researched:details.filter(d=>d.research_started).length,paid_attempted:details.filter(d=>d.costs.receipts>0).length,
     current_export_ready:regenerated?currentRefs.length:null,confirmed_current_premium:regenerated?premiumRefs.length:null,
     unverified_current_dossiers:uncertain.length,goal_met:regenerated?(premiumRefs.length>=v.original_goal?true:uncertain.length?null:false):null},
   current_ready_refs:currentRefs,current_premium_refs:premiumRefs,unverified_refs:uncertain,
   duplicate_ready_refs:regenerated?.excluded_duplicate_refs??null,
   finance:{original_cap_eur:v.journal.anchor.original_cap_cents/100,original_cap_usd:cap,
     ...total,discovery:totals(accounting.discovery),discovery_receipts:accounting.discovery,
     remaining_ceiling_usd:remaining,remaining_ceiling_eur:eur(remaining),cap_exceeded:total.held_usd>cap,
     remaining_not_payment_authorization:true,new_paid_execution_allowed:false,
     protected_remaining_usd:resource?.protected_usd??null,shared_remaining_usd:resource?.shared_available_usd??null,
     actual_cost_per_confirmed_premium_eur:regenerated&&premiumRefs.length?eur(total.recorded_settled_usd/premiumRefs.length):null},
   time:{original_started_at_ms:fixed.started_at_ms,original_deadline_ms:fixed.original_deadline_ms,effective_deadline_ms:deadline,
     observed_at_ms:at,elapsed_ms:Math.max(0,at-fixed.started_at_ms),remaining_ms:Math.max(0,deadline-at),
     original_clock_not_reset:true},
   admissions:x.body.committed.map(t=>({event_sha256:t.event.event_sha256,slot:t.event.slot,
     previous_index:t.event.previous_index,previous_ref:t.event.previous_ref,admitted_index:t.event.admitted_index,admitted_ref:t.event.candidate.candidate_ref,
     decision_evidence_sha256:t.event.admission_evidence_sha256,terminal_certificate_sha256:t.prior_evidence.terminal_certificate_sha256,
     parked_dossier_sha256:t.parked_dossier_sha256,planned_total_usd:t.evidence.required_total_usd,planned_total_ms:t.evidence.required_total_ms})),
   aborted_intents:x.body.aborted.map(a=>({...a})),pending_intent_sha256:x.body.pending?.record_sha256||null,
   reserve:inventory?{inventory_sha256:inventory.inventory_sha256,remaining_admissions:v.remaining_admissions,leads:inventory.rows.map(l=>({
     candidate_ref:l.candidate.candidate_ref,name:l.candidate.name,status:l.status,image_status:l.image_status,source_status:l.source_status,
     candidate_sha256:l.candidate_sha256,preflight_sha256:l.preflight_sha256,discovery_receipt_sha256:l.receipt_sha256}))}:null,
   candidates:details,export:{stored_sha256:exportFile?.export_sha256||null,
     reconstructed_sha256:regenerated?.export_sha256||null,...exportComparison,
     existing_export_unchanged:true,human_and_legal_signoff_required:true},
   authorizes_replacement:false,authorizes_paid_request:false,authorizes_import:false,publication_allowed:false};
 if(finance.owner(root)!==x.token||registry.load(root,{expectedHead:v.head_sha256}).binding!==v.binding||
    !eq(scan(root,v),accounting))fail('campaign changed during report');
 const persistedBody=JSON.parse(JSON.stringify(body));
 return {...persistedBody,report_sha256:hash(persistedBody)};
}
function write(root){const report=build(root);atomic(path.join(root,FILE),report);return report;}
function main(argv){
 const i=argv.indexOf('--workdir');if(i<0||!argv[i+1])throw Error('Missing --workdir');
 const root=path.resolve(argv[i+1]),release=lock(root);
 try{console.log(JSON.stringify(write(root),null,2));}finally{release();}
}
module.exports={VERSION,FILE,build,write,totals,compareExport};
if(require.main===module)try{main(process.argv.slice(2));}catch(error){console.error(error);process.exitCode=1;}

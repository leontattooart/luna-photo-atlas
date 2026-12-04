'use strict';
// K5: closed capability catalog + concrete adapters. No live dispatch here.
// K6-K10 must validate intent, dedup, reserve, persist and connect these
// adapters to E1. Until then only pure local work and injected offline
// fixtures may run. A planner never receives functions or credentials.
const completion=require('./route-luna-complete-place.cjs');
const recovery=require('./route-luna-image-recovery.cjs');
const commons=require('./route-commons-media.cjs');
const broad=require('./route-free-media-v3.cjs');
const memory=require('./route-luna-place-search-memory.cjs');
const proof=require('./route-luna-evidence-proof.cjs');
const ai=require('./route-area-ai.cjs');
const geo=require('./route-luna-geographic-reconciliation.cjs');

const wall=require('./route-luna-web-search-firewall.cjs');
const mode=require('./route-luna-coordinator-mode.cjs');
const path=require('node:path');
const {isDeepStrictEqual}=require('node:util');
const validator=require('./route-luna-coordinator-validator.cjs'),dedup=require('./route-luna-coordinator-dedup.cjs');
const VERSION='LUNA_COORDINATOR_TOOLS_V1';
const make=(id,cost,parameters,description,worker)=>Object.freeze({id,cost,parameters,description,worker});
const CATALOG=Object.freeze([
 make('inspect_existing_evidence','local','none','Inspect current dossier references and evidence gaps; no network or new facts.','dossier'),
 make('recover_existing_images','local','none','Recover only existing original-file metadata with exact source-bound identity and license checks. Hypotheses do not become aliases or proof.','image_recovery.recover'),
 make('search_commons','free','query','Search original Commons file metadata for a new concrete motif or venue query. Every candidate still needs original rights and visual review.','commons.commonsSearch'),
 make('search_wikidata','free','query','Search entity names with a new query; independently match the frozen venue name and coordinates before taking entity hints. No proof from entity metadata.','free_media.resolveEntity'),
 make('search_openverse','free','query','Search Openverse indexed image leads; never use aggregate license as proof. Resolve originals separately.','free_media.getOpenverse'),
 make('crawl_original_source','free','none','Continue the existing safe original-page crawler inventory; cannot fetch an arbitrary supplied URL.','completion.crawlVisualGap'),
 make('targeted_web_search','paid','question','Find original sources for a specific unresolved identity or distinctive context question through the existing source worker/firewall.','completion.augmentSources'),
 make('review_original_passages','paid','none','Review current exact original passages via the existing extraction and independent skeptic stages; mandatory witnesses remain included.','completion.generateDraft'),
 make('review_images','paid','none','Review eligible pending original images through byte preflight and independent visual worker.','completion.inspectImageBatch'),
 make('verify_geographic_identity','mixed','none','Continue existing geographic evidence reconciliation; if necessary use the existing targeted source worker with a host-derived location question. Never change frozen coordinates or assert location.','geography.reconcile / completion.augmentSources'),
 make('repair_editorial_copy','paid','none','Resume existing quality worker for a genuine copy or information objection; the worker controls proof and all paid stages.','quality.run'),
 make('premium_audit','paid','none','Resume existing quality worker when an independent audit is pending. No new approval authority.','quality.run')
]);
const BY_ID=new Map(CATALOG.map(x=>[x.id,x]));
const TARGETS=Object.freeze(['image_identity','image_availability','venue_identity','distinctive_place_context','premium_information','editorial_quality','existing_evidence']);
const SUCCESS=Object.freeze(['new_original_lead','new_image_metadata','new_verified_evidence','image_review_completed','identity_review_completed','copy_review_completed','premium_audit_completed','inventory_inspected']);
const CONDITIONS=Object.freeze(['always','previous_action_no_gain','previous_action_gained_evidence']);
const arr=x=>Array.isArray(x)?x:[];
const exact=(x,keys)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).sort().join('|')===[...keys].sort().join('|');
function plain(value,max,{empty=false}={}){
 if(typeof value!=='string'||value.length>max||(!empty&&!value.trim())||/[\u0000-\u001f\u007f]/u.test(value)||/https?:\/\/|file:\/|javascript:|data:|Bearer\s|sk-[A-Za-z0-9_-]{12,}/iu.test(value))throw Error('Invalid bounded coordinator text');
 return value.trim();
}
function catalogFor(built){
 const d=built?.diagnosis||built?.dossier?.diagnosis;
 if(!d||d.billing_blocked||d.premium_approved)return [];
 // Capabilities must actually have an adapter. Contextual readiness is
 // checked again by the host at action time; model cannot add tools.
 return CATALOG.filter(x=>{
  if(x.id==='crawl_original_source')return arr(d.free_work).some(k=>['links','new_originals','saved_photos'].includes(k));
  if(x.id==='review_images')return arr(d.unreviewed_image_ids).length>0;
  if(x.id==='review_original_passages')return arr(d.unused_original_ids).length>0;
  if(x.id==='verify_geographic_identity')return arr(d.blockers).some(k=>/geograph|identity|location/i.test(k))||arr(d.audit_objections).some(k=>k.geographic||k.topic==='place_identity_or_safety');
  if(x.id==='repair_editorial_copy'||x.id==='premium_audit')return d.machine_ready===true&&arr(d.open_actions).includes('premium_copy_information_or_audit');
  return true;
 }).map(({worker,...x})=>({...x,targets:[...TARGET_BY_TOOL[x.id]],success_conditions:[...validator.SUCCESS_BY_TOOL[x.id]]}));
}
const TARGET_BY_TOOL=Object.freeze({
 inspect_existing_evidence:['existing_evidence','image_identity','image_availability','venue_identity','distinctive_place_context','premium_information','editorial_quality'],
 recover_existing_images:['image_identity','image_availability'],search_commons:['image_identity','image_availability'],search_wikidata:['venue_identity','image_identity','image_availability'],search_openverse:['image_identity','image_availability'],crawl_original_source:['image_identity','image_availability'],targeted_web_search:['venue_identity','distinctive_place_context','premium_information'],review_original_passages:['venue_identity','distinctive_place_context','premium_information','existing_evidence'],review_images:['image_identity','image_availability'],verify_geographic_identity:['venue_identity'],repair_editorial_copy:['editorial_quality','premium_information'],premium_audit:['editorial_quality']});
function validateActionShape(action,allowed){
 const keys=['tool','target','query','question','evidence_refs','reason','success_condition','condition'];
 if(!exact(action,keys))throw Error('Unexpected coordinator action fields');
 const tool=BY_ID.get(action.tool);
 if(!tool||!allowed.some(x=>x.id===tool.id))throw Error('Unavailable coordinator tool');
 if(!TARGETS.includes(action.target)||!TARGET_BY_TOOL[tool.id].includes(action.target)||!SUCCESS.includes(action.success_condition)||!CONDITIONS.includes(action.condition))throw Error('Unknown or incompatible coordinator action enum');
 const query=plain(action.query,145,{empty:true}),question=plain(action.question,340,{empty:true});
 if(tool.parameters==='query'?(!query||question):tool.parameters==='question'?(!question||query):query||question)throw Error('Wrong parameters for coordinator tool');
 const refs=action.evidence_refs;
 if(!Array.isArray(refs)||refs.length>12||new Set(refs).size!==refs.length||refs.some(x=>typeof x!=='string'||!/^[a-z_]+_[a-f0-9]{64}$/u.test(x)))throw Error('Invalid action references');
 return {...action,query,question,reason:plain(action.reason,500),evidence_refs:[...refs]};
}
// Bind only host-supplied state. A model cannot set root, dir, place,
// budget, worker stage, owner, receipt, URL, authorizations or proof.
function bind({manifest,seed,built,root,p,index,row,media,report,checked,state={},history=[],env={}}){
 if(!mode.assertMode(manifest,seed,{env}))throw Error('Coordinator disabled');
 if(!Number.isSafeInteger(index)||index<0||!isDeepStrictEqual(seed.candidates?.[index],p)||
    built?.dossier?.place?.candidate_ref!==p.candidate_ref||report?.place_ref!==p.candidate_ref||
    row?.place_ref!==p.candidate_ref||media?.place_ref&&media.place_ref!==p.candidate_ref)throw Error('Coordinator host scope mismatch');
 if(built.diagnosis?.billing_blocked||built.diagnosis?.premium_approved)throw Error('Coordinator host not eligible');
 const dir=path.join(root,'places',String(index+1).padStart(3,'0'));
 const capabilities=catalogFor(built),refs=built.references;
 if(!(refs instanceof Map))throw Error('Missing host dossier references');
 const ctx={root,dir,p,index,row,media,report,checked,state,built,seed};
 function compile(action){
  const valid=validateActionShape(action,capabilities);
  for(const id of valid.evidence_refs)if(!refs.has(id))throw Error('Reference outside current dossier window');
  const semantic=validator.validate(valid,ctx);
  const query=valid.query?dedup.queryDecision(valid,built,{root,p}):null;
  const source=valid.tool==='targeted_web_search'?dedup.sourcePlan(valid,built,{dir}):
   valid.tool==='verify_geographic_identity'&&!(geo.geoConflict(row)&&geo.trustedLead(p))?dedup.sourcePlan(valid,built,{dir,question:geo.locationQuestion(p)}):null;
  if(source&&validator.unsafe(source.question))source.status='blocked_source_firewall';
  const identity=dedup.historyDecision(valid,built,history,{source});
  return Object.freeze({schema:VERSION,candidate_ref:p.candidate_ref,input_fingerprint:built.dossier.planning_fingerprint,
   action:Object.freeze({...valid,evidence_refs:Object.freeze(valid.evidence_refs)}),worker:BY_ID.get(valid.tool).worker,
   semantic,identity,query,source,authorizes_execution:false,publication_allowed:false});
 }
 function checkBound(command){
  if(command?.schema!==VERSION||command.candidate_ref!==p.candidate_ref||command.input_fingerprint!==built.dossier.planning_fingerprint||
     command.authorizes_execution!==false||command.publication_allowed!==false)throw Error('Unbound coordinator command');
  const bound=compile(command.action);
  if(command.worker!==bound.worker)throw Error('Coordinator worker mismatch');
  if(command.identity?.action_key!==bound.identity.action_key)throw Error('Coordinator action identity mismatch');
  return bound;
 }
 function blocked(bound){
  if(['unchanged_action_already_completed','existing_action_reconciliation'].includes(bound.identity.status))return bound.identity.status;
  if(bound.query&&['duplicate_or_unresolved_exact_query','duplicate_equivalent_query','deferred_existing_provider_backoff'].includes(bound.query.status))return bound.query.status;
  if(bound.source&&['no_distinct_paid_source_angle','blocked_source_firewall','existing_source_receipt_first'].includes(bound.source.status))return bound.source.status;
  return null;
 }
 function local(command){
  const bound=checkBound(command),a=bound.action,stop=blocked(bound);
  if(stop)return {status:stop,publication_allowed:false};
  if(a.tool==='inspect_existing_evidence')return {status:'inventory_inspected',blockers:built.diagnosis.blockers,inventory_counts:built.dossier.inventory_counts,publication_allowed:false};
  if(a.tool==='recover_existing_images'){
   const found=recovery.recover(root,p,report.sources,media,{includeMatched:require('./route-luna-r7-improvements.cjs').enabled(row)});
   // No promotion by the planner. Existing proof gate controls eligibility.
   return {status:'local_recovery_checked',candidates:found.filter(x=>completion.metadataReady(x)&&proof.licenseClaim(x)),publication_allowed:false};
  }
  throw Error('Nonlocal execution requires K8-K10; no live dispatch');
 }
 // Internal worker adapters accept only the bound state and validated
 // parameters. Non-local worker invocation is deliberately fixture-only
 // at K5; no default provider/charge function is reachable through it.
 async function dispatch(command,fixtures={},runtime=null){
  const bound=runtime?.replay===true?command:checkBound(command),a=bound.action,stop=blocked(bound);
  if(stop&&!(runtime?.replay===true&&stop==='existing_source_receipt_first'))return {status:stop,publication_allowed:false};
  if(BY_ID.get(a.tool).cost==='local')return local(command);
  const deny=async()=>{throw Error('Live provider / paid call forbidden in K5 offline adapter');};
  const pay=runtime?.pay||deny,fetchPage=runtime?.fetchPage||deny,fetchImpl=runtime?.fetchImpl||deny;
  const remaining=runtime?.remaining||(()=>built.dossier.resources.remaining_usd);
  const get=name=>{if(typeof fixtures[name]!=='function')throw Error('Missing offline fixture: '+name);return fixtures[name];};
  const sourceWorker=(need,question)=>get('augmentSources')(root,dir,p,row,wall.nextPaidRound(dir,1),pay,{researchNeed:need,researchQuestion:bound.source?.question||question,excludedSourceStrategies:bound.source?.excluded_strategies||[],coordinatorQuestion:true,allowReadyEnrichment:checked?.automatic_card_ready===true,fetchPage});
  const canonicalQuery=bound.query?.canonical_query||a.query;
  switch(a.tool){
   case 'search_commons':{
    const search=get('commonsSearch'),key=memory.textKey(canonicalQuery);
    const raw=await memory.metadata(root,p,'image',key,()=>search(canonicalQuery,{count:25,...(runtime?{contact:process.env.ROUTE_WIKIMEDIA_CONTACT,fetchImpl}:{})}),{allowFreeImageRetry:true,rememberKey:true});
    const candidates=commons.fromApi(raw,p).map(x=>recovery.lead(p,x,report.sources)||x).filter(x=>completion.metadataReady(x)&&proof.licenseClaim(x));
    return {status:'original_metadata_leads',candidates,publication_allowed:false};
   }
   case 'search_wikidata':{
    // Match against original p, never a copy with invented name/coordinates.
    const resolveEntity=get('resolveEntity');
    const entity=await memory.metadata(root,p,'image','wikidata:coordinator:'+memory.textKey(canonicalQuery),()=>resolveEntity(p,{queryTerms:[canonicalQuery],skipDirect:true,...(runtime?{}:{request:deny})}),{rememberKey:true});
    const matched=entity&&broad.isMatchedEntity(p,entity)&&!broad.historicalEndedEntity(entity);
    const hints=matched?broad.entityHints(p,entity):null,candidates=[];
    if(runtime&&hints){
     for(const plan of broad.commonsPlan(hints.images,{maxCategories:2})){
      if(require('./route-luna-time-budget.cjs').expired())break;
      try{
       const raw=await memory.metadata(root,p,'image','commons:'+memory.normalizeUrl(plan.url),()=>get('getCommons')(plan.url,{contact:process.env.ROUTE_WIKIMEDIA_CONTACT,fetchImpl}),{allowFreeImageRetry:true,rememberKey:true});
       for(const item of broad.directCandidates(raw,p,plan.kind,new Date().toISOString())){
        const candidate=recovery.lead(p,item,report.sources)||item;
        if(completion.metadataReady(candidate)&&proof.licenseClaim(candidate))candidates.push(candidate);
       }
      }catch(error){if(!['LOCAL_SEARCH_ALREADY_ATTEMPTED','FREE_IMAGE_PROVIDER_BACKOFF'].includes(error.code))throw error;}
     }
    }
    return {status:matched?'entity_leads':'no_matched_entity',hints,candidates,publication_allowed:false};
   }
   case 'search_openverse':{
    const search=get('getOpenverse'),url=broad.openverseUrl(canonicalQuery),key='openverse:'+memory.normalizeUrl(url);
    const raw=await memory.metadata(root,p,'image',key,()=>search(url,{fetchImpl}),{allowFreeImageRetry:true,rememberKey:true});
    const leads=broad.openverseCandidates(raw,p).map(x=>({source_url:x.source_url,file_title:x.file_title,needs_original_rights_and_venue_identity_verification:true}));
    // An index hit is not original metadata. Only resolve canonical Commons
    // file pages using the existing per-file journal and original worker.
    // Other landing pages remain unverified leads, never candidates.
    const candidates=[],pending=[],seen=new Set(),fileIdentity=require('./route-photo-assignment.cjs').fileIdentity;
    for(const lead of leads){
      if(!proof.commonsFile(lead.source_url))continue;
      const id=fileIdentity(lead.source_url);
      if(!id||seen.has(id))continue;seen.add(id);
      const k='file:'+id;
      if(typeof fixtures.fetchCommonsFile!=='function'){pending.push(lead.source_url);continue;}
      if(memory.freeMetadataWork(root,p,k)!=='open'&&!(runtime&&memory.lookup(root,p,'image',k)?.result))continue;
      try{
        const originals=await memory.metadata(root,p,'image',k,()=>fixtures.fetchCommonsFile(lead.source_url,p,{getCommons:runtime?(url,options)=>get('getCommons')(url,{...options,fetchImpl}):deny}),{allowFreeImageRetry:true});
        for(const x of Array.isArray(originals)?originals:[]){
          if(fileIdentity(x.source_url)!==id)continue;
          const item=recovery.lead(p,x,report.sources)||x;
          if(completion.metadataReady(item)&&proof.licenseClaim(item)&&!candidates.some(y=>y.id===item.id))candidates.push(item);
        }
      }catch(e){if(memory.freeMetadataWork(root,p,k)!=='done')pending.push(lead.source_url);}
    }
    return {status:'unverified_index_leads',leads,candidates,pending_original_files:pending,publication_allowed:false};
   }
   case 'crawl_original_source':
    return get('crawlVisualGap')(root,dir,p,media,row,runtime?{}:{crawlFn:deny});
   case 'targeted_web_search':
    if(!['venue_identity','distinctive_place_context','premium_information'].includes(a.target))throw Error('Source action not a supported current research need');
    return sourceWorker([a.target==='venue_identity'?'venue_identity':'distinctive_place_context'],a.question);
   case 'review_original_passages':{
    const evidence=ai.collectEvidence(report,{all:true});
    return get('generateDraft')(root,dir,p,row,evidence,pay,{budgetUsd:remaining()});
   }
   case 'review_images':
    return get('inspectImageBatch')(root,dir,p,media,row,pay,runtime?.makeVisualCall||deny,{budgetUsd:remaining()});
   case 'verify_geographic_identity':
    if(geo.geoConflict(row)&&geo.trustedLead(p))return get('reconcile')(root,dir,p,row,{fetchPage});
    return sourceWorker(['venue_identity'],geo.locationQuestion(p));
   case 'repair_editorial_copy':
   case 'premium_audit':
    // K10 wires actual quality.run on host-owned pool/rows/proofs, restricted
    // to this index; no arbitrary model-provided sections or audit bypass.
    // The existing worker signature is preserved. K10 must supply the
    // complete host cohort (including duplicate checks and real proofs).
    const rows=runtime?.rows||seed.candidates.map((_,i)=>i===index?row:null),proofs=runtime?.proofs||seed.candidates.map((_,i)=>i===index?checked:null);
    if(runtime&&(rows.length!==seed.candidates.length||proofs.length!==rows.length||rows[index]!==row||rows.some((r,i)=>r?.place_ref!==seed.candidates[i].candidate_ref)))throw Error('Coordinator requires complete frozen cohort');
    return get('qualityRun')(root,runtime?.pool||seed,rows,proofs,{goal:seed.goal||seed.candidates.length,onlyIndices:[index],allowPartial:true,finalFixedCohort:true,charge:pay,remaining:runtime?remaining:()=>0,...(runtime?{onRefusal:runtime.onRefusal}:{deepSources:deny,reextract:deny})});
   default:throw Error('No adapter');
  }
 }
 function compilePlan(plan){
  if(plan?.schema!==require('./route-luna-research-coordinator.cjs').VERSION||plan.catalog_version!==VERSION||plan.candidate_ref!==p.candidate_ref||plan.input_fingerprint!==built.dossier.planning_fingerprint||plan.dossier_fingerprint!==built.dossier.fingerprint||plan.window!==built.dossier.window||plan.validated_shape_only!==true||plan.authorizes_paid_request!==false||plan.publication_allowed!==false||!Array.isArray(plan.actions))throw Error('Unbound coordinator plan');
  validator.refsFor({evidence_refs:plan.evidence_refs},built,p,report);
  if(dedup.comparePlan(plan.actions,built).length)throw Error('Semantically duplicate actions in plan');
  return {plan_identity:dedup.planningIdentity(built),commands:plan.actions.map(compile),publication_allowed:false,authorizes_execution:false};
 }
 function live(command,{authorization,actionId,rows,proofs,pool,remaining,pay,onRefusal,replay=false}={}){
  const finance=require('./route-luna-coordinator-finance.cjs'),checkpoint=require('./route-luna-coordinator-memory.cjs');
  if(!authorization)throw Error('Coordinator live dispatch locked pending K6-K11; missing host authorization');
  mode.assertMode(authorization.manifest,authorization.seed,{execution:true});
  if(authorization.root!==path.resolve(root)||authorization.index!==index||!isDeepStrictEqual(authorization.p,p)||finance.owner(authorization.root)!==authorization.token)throw Error('Coordinator live host mismatch');
  const saved=checkpoint.view(authorization.dir,checkpoint.load(authorization)).actions.get(actionId);
  if(!saved||saved.outcome||finance.hash(saved.intent.command)!==finance.hash(command))throw Error('Coordinator live action has no exact durable intent');
  if(typeof remaining!=='function'||typeof pay!=='function')throw Error('Coordinator needs existing financial gate');
  const safe=require('./route-source-research.cjs'),pinned=require('./route-public-https.cjs').pinnedFetch;
  const clock=require('./route-luna-time-budget.cjs');
  const fetchImpl=(url,options)=>{if(clock.expired())throw Object.assign(Error('Coordinator time exhausted'),{code:'HTTP_REQUEST_BUDGET_EXHAUSTED'});return pinned(url,options);};
  const fetchPage=(url,options)=>safe.safeFetch(url,{...options,fetchImpl});
  const real={commonsSearch:commons.commonsSearch,resolveEntity:(place,options)=>broad.resolveEntity(place,{...options,request:(url,opts)=>{if(clock.expired())throw Object.assign(Error('Coordinator time exhausted'),{code:'HTTP_REQUEST_BUDGET_EXHAUSTED'});return require('./route-smart-source-discovery.cjs').getWikidata(url,opts);}}),getOpenverse:broad.getOpenverse,getCommons:broad.getCommons,
   fetchCommonsFile:completion.fetchCommonsFile,crawlVisualGap:completion.crawlVisualGap,augmentSources:completion.augmentSources,
   generateDraft:completion.generateDraft,inspectImageBatch:completion.inspectImageBatch,reconcile:geo.reconcile,
   qualityRun:require('./route-luna-quality-pass.cjs').run};
  return dispatch(command,real,{remaining,pay,fetchPage,fetchImpl,rows,proofs,pool,onRefusal,replay,makeVisualCall:require('../route-luna-five-sequential.cjs').visualCallFor(pool)});
 }
 return Object.freeze({capabilities,compile,compilePlan,local,offline:(command,fixtures)=>dispatch(command,fixtures),live});
}
module.exports={VERSION,CATALOG,TARGETS,SUCCESS,CONDITIONS,validateActionShape,catalogFor,bind};

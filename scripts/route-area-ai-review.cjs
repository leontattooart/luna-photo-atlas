#!/usr/bin/env node
'use strict';
// ROUTE. Offline by default. Paid AI requires TWO explicit opt-in flags,
// a supplied budget and a server-side secret. Never writes Supabase or approves.
const fs=require('node:fs'),path=require('node:path');
const {read,atomic,lock}=require('./route-area-review.cjs');
const {sha}=require('./lib/route-area-review.cjs');
const {PRICES}=require('./lib/route-editorial-ai.cjs');
const ai=require('./lib/route-area-ai.cjs');
const {photoGap,buildPhotoCall,validatePhotos}=require('./lib/route-photo-assignment.cjs');
function parse(argv){
  const o={batch:1,ai:'off',allowPaidAi:false,evidenceFirst:false,allowPartialEvidence:false,includeSparse:false,offset:0,maxPlaces:20,
    maxRequests:40,model:'gpt-6.1-sol',photoModel:'gpt-6.1-terra'};
  const valid=['--photo-reviews','--workdir','--batch','--ai','--allow-paid-ai','--budget-usd',
    '--max-places','--max-requests','--model','--photo-model','--offset'];
  for(let i=0;i<argv.length;i++){
    const flag=argv[i]==='--skeptic-model'?'--photo-model':argv[i];
    if(flag==='--allow-paid-ai'){o.allowPaidAi=true;continue;}
    if(flag==='--evidence-first'){o.evidenceFirst=true;continue;}
    if(flag==='--allow-partial-evidence'){o.allowPartialEvidence=true;continue;}
    if(flag==='--include-sparse'){o.includeSparse=true;continue;}
    if(!valid.includes(flag))throw Error('Unbekannte KI-Option '+flag);
    const value=argv[++i];
    if(!value||value.startsWith('--'))throw Error('Wert für '+flag+' fehlt.');
    const property={'--photo-reviews':'photoReviews','--workdir':'workdir','--batch':'batch','--ai':'ai',
      '--budget-usd':'budgetUsd','--max-places':'maxPlaces',
      '--max-requests':'maxRequests','--model':'model',
      '--photo-model':'photoModel','--offset':'offset'}[flag];
    o[property]=['batch','maxPlaces','maxRequests','budgetUsd','offset'].includes(property)?
      Number(value):value;
  }
  if(!o.workdir||!Number.isInteger(o.batch)||o.batch<1||o.batch>5||
    !['off','openai'].includes(o.ai)||!Number.isInteger(o.maxPlaces)||
    o.maxPlaces<1||o.maxPlaces>20||!Number.isInteger(o.offset)||
    o.offset<0||o.offset>19||o.offset+o.maxPlaces>20||!Number.isInteger(o.maxRequests)||
    o.maxRequests<1||o.maxRequests>40)
    throw Error('Usage: --workdir DIR --batch 1..5 [--ai off|openai --allow-paid-ai --budget-usd USD] [--max-places 1..20] [--max-requests 1..40].');
  if(o.ai==='off'&&(o.allowPaidAi||o.budgetUsd!==undefined||o.evidenceFirst||o.allowPartialEvidence||o.includeSparse||o.offset!==0))
    throw Error('Budget/Bezahlfreigabe ohne --ai openai unzulässig.');
  if(o.ai==='openai'&&(!o.allowPaidAi||!Number.isFinite(o.budgetUsd)||
     o.budgetUsd<=0||o.budgetUsd>100||!PRICES[o.model]||!PRICES[o.photoModel]))
    throw Error('Kostenpflichtige KI nur mit --allow-paid-ai, explizitem Budget (0-100 USD) und bekannten Modellen.');
  if(o.includeSparse&&o.evidenceFirst)
    throw Error('--include-sparse cannot be combined with --evidence-first.');
  if(o.allowPartialEvidence&&!o.evidenceFirst)
    throw Error('--allow-partial-evidence requires explicit --evidence-first.');
  return o;
}
function inputs(opt){
  const dir=path.resolve(opt.workdir);
  const poolFile=path.join(dir,'pool.json');
  const backlogFile=path.join(dir,'research-backlog.json');
  const sourceFile=path.join(dir,'source-batch-'+String(opt.batch).padStart(2,'0')+'.json');
  if(!fs.existsSync(poolFile)||!fs.existsSync(backlogFile))
    throw Error('Gebiets-Pool und Recherche-Backlog fehlen.');
  const pool=read(poolFile),backlog=read(backlogFile);
  if(pool.schema!==1||backlog.schema!==1||pool.area_id!==backlog.area_id||
     pool.publication_allowed!==false||backlog.publication_allowed!==false)
    throw Error('Inkonsistenter oder freigeschalteter Recherche-Pool.');
  const batch=backlog.batches?.[opt.batch-1];
  if(!batch||!Array.isArray(batch.place_refs)||batch.place_refs.length>20||
     new Set(batch.place_refs).size!==batch.place_refs.length)
    throw Error('Ungültige Recherchecharge.');
  if(!fs.existsSync(sourceFile))return {dir,pool,backlog,batch,
    source:null,sourceFile,sourceSha:null};
  const source=read(sourceFile);
  if(source.schema!==1||source.area_id!==pool.area_id||
     source.batch_number!==opt.batch||source.publication_allowed!==false||
     !['complete','paused_request_budget'].includes(source.status)||
     !Array.isArray(source.reports)||
     source.reports.length!==batch.place_refs.length||
     source.reports.some((r,i)=>r.place_ref!==batch.place_refs[i]))
    throw Error('Quellenbericht stimmt nicht mit dem Recherchegebiet überein.');
  return {dir,pool,backlog,batch,source,sourceFile,sourceSha:sha(fs.readFileSync(sourceFile))};
}
function costs(ledger){
  const entries=Object.values(ledger.entries),settled=e=>['settled','settled_unusable'].includes(e.status);
  return {confirmed_usd:Number(entries.filter(settled)
      .reduce((s,e)=>s+e.cost_usd,0).toFixed(6)),
    reserved_or_confirmed_usd:Number(entries.reduce((s,e)=>s+
      (settled(e)?e.cost_usd:e.reserved_max_usd),0).toFixed(6)),
    unsettled_reservations:entries.filter(e=>!settled(e)).length,
    calls_settled:entries.filter(settled).length,
    by_role_usd:Object.fromEntries([['Sol','extract'],['Terra','photos']].map(([name,stage])=>
      [name,Number(entries.filter(e=>e.stage===stage&&settled(e))
        .reduce((sum,e)=>sum+e.cost_usd,0).toFixed(6))]))};
}
function candidate(place,source,{lunaCompact=false}={}){
  const evidence=lunaCompact?ai.lunaEvidence(source):ai.collectEvidence(source);
  return {place_ref:place.candidate_ref,place_name:place.name,
    evidence_count:evidence.length,evidence,
    sources_available:source.sources?.length||0};
}
async function execute(opt,{requestFn=ai.callOpenAI,apiKey=process.env.OPENAI_API_KEY,
  now=()=>Date.now()}={}){
  const o={...opt},data=inputs(o);
  const dynamic=o.lunaCompact===true&&typeof o.lunaRemainingUsd==='function'&&typeof o.lunaMayBeginPaid==='function';
  if(dynamic&&(!o.allowPaidAi||!Number.isFinite(o.budgetUsd)||o.budgetUsd<0||o.budgetUsd>100))throw Error('Invalid Luna remaining allowance');
  if(o.ai==='off')return {schema:1,area_id:data.pool.area_id,
    mode:'offline_ai_off',planned_places:Math.min(data.batch.place_refs.length,o.maxPlaces),
    actual_api_calls:0,cost_usd:0,publication_allowed:false};
  if(!apiKey)throw Error('OPENAI_API_KEY fehlt. Kein kostenpflichtiger Aufruf.');
  if(!data.source)throw Error('Für KI fehlt die echte Quellencharge; keine synthetische Recherche.');
  const candidates=new Map(data.pool.candidates.map(x=>[x.candidate_ref,x]));
  const reports=new Map(data.source.reports.map(x=>[x.place_ref,x]));
  const allTasks=data.batch.place_refs.map(ref=>{
    if(!candidates.has(ref)||!reports.has(ref))throw Error('Unbekannte POI-ID '+ref);
    return candidate(candidates.get(ref),reports.get(ref),{lunaCompact:o.lunaCompact===true});
  });
  // Optional five-POI quality pilot: choose the first five identities in the
  // existing canonical queue which actually have machine-valid original
  // source excerpts. Never make paid calls on missing-evidence candidates.
  // Do not silently lower the agreed target if the source fetch is too weak.
  const eligible=o.evidenceFirst?allTasks.filter(t=>t.evidence_count>0):allTasks;
  if(o.evidenceFirst&&!o.allowPartialEvidence&&eligible.length<o.offset+o.maxPlaces)
    throw Error('Nur '+eligible.length+' von '+(o.offset+o.maxPlaces)+
      ' gewünschten Orten haben valide Originalquellenbelege. Keine kostenpflichtigen KI-Aufrufe.');
  const stages=o.stages||['extract','photos'];
  if(!Array.isArray(stages)||stages.length<1||stages.length>2||
     new Set(stages).size!==stages.length||stages.some(x=>!['extract','photos'].includes(x)))
    throw Error('Invalid AI stages');
  const tasks=eligible.slice(o.offset,o.offset+o.maxPlaces);
  const id=String(o.batch).padStart(2,'0');
  const mediaPath=path.join(data.dir,'media-batch-'+id+'.json');
  const media=fs.existsSync(mediaPath)?read(mediaPath):null;
  if(media&&(media.area_id!==data.pool.area_id||media.batch_number!==o.batch||
     media.input?.pool_sha256!==sha(fs.readFileSync(path.join(data.dir,'pool.json')))||
     media.input?.backlog_sha256!==sha(fs.readFileSync(path.join(data.dir,'research-backlog.json')))))
    throw Error('Free photo report belongs to another job');
  const free=new Map((media?.reports||[]).map(r=>[r.place_ref,r]));
  const reviews=o.photoReviews?read(path.resolve(o.photoReviews)):{};
  const ledgerFile=path.join(data.dir,'ai-ledger-'+id+'.json');
  const outputFile=path.join(data.dir,'ai-batch-'+id+'.json');
  const inputFingerprint=ai.hash(JSON.stringify({area_id:data.pool.area_id,
    source_sha256:data.sourceSha,prompt_version:ai.PROMPT_VERSION,
    model:o.model,photo_model:o.photoModel}));
  const release=lock(data.dir);
  try{
    const ledger=fs.existsSync(ledgerFile)?read(ledgerFile):{
      schema:1,input_fingerprint:inputFingerprint,budget_usd:o.budgetUsd,entries:{}};
    if(ledger.schema!==1||ledger.input_fingerprint!==inputFingerprint||
       (!dynamic&&ledger.budget_usd!==o.budgetUsd)||!Number.isFinite(ledger.budget_usd)||ledger.budget_usd<0||!ledger.entries||
       Array.isArray(ledger.entries))
      throw Error('KI-Ledger unterscheidet sich von Quellen, Modellen oder Budget. Nicht mischen.');
    // No retry after an uncertain charge: require manual reconciliation.
    for(const entry of Object.values(ledger.entries)){
      if(!['reserved','unknown_charge_requires_manual_reconciliation','settled',...(o.lunaSettleUnusable===true&&dynamic?['settled_unusable']:[])].includes(entry.status)||
         !Number.isFinite(entry.reserved_max_usd)||entry.reserved_max_usd<0)
        throw Error('Invalid reservation in job ledger');
    }
    const places=[];let newCalls=0,stopped=false;
    for(const item of tasks){
      const result={place_ref:item.place_ref,name:item.place_name,
        source_pages:item.sources_available,evidence_count:item.evidence_count,
        extraction:null,photo_search:null,stage_status:'needs_human_review',publication_allowed:false};
      const place=candidates.get(item.place_ref);
      const photos=free.get(item.place_ref);
      const gap=photos?photoGap(photos,reviews[item.place_ref]||[]):null;
      result.photo_gap=gap;
      result.photo_status=!gap?'awaiting_free_search':!gap.needs_search?(gap.reviewed_sufficient?'sufficient':'free_candidates_to_review'):
        media.status!=='complete'?'awaiting_free_search':
        photos.errors?.length&&!photos.completed_queries?.some(q=>q.status!=='error')?'free_search_failed':
        'needs_search';
      for(const stage of stages){
        if(stage==='extract'&&!item.evidence.length&&!o.includeSparse)continue;
        if(stage==='photos'&&result.photo_status!=='needs_search')continue;
        // An existing same-place extraction was already funded using the
        // immutable source file. Reconstruct its exact evidence, never pay
        // for the same stage just because the input format changed.
        const previousExtract=stage==='extract'&&o.lunaCompact===true?
          Object.values(ledger.entries).find(e=>e.stage==='extract'&&e.place_ref===item.place_ref):null;
        if(previousExtract){
          item.evidence=Array.isArray(previousExtract.evidence_ids)?
            ai.evidenceByIds(reports.get(item.place_ref),previousExtract.evidence_ids):
            ai.collectEvidence(reports.get(item.place_ref));
        }
        const compact=stage==='extract'&&o.lunaCompact===true&&!previousExtract;
        const extractCall=evidence=>ai.buildCall('extract',place,evidence,null,{
          model:o.model,allowSparse:o.includeSparse,
          expandedLunaEvidence:o.lunaCompact===true,compactDraft:compact,...(o.activityDurations===true?{activityDurations:true}:{})});
        let plannedCall;
        if(compact&&dynamic){
          const plan=ai.planLunaEvidence(reports.get(item.place_ref),place,{budgetUsd:o.lunaRemainingUsd(),build:extractCall});
          item.evidence=plan.evidence;
          result.evidence_count=item.evidence.length;
          result.original_evidence_inventory_count=plan.inventory_count;
          result.original_evidence_omitted_count=plan.omitted_count;
          result.original_evidence_window_shrunk=plan.window_shrunk;
          plannedCall=plan.call;
          if(!plannedCall){
            result.deferred_status=plan.window_failure==='context_unfit'?'context_unfit':'budget_exhausted';
            result.stage_status=result.deferred_status==='context_unfit'?'needs_complete_context_window':'needs_human_review_budget_or_request_limit';
            result.error=result.deferred_status==='context_unfit'?'Original evidence window cannot fit model context without losing required material':'No affordable complete extraction window';
            stopped=true;continue;
          }
        }
        const call=stage==='extract'?(plannedCall||extractCall(item.evidence)):buildPhotoCall(place,photos,gap,o.photoModel);
        const key=call.request_sha256;
        const prior=previousExtract||(stage==='photos'?Object.values(ledger.entries).find(e=>e.stage==='photos'&&e.place_ref===item.place_ref):ledger.entries[key]);
        let output;
        if(prior){
          if(prior.place_ref!==item.place_ref||
             prior.stage!==stage)throw Error('KI-Cache-/Ledger-Konflikt.');
          if(prior.status!=='settled'){
            result.stage_status='previous_charge_reserved_no_retry';
            if(stage==='photos')result.photo_status='previous_charge_reserved_no_retry';
            result.error=prior.error||'Existing reservation';
            result.deferred_status=prior.status==='settled_unusable'?'unusable_paid':'reserved_unknown';
            stopped=true;continue;
          }
          output=prior.output;
        }else{
          // In Luna the central ledger already includes all old batch
          // receipts. Only NEW reservations consume current remaining funds.
          const left=dynamic?o.lunaRemainingUsd():o.budgetUsd-costs(ledger).reserved_or_confirmed_usd;
          const exact=dynamic&&typeof o.lunaCheckExactStage==='function'?o.lunaCheckExactStage(stage,call):null;
          const timeOk=(!dynamic||o.lunaMayBeginPaid())&&exact?.status!=='time_budget_exhausted';
          const safeLedger=!dynamic||!Object.values(ledger.entries).some(x=>x.status!=='settled'&&!(o.lunaSettleUnusable===true&&x.status==='settled_unusable'));
          if(exact?.fits===false||!timeOk||!safeLedger||newCalls>=o.maxRequests||!Number.isFinite(left)||
            call.reservation_usd>left+1e-9){
            result.deferred_status=!safeLedger?'reserved_unknown':!timeOk?'time_budget_exhausted':'budget_exhausted';
            result.stage_status='needs_human_review_budget_or_request_limit';
            if(stage==='photos')result.photo_status='deferred_budget_or_request_limit';
            stopped=true;continue;
          }
          ledger.entries[key]={place_ref:item.place_ref,stage,
            model:call.payload.model,request_sha256:key,
            prompt_version:ai.PROMPT_VERSION,
            ...(stage==='extract'?{evidence_ids:item.evidence.map(x=>x.evidence_id)}:{}),
            reserved_max_usd:call.reservation_usd,status:'reserved',
            created_at:new Date(now()).toISOString()};
          atomic(ledgerFile,ledger); // durable reservation before network
          newCalls++;
          let response;
          try{
            response=await requestFn(call,{apiKey});
            output=response.output;
            // Validate BEFORE settling a possibly billable provider request.
            if(stage==='extract')ai.validExtract(output,item.evidence);
            else output=validatePhotos(output,response.sources);
            if(!Number.isFinite(response.cost_usd)||response.cost_usd<0||
               response.cost_usd>call.reservation_usd+1e-9)
              throw Error('API-Abrechnung liegt über reservierter Grenze.');
          }catch(error){
            // A completed, priced response can be unusable locally or at
            // provider JSON parsing. Only known text-only Luna costs settle;
            // otherwise retain the full unknown charge reservation.
            if(o.lunaSettleUnusable===true&&dynamic&&stage==='extract'&&!call.payload.tools?.length){
              const receipt=error.provider_receipt;
              const usage=response?.usage||receipt?.usage;
              const id=response?.response_id||receipt?.response_id;
              try{
                if(!id||!Number.isFinite(usage?.input_tokens)||usage.input_tokens<0||
                   !Number.isFinite(usage?.output_tokens)||usage.output_tokens<0)throw Error('Missing reliable usage');
                const cost=response?.cost_usd??require('./lib/route-editorial-ai.cjs').actualUsd(usage,call.payload.model);
                if(!Number.isFinite(cost)||cost<0||cost>call.reservation_usd+1e-9)throw Error('Unsafe cost');
                ledger.entries[key]={...ledger.entries[key],status:'settled_unusable',cost_usd:cost,
                  error:String(error.message||error).slice(0,240),
                  provider_receipt:receipt||{response_id:id,usage},settled_at:new Date(now()).toISOString()};
                atomic(ledgerFile,ledger);
                result.stage_status='settled_unusable';result.deferred_status='unusable_paid';result.error=ledger.entries[key].error;
                stopped=true;continue;
              }catch{/* genuine uncertainty stays reserved */}
            }
            ledger.entries[key].status='unknown_charge_requires_manual_reconciliation';
            ledger.entries[key].error=String(error.message||error).slice(0,240);
            if(error.provider_receipt)ledger.entries[key].provider_receipt=error.provider_receipt;
            atomic(ledgerFile,ledger);
            result.stage_status='needs_human_review_provider_or_validation_error';
            result.error=ledger.entries[key].error;
            if(stage==='photos')result.photo_status='provider_or_validation_error';
            stopped=true;continue;
          }
          ledger.entries[key]={...ledger.entries[key],status:'settled',
            cost_usd:response.cost_usd,usage:response.usage||null,
            response_id:response.response_id||null,output,
            settled_at:new Date(now()).toISOString()};
          atomic(ledgerFile,ledger);
        }
        if(stage==='extract'){
          result.extraction=ai.validExtract(output,item.evidence);
          result.extraction_evidence_ids=item.evidence.map(x=>x.evidence_id);
          result.evidence_count=item.evidence.length;
        }
        else {result.photo_search=output;result.photo_status=output.photos.length?'candidates_to_review':'gap_unresolved';}
        result.stage_status=result.extraction?'extraction_only_unverified':'no_source_evidence';
      }
      places.push(result);

    }
    const billing=costs(ledger);
    const report={schema:1,engine:'ROUTE Sol facts and conditional Terra photos v2',
      area_id:data.pool.area_id,batch_number:o.batch,
      status:stopped?'paused_needs_human_review':
        o.allowPartialEvidence&&tasks.length<o.maxPlaces?
        'complete_partial_unverified':'complete_unverified',
      generated_at:new Date(now()).toISOString(),
      input:{source_sha256:data.sourceSha,prompt_version:ai.PROMPT_VERSION,
        input_fingerprint:inputFingerprint},
      models:{extract:o.model,photos:o.photoModel},
      limits:{max_places:o.maxPlaces,offset:o.offset,
        max_requests:o.maxRequests,budget_usd:o.budgetUsd,
        evidence_first:o.evidenceFirst,allow_partial_evidence:o.allowPartialEvidence,
        include_sparse_draft:o.includeSparse},
      selection:{method:o.evidenceFirst?'first_valid_original_source_evidence_in_canonical_queue':
        o.includeSparse?'explicit_five_draft_cohort_including_source_gaps':'first_in_canonical_queue',
        requested:o.maxPlaces,selected:o.offset>=eligible.length?0:tasks.length,
        intentionally_unchecked_due_to_missing_evidence:o.maxPlaces-tasks.length,
        eligible_source_backed_places:allTasks.filter(t=>t.evidence_count>0).length,
        selected_place_refs:tasks.map(t=>t.place_ref)},
      counts:{places_targeted:o.maxPlaces,places_requested:tasks.length,
        places_missing_source_backed_audit:o.maxPlaces-tasks.length,
        places_reported:places.length,
        places_without_evidence:places.filter(x=>!x.evidence_count).length,
        photo_searches:places.filter(x=>x.photo_search).length,
        extracted_fact_candidates:places.reduce((n,p)=>n+(p.extraction?.facts.length||0),0),
        photo_candidates:places.reduce((n,p)=>n+(p.photo_search?.photos.length||0),0),
        new_provider_calls:newCalls,verified_facts:0,approved_images:0,approved_places:0},
      billing,places,publication_allowed:false,
      warning:'KI-Antworten sind Entwürfe. Leere Quellen ergeben nur neutralen OSM-basierten Minimaltext; keine gestützten Detailfakten. Kein menschlicher Faktencheck, Herausgeber-/Bildrecht-/Zutritt freigegeben.'};
    atomic(outputFile,report);
    return report;
  }finally{release();}
}
if(require.main===module){
  let o;
  try{o=parse(process.argv.slice(2));}catch(e){console.error('ROUTE AI:',e.message);process.exitCode=1;}
  if(o)execute(o).then(r=>console.log('ROUTE KI:',JSON.stringify(r.counts||r)))
    .catch(e=>{console.error('ROUTE AI:',e.message);process.exitCode=1;});
}
module.exports={parse,inputs,costs,candidate,execute};

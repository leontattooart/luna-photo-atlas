#!/usr/bin/env node
'use strict';
// ROUTE discovery stage: explicit --fetch for free metadata, optional double
// opt-in for paid Luna, durable per-place ledger, no direct publishing.
// Every URL still passes the existing safeFetch/robots and fact-review stages.
const fs=require('node:fs'),path=require('node:path');
const {atomic,read,lock}=require('./route-area-review.cjs');
const {sha}=require('./lib/route-area-review.cjs');
const d=require('./lib/route-smart-source-discovery.cjs');
function parse(argv){
  const o={batch:1,mode:'off',fetch:false,allowPaidDiscovery:false,
    maxWikidataRequests:48,maxSearches:5,budgetUsd:undefined,overture:null};
  const fields={'--workdir':'workdir','--batch':'batch','--sources':'sources',
    '--mode':'mode','--max-wikidata-requests':'maxWikidataRequests',
    '--max-searches':'maxSearches','--budget-usd':'budgetUsd',
    '--overture':'overture'};
  for(let i=0;i<argv.length;i++){
    const f=argv[i];
    if(f==='--fetch'){o.fetch=true;continue;}
    if(f==='--allow-paid-discovery'){o.allowPaidDiscovery=true;continue;}
    if(!fields[f])throw Error('Unbekannte Quellenentdeckung-Option: '+f);
    const v=argv[++i];
    if(!v||v.startsWith('--'))throw Error('Fehlender Wert: '+f);
    const key=fields[f];
    o[key]=['batch','maxWikidataRequests','maxSearches','budgetUsd']
      .includes(key)?Number(v):v;
  }
  if(!o.workdir||!Number.isInteger(o.batch)||o.batch<1||o.batch>5||
    !['off','wikidata','luna'].includes(o.mode)||
    !Number.isInteger(o.maxWikidataRequests)||o.maxWikidataRequests<1||
    o.maxWikidataRequests>60||!Number.isInteger(o.maxSearches)||
    o.maxSearches<1||o.maxSearches>20)
    throw Error('Usage: --workdir DIR [--fetch --mode wikidata|luna] [--allow-paid-discovery --budget-usd USD --max-searches N]');
  if(o.mode==='off'&&(o.allowPaidDiscovery||o.budgetUsd!==undefined))
    throw Error('Bezahlfreigabe im Offline-Modus verboten.');
  if(o.mode==='luna'&&(!o.fetch||!o.allowPaidDiscovery||
     !Number.isFinite(o.budgetUsd)||o.budgetUsd<=0||
     o.budgetUsd>2))
    throw Error('Luna-Websuche nur mit --fetch --mode luna --allow-paid-discovery --budget-usd 0..2.');
  if(o.mode!=='luna'&&(o.allowPaidDiscovery||o.budgetUsd!==undefined))
    throw Error('Bezahloptionen nur mit expliziter Luna-Websuche erlaubt.');
  return o;
}
function getInput(opt){
  const dir=path.resolve(opt.workdir),poolFile=path.join(dir,'pool.json'),
    backlogFile=path.join(dir,'research-backlog.json');
  const pool=read(poolFile),backlog=read(backlogFile);
  if(pool.schema!==1||backlog.schema!==1||pool.area_id!==backlog.area_id||
     pool.publication_allowed!==false||backlog.publication_allowed!==false)
    throw Error('Gebiets-Pool und Backlog ungültig oder freigegeben.');
  const batch=backlog.batches?.[opt.batch-1];
  if(!batch||!Array.isArray(batch.place_refs)||batch.place_refs.length>20||
    new Set(batch.place_refs).size!==batch.place_refs.length)
    throw Error('Ungültige Gebietscharge.');
  const candidates=new Map((pool.candidates||[]).map(x=>[x.candidate_ref,x]));
  const tasks=new Map((backlog.tasks||[]).map(x=>[x.place_ref,x]));
  const places=batch.place_refs.map(ref=>{
    if(!candidates.has(ref)||!tasks.has(ref))throw Error('Unbekannter Ort '+ref);
    return {ref,place:candidates.get(ref),task:tasks.get(ref)};
  });
  const manual=opt.sources?read(path.resolve(opt.sources)):{};
  if(!manual||typeof manual!=='object'||Array.isArray(manual)||
    Object.keys(manual).some(ref=>!candidates.has(ref))||
    Object.values(manual).some(v=>!Array.isArray(v)||v.length>20))
    throw Error('Ungültige ursprüngliche Seed-Datei.');
  const overture=opt.overture?read(path.resolve(opt.overture)):{};
  if(!overture||typeof overture!=='object'||Array.isArray(overture)||
    Object.entries(overture).some(([ref,arr])=>!candidates.has(ref)||
      !Array.isArray(arr)||arr.length>8))
    throw Error('Ungültige Overture-Offline-Referenzdatei.');
  const fingerprint=d.hash(JSON.stringify({
    pool_sha256:sha(fs.readFileSync(poolFile)),
    backlog_sha256:sha(fs.readFileSync(backlogFile)),
    manual_sha256:sha(JSON.stringify(manual)),
    overture_sha256:sha(JSON.stringify(overture)),
    batch:opt.batch,engine:d.VERSION,mode:opt.mode,
    maxSearches:opt.maxSearches,budgetUsd:opt.budgetUsd??null}));
  return {dir,pool,batch,places,manual,overture,fingerprint};
}
function ledgerTotals(state){
  const charges=Object.values(state.luna||{});
  const settled=charges.filter(x=>x.status==='settled');
  return {confirmed_model_cost_usd:Number(settled.reduce((n,x)=>n+x.model_cost_usd,0).toFixed(6)),
    estimated_web_search_fees_usd:Number(settled.reduce((n,x)=>n+x.estimated_tool_cost_usd,0).toFixed(6)),
    total_recorded_estimate_usd:Number(settled.reduce((n,x)=>n+x.cost_estimated_usd,0).toFixed(6)),
    reserved_or_estimated_usd:Number(charges.reduce((n,x)=>n+
      (x.status==='settled'?x.cost_estimated_usd:x.reserved_max_usd),0).toFixed(6)),
    pending_manual_reconciliation:charges.filter(x=>x.status!=='settled').length,
    completed_searches:settled.length};
}
function report(data,state,{status}={}){
  const places=data.places.map(({ref,place,task})=>{
    const old=d.fromExisting(task,data.manual[ref]);
    const wd=state.wikidata[ref]?.hints||[];
    const overture=d.overtureHints(place,data.overture[ref]||[]);
    const luna=state.luna[ref]?.status==='settled'?state.luna[ref].hints||[]:[];
    const all=d.uniqueHints([...old,...wd,...overture,...luna],8);
    return {place_ref:ref,name:place.name,
      source_candidates:all,
      new_free_candidates:d.uniqueHints([...wd,...overture],8).length,
      new_paid_candidates:luna.length,
      wikidata_status:state.wikidata[ref]?.status||'not_executed',
      luna_status:state.luna[ref]?.status||'not_executed',
      source_candidates_verified:0,publication_allowed:false};
  });
  const seeds=Object.fromEntries(places.map(p=>[p.place_ref,
    p.source_candidates.map(x=>({url:x.url,origin:x.origin}))]));
  const stats=ledgerTotals(state);
  return {seeds,summary:{schema:1,engine:d.VERSION,
    area_id:data.pool.area_id,batch_number:data.batch.batch_id||1,
    mode:state.mode,status:status||state.status,
    created_at:state.created_at,updated_at:state.updated_at,
    counts:{places:places.length,places_with_any_seed:places.filter(p=>p.source_candidates.length).length,
      places_with_free_discovered_links:places.filter(p=>p.new_free_candidates).length,
      places_with_luna_discovered_links:places.filter(p=>p.new_paid_candidates).length,
      wikidata_requests:state.wikidata_requests||0,
      luna_requests:stats.completed_searches,
      luna_eligible_not_searched:state.mode==='luna'?places.filter(p=>
        p.source_candidates.filter(x=>x.origin!=='luna_web_search_citation_unverified').length<2&&
        p.luna_status==='not_executed').length:0,
      search_cap_reason:state.search_cap_reached||null},
    billing:stats,places,verified_publishers:0,verified_facts:0,
    publication_allowed:false,
    notice:'Website suggestions only. No domain ownership, visitor fact or publisher verified; perform safe HTTPS/robots source reads, separate factual and human review.'}};
}
function lunaPriorityQueue(data,state){
  // Spend scarce hosted searches FIRST where there are NO pre-existing
  // websites, then on source-weak single-hint POIs. Otherwise last week's
  // experiment wasted 4/5 searches on places that already had an OSM URL.
  // Keep original quality-ranked candidate order within each tier.
  return data.places.map((p,index)=>{
    const old=d.fromExisting(p.task,data.manual[p.ref]),
      wd=state.wikidata[p.ref]?.hints||[],
      overture=d.overtureHints(p.place,data.overture[p.ref]||[]);
    const baseline=d.uniqueHints([...old,...wd,...overture],8);
    return {...p,baseline,index};
  }).filter(p=>p.baseline.length<2)
    .sort((a,b)=>a.baseline.length-b.baseline.length||a.index-b.index);
}
async function execute(opt,{wikidataRequest=d.getWikidata,
  lunaRequest=d.runLuna,apiKey=process.env.OPENAI_API_KEY,
  now=()=>Date.now()}={}){
  const o={...opt},data=getInput(o),outId=String(o.batch).padStart(2,'0'),
    summaryFile=path.join(data.dir,'source-discovery-batch-'+outId+'.json'),
    seedsFile=path.join(data.dir,'source-discovered-seeds-'+outId+'.json'),
    stateFile=path.join(data.dir,'source-discovery-'+outId+'.checkpoint.json');
  if(o.mode==='off'||!o.fetch){
    const mock={mode:o.mode,status:'offline_preview',
      created_at:new Date(now()).toISOString(),updated_at:new Date(now()).toISOString(),
      wikidata:{},luna:{},wikidata_requests:0};
    return report(data,mock,{status:'offline_preview'}).summary;
  }
  if(o.mode==='luna'&&!apiKey)throw Error('OPENAI_API_KEY fehlt; keine Luna-Kosten.');
  const unlock=lock(data.dir);
  try{
    const state=fs.existsSync(stateFile)?read(stateFile):{
      schema:1,fingerprint:data.fingerprint,mode:o.mode,
      created_at:new Date(now()).toISOString(),status:'running',
      wikidata_requests:0,wikidata:{},luna:{}};
    if(state.schema!==1||state.fingerprint!==data.fingerprint||
       state.mode!==o.mode||!state.wikidata||!state.luna)
      throw Error('Quellen-Suchcheckpoint passt nicht zu diesem Auftrag. Keine Wiederholung.');
    if(Object.values(state.luna).some(x=>x.status!=='settled'))
      throw Error('Unklare Luna-Websuchabrechnung. Manuelle Klärung vor weiteren bezahlten Requests.');
    atomic(stateFile,state);
    for(const {ref,place} of data.places){
      if(state.wikidata[ref])continue;
      const max=o.maxWikidataRequests;
      const budgetedRequest=async url=>{
        if(state.wikidata_requests>=max)throw Error('WIKIDATA_QUERY_BUDGET');
        state.wikidata_requests++;
        atomic(stateFile,state);
        return wikidataRequest(url);
      };
      let hints=[],status='complete',error=null;
      try{
        if(state.wikidata_requests<max){
          hints=await d.wikidataLookup(place,{request:budgetedRequest,
            remaining:()=>state.wikidata_requests<max});
        }else status='skipped_free_request_limit';
      }catch(e){
        status=/WIKIDATA_QUERY_BUDGET/.test(String(e.message))?
          'skipped_free_request_limit':'failed_free_source_lookup';
        error=String(e.message||e).slice(0,160);
      }
      state.wikidata[ref]={status,hints,error};
      atomic(stateFile,state);
    }
    // Only ask Luna when two reasonably distinct URL candidates are NOT
    // already known for the place. Free data always precedes paid discovery.
    if(o.mode==='luna')for(const {ref,place} of lunaPriorityQueue(data,state)){
      if(state.luna[ref])continue;
      const price=d.lunaRequest(place);
      const totals=ledgerTotals(state);
      if(totals.completed_searches>=o.maxSearches||
        totals.reserved_or_estimated_usd+price.reservation_usd>o.budgetUsd+1e-9){
        // This is an expected, explicitly budgeted STOP FOR SEARCH ONLY.
        // Preserve discovered hints and allow source reading + Sol/Terra to
        // proceed; a remaining unsearched place is not a billing error.
        state.search_cap_reached=totals.completed_searches>=o.maxSearches?
          'maximum_approved_luna_searches':'approved_luna_budget';
        atomic(stateFile,state);break;
      }
      state.luna[ref]={status:'reserved',request_sha256:price.request_sha256,
        reserved_max_usd:price.reservation_usd,
        created_at:new Date(now()).toISOString()};
      atomic(stateFile,state); // reserve before sending any chargeable request
      try{
        const result=await lunaRequest(place,{apiKey});
        if(!Number.isFinite(result.cost_estimated_usd)||
           result.cost_estimated_usd<0||
           result.cost_estimated_usd>price.reservation_usd+1e-9)
          throw Error('Luna measured cost exceeded reservation; manual reconciliation');
        state.luna[ref]={...state.luna[ref],status:'settled',
          model_cost_usd:result.model_cost_usd,
          estimated_tool_cost_usd:result.estimated_tool_cost_usd,
          cost_estimated_usd:result.cost_estimated_usd,
          cost_verified_tool_usage:result.cost_verified_tool_usage,
          usage:result.usage||null,tool_usage:result.tool_usage||null,
          response_status:result.response_status||null,
          retrieval_status:result.retrieval_status||'usable',
          retrieval_error:result.retrieval_error||null,
          response_id:result.response_id||null,
          hints:d.uniqueHints(result.hints||[],MAX_HINTS),
          settled_at:new Date(now()).toISOString()};
      }catch(error){
        state.luna[ref].status='unknown_charge_requires_manual_reconciliation';
        state.luna[ref].error=String(error.message||error).slice(0,220);
        if(error.provider_receipt)state.luna[ref].provider_receipt=error.provider_receipt;
        state.status='paused_uncertain_paid_charge';
        atomic(stateFile,state);break;
      }
      atomic(stateFile,state);
    }
    const pending=Object.values(state.luna).some(x=>x.status!=='settled');
    if(pending)state.status='paused_uncertain_paid_charge';
    else state.status='complete_unverified';
    state.updated_at=new Date(now()).toISOString();
    atomic(stateFile,state);
    const output=report(data,state);
    atomic(seedsFile,output.seeds);
    atomic(summaryFile,output.summary);
    return output.summary;
  }finally{unlock();}
}
const MAX_HINTS=3;
if(require.main===module){
  let opt;
  try{opt=parse(process.argv.slice(2));}catch(e){console.error('ROUTE Discovery:',e.message);process.exitCode=1;}
  if(opt)execute(opt).then(r=>{
    console.log('ROUTE source discovery:',JSON.stringify(r.counts));
    console.log('cost accounting:',JSON.stringify(r.billing));
    console.log('stage:',r.status,'publication:false');
  }).catch(e=>{console.error('ROUTE Discovery:',e.message);process.exitCode=1;});
}
module.exports={parse,getInput,ledgerTotals,report,lunaPriorityQueue,execute};

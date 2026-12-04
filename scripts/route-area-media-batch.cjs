#!/usr/bin/env node
'use strict';
// ROUTE. Area-scoped Commons META-DATA candidates only. Explicit --fetch;
// no image downloads, license approvals, paid APIs or database changes.
const fs=require('node:fs'),path=require('node:path');
const {read,atomic,lock}=require('./route-area-review.cjs');
const {sha}=require('./lib/route-area-review.cjs');
const commons=require('./lib/route-commons-media.cjs');
const DAY=86400000;
function options(argv){
  const o={fetch:false,batch:1,maxRequests:18,perQuery:10,maxQueries:2,target:5};
  const fields={'--workdir':'workdir','--batch':'batch',
    '--max-requests':'maxRequests','--per-query':'perQuery',
    '--max-queries':'maxQueries','--target':'target'};
  for(let i=0;i<argv.length;i++){
    if(argv[i]==='--fetch'){o.fetch=true;continue;}
    const key=fields[argv[i]],val=argv[++i];
    if(!key||!val||val.startsWith('--'))throw Error('Unbekannte oder unvollständige Option. --workdir DIR --batch 1..5 [--fetch] [--max-requests 1..50] [--per-query 1..20] [--max-queries 1..2] [--target 3..5]');
    o[key]=key==='workdir'?val:Number(val);
  }
  if(!o.workdir||![o.batch,o.maxRequests,o.perQuery,o.maxQueries,o.target]
    .every(Number.isInteger)||o.batch<1||o.batch>5||o.maxRequests<1||
    o.maxRequests>50||o.perQuery<1||o.perQuery>20||
    o.maxQueries<1||o.maxQueries>2||o.target<3||o.target>5)
    throw Error('Ungültige Limits/fehlender --workdir. Maximale Charge: 20 Orte.');
  return o;
}
function inputs(o){
  const dir=path.resolve(o.workdir);
  const poolFile=path.join(dir,'pool.json');
  const backlogFile=path.join(dir,'research-backlog.json');
  const pool=read(poolFile),backlog=read(backlogFile);
  if(pool.schema!==1||backlog.schema!==1||pool.area_id!==backlog.area_id||
     pool.publication_allowed!==false||backlog.publication_allowed!==false)
    throw Error('Inkonsistenter Gebiets-Pool oder unsichere Publikationsflags.');
  const batch=backlog.batches?.[o.batch-1];
  if(!batch||!Array.isArray(batch.place_refs)||
     batch.place_refs.length>20||new Set(batch.place_refs).size!==batch.place_refs.length)
    throw Error('Unbekannte oder ungültige 20er-Forschungscharge.');
  const byId=new Map(pool.candidates.map(p=>[p.candidate_ref,p]));
  const places=batch.place_refs.map(ref=>{
    const p=byId.get(ref);
    if(!p||typeof p.name!=='string')throw Error('Unbekannter Bildrecherche-Ort: '+ref);
    return p;
  });
  const fingerprint=sha(JSON.stringify({
    pool:sha(fs.readFileSync(poolFile)),
    backlog:sha(fs.readFileSync(backlogFile)),
    batch:o.batch,per_query:o.perQuery,max_queries:o.maxQueries}));
  return {dir,pool,backlog,places,fingerprint};
}
function plan(o,data){
  return {schema:1,area_id:data.pool.area_id,batch_number:o.batch,
    mode:'offline_commons_search_plan',network_requests:0,api_cost_usd:0,
    reports:data.places.map(p=>({place_ref:p.candidate_ref,name:p.name,
      queries:commons.queryPlan(p,{maxQueries:o.maxQueries})})),
    publication_allowed:false,
    note:'Keine Bilddatei abgerufen, kein Bildmotiv oder Lizenzrecht freigegeben.'};
}
function summarize(o,data,state,{now=Date.now()}={}){
  const usedIds=new Set(),reports=[];
  for(const p of data.places){
    const item=state.places[p.candidate_ref];
    const picks=commons.shortlist(item.collected,{target:o.target,usedIds});
    for(const candidate of picks.shortlist)usedIds.add(candidate.id);
    reports.push({place_ref:p.candidate_ref,name:p.name,
      requested_queries:commons.queryPlan(p,{maxQueries:o.maxQueries}),
      completed_queries:item.queries,errors:item.errors,
      photo_candidates:picks.shortlist,alternatives:picks.alternatives,
      image_candidates:picks.count,needs_more_matching_photos:picks.count<2,
      visually_verified:false,file_level_rights_verified:false,
      approved_images:0,publication_allowed:false});
  }
  return {schema:1,engine:'ROUTE area Wikimedia metadata review v1',
    area_id:data.pool.area_id,batch_number:o.batch,status:state.status,
    generated_at:new Date(now).toISOString(),
    input:{pool_sha256:sha(fs.readFileSync(path.join(data.dir,'pool.json'))),
      backlog_sha256:sha(fs.readFileSync(path.join(data.dir,'research-backlog.json')))},
    counts:{places:reports.length,commons_http_requests:state.http_requests,
      cached_queries_reused:state.cache_hits,
      places_with_three_candidates:reports.filter(r=>r.image_candidates>=3).length,
      places_needing_more_images:reports.filter(r=>r.needs_more_matching_photos).length,
      approved_images:0},
    reports,api_cost_usd:0,publication_allowed:false,
    warning:'Keine Bilddatei heruntergeladen. Commons-Metadaten, Ortsidentität, Persönlichkeitsrechte und die Lizenz jeder einzelnen Dateiseite sind vor Nutzung manuell zu prüfen.'};
}
async function execute(opt,{fetchImpl,contact=process.env.ROUTE_WIKIMEDIA_CONTACT,
  now=()=>Date.now(),wait=ms=>new Promise(r=>setTimeout(r,ms))}={}){
  const o={...opt},data=inputs(o);
  if(!o.fetch)return plan(o,data);
  // Refuse before creating a checkpoint or making requests.
  commons.clientUserAgent(contact);
  const release=lock(data.dir);
  try{
    const batchId=String(o.batch).padStart(2,'0'),
      checkpointFile=path.join(data.dir,'media-batch-'+batchId+'.checkpoint.json'),
      reportFile=path.join(data.dir,'media-batch-'+batchId+'.json'),
      cacheFile=path.join(data.dir,'commons-area-cache-v1.json');
    const cache=fs.existsSync(cacheFile)?read(cacheFile):{schema:1,entries:{}};
    if(cache.schema!==1||!cache.entries||Array.isArray(cache.entries))
      throw Error('Bild-Cache hat ein ungültiges Format.');
    let state;
    if(fs.existsSync(checkpointFile)){
      state=read(checkpointFile);
      if(state.schema!==1||state.fingerprint!==data.fingerprint)
        throw Error('Abweichende Forschungsbasis. Gespeicherten Lauf nicht still mischen.');
      if(state.http_requests>o.maxRequests)
        throw Error('Neues Gesamtbudget liegt unter bereits verbrauchten HTTP-Anfragen.');
    }else{
      state={schema:1,area_id:data.pool.area_id,
        batch:o.batch,fingerprint:data.fingerprint,
        http_requests:0,cache_hits:0,status:'running',
        places:Object.fromEntries(data.places.map(p=>[p.candidate_ref,{
          pending:commons.queryPlan(p,{maxQueries:o.maxQueries}),
          collected:[],queries:[],errors:[],done:false
        }]))};
      atomic(checkpointFile,state);
    }
    let stop=false,providerLimit=false,lastRequestAt=null;
    // Fairness: search every POI once before spending budget on alternatives.
    // Otherwise a 20-request budget with two variants starves half the places.
    for(let round=0;round<o.maxQueries&&!stop;round++){
    for(const p of data.places){
      const item=state.places[p.candidate_ref];
      if(!item||!Array.isArray(item.pending)||!Array.isArray(item.collected)||
         !Array.isArray(item.queries)||!Array.isArray(item.errors))
        throw Error('Beschädigter Bild-Recherche-Checkpoint.');
      if(item.done)continue;
      if(item.pending.length){
        const query=item.pending[0],key=sha(p.candidate_ref+'\0'+query);
        const cached=cache.entries[key],timestamp=Date.parse(cached?.checked_at||'');
        let found,status;
        if(cached&&Number.isFinite(timestamp)&&timestamp<=now()&&
           now()-timestamp<14*DAY&&Array.isArray(cached.candidates)){
          found=cached.candidates;status='cache_reused';state.cache_hits++;
        }else{
          if(state.http_requests>=o.maxRequests){stop=true;break;}
          if(lastRequestAt!==null&&now()-lastRequestAt<750)
            await wait(750-(now()-lastRequestAt));
          lastRequestAt=now();
          state.http_requests++;
          atomic(checkpointFile,state); // persist before outgoing request
          try{
            const raw=await commons.commonsSearch(query,{
              contact,count:o.perQuery,...(fetchImpl?{fetchImpl}:{})});
            found=commons.fromApi(raw,p,{checkedAt:new Date(now()).toISOString()});
            status='fetched';
            cache.entries[key]={checked_at:new Date(now()).toISOString(),candidates:found};
            atomic(cacheFile,cache);
          }catch(error){
            const message=String(error?.message||error).slice(0,200);
            item.errors.push({query,error:message});
            if(/HTTP (429|503)|maxlag/i.test(message)){
              stop=true;providerLimit=true;
              atomic(checkpointFile,state);break;
            }
            item.pending.shift();
            item.queries.push({query,status:'error',reason:message});
            atomic(checkpointFile,state);continue;
          }
        }
        item.pending.shift();item.collected.push(...found);
        // Do not trust metadata as license clearance.
        item.queries.push({query,status,candidates:found.length});
        atomic(checkpointFile,state);
      }
      item.done=item.pending.length===0;
      atomic(checkpointFile,state);
      if(stop)break;
    }
    }
    state.status=providerLimit?'paused_provider_rate_limit':
      stop?'paused_request_budget':'complete';
    state.updated_at=new Date(now()).toISOString();
    atomic(checkpointFile,state);
    const result=summarize(o,data,state,{now:now()});
    atomic(reportFile,result);
    return result;
  }finally{release();}
}
if(require.main===module){
  execute(options(process.argv.slice(2))).then(r=>{
    console.log('ROUTE Bilder (Wikimedia-Metadaten):',JSON.stringify(r.counts||
      {planned_places:r.reports.length}));
    console.log('Status:',r.status||r.mode,
      '| Bildfreigaben 0 | externe Bilder heruntergeladen 0 | bezahlte APIs 0');
  }).catch(e=>{console.error('ROUTE Media Batch:',e.message);process.exitCode=1;});
}
module.exports={options,inputs,plan,summarize,execute};

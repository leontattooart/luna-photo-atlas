#!/usr/bin/env node
'use strict';
// ROUTE. Offline by default. --fetch ONLY reads public website candidates,
// never searches paid providers, touches Supabase, approves facts or publishes.
const fs=require('node:fs'),path=require('node:path');
const {safeFetch}=require('./lib/route-source-research.cjs');
const {pinnedFetch}=require('./lib/route-public-https.cjs');
const source=require('./lib/route-area-source-fetch.cjs');
const {atomic,read,lock}=require('./route-area-review.cjs');
const {sha}=require('./lib/route-area-review.cjs');
const {analyzeBatch}=require('./lib/route-fact-review.cjs');
const venueLinks=require('./lib/route-venue-links.cjs');
function parse(argv){
  const o={fetch:false,maxRequests:40,maxPages:2,batch:1};
  for(let i=0;i<argv.length;i++){
    const flag=argv[i];
    if(flag==='--fetch'){o.fetch=true;continue;}
    if(!['--workdir','--batch','--sources','--max-requests','--max-pages']
      .includes(flag))throw Error('Unbekannte Option: '+flag);
    const value=argv[++i];
    if(!value||value.startsWith('--'))throw Error('Wert fehlt für '+flag);
    if(flag==='--workdir')o.workdir=value;
    if(flag==='--sources')o.sources=value;
    if(flag==='--batch')o.batch=Number(value);
    if(flag==='--max-requests')o.maxRequests=Number(value);
    if(flag==='--max-pages')o.maxPages=Number(value);
  }
  if(!o.workdir||!Number.isInteger(o.batch)||o.batch<1||o.batch>5||
    !Number.isInteger(o.maxRequests)||o.maxRequests<1||o.maxRequests>100||
    !Number.isInteger(o.maxPages)||o.maxPages<1||o.maxPages>4)
    throw Error('Usage: --workdir DIR [--batch 1..5] [--sources JSON] [--fetch] [--max-requests 1..100] [--max-pages 1..4]. Standard: offline.');
  return o;
}
function input(o){
  const dir=path.resolve(o.workdir),poolFile=path.join(dir,'pool.json'),
    backlogFile=path.join(dir,'research-backlog.json');
  const pool=read(poolFile),backlog=read(backlogFile);
  if(pool.schema!==1||backlog.schema!==1||pool.area_id!==backlog.area_id||
     pool.publication_allowed!==false||backlog.publication_allowed!==false)
    throw Error('Pool/Backlog inkonsistent oder unsichere Publikationsflags.');
  const batch=backlog.batches[o.batch-1];
  if(!batch||!Array.isArray(batch.place_refs)||batch.place_refs.length>20)
    throw Error('Keine gültige 20er-Charge mit Nummer '+o.batch+'.');
  const tasks=new Map(backlog.tasks.map(x=>[x.place_ref,x]));
  const places=new Map(pool.candidates.map(x=>[x.candidate_ref,x]));
  const selected=batch.place_refs.map(ref=>{
    if(!tasks.has(ref)||!places.has(ref))throw Error('Backlog enthält unbekannten Ort: '+ref);
    return {...tasks.get(ref),country_code:pool.country_code,
      schedule_type:places.get(ref).schedule_type||null};
  });
  const manual=o.sources?read(path.resolve(o.sources)):{};
  if(!manual||typeof manual!=='object'||Array.isArray(manual)||
     Object.values(manual).some(x=>!Array.isArray(x)||x.length>20))
    throw Error('--sources muss ein Objekt mit Arrays von URL-Hinweisen je candidate_ref sein.');
  const fingerprint=sha(JSON.stringify({
    pool_sha:sha(fs.readFileSync(poolFile)),
    backlog_sha:sha(fs.readFileSync(backlogFile)),
    manual_sha:sha(JSON.stringify(manual)),
    batch:o.batch,max_pages:o.maxPages,
  }));
  return {dir,batch,selected,manual,fingerprint};
}
function summary(data,selected){
  const reports=selected.map(task=>
    source.candidateReport(task,data.places[task.place_ref]));
  const totals={places:reports.length,
    fetched_pages:reports.reduce((n,p)=>n+
      data.places[p.place_ref].attempts.filter(x=>x.status==='fetched').length,0),
    cached_page_reuses:reports.reduce((n,p)=>n+
      data.places[p.place_ref].attempts.filter(x=>x.status==='cache_reused').length,0),
    source_page_suggestions:reports.reduce((n,p)=>n+p.detected_source_pages,0),
    places_with_some_evidence:reports.filter(x=>x.sources.length).length,
    places_without_sources:reports.filter(x=>x.missing_sources).length,
    places_with_no_seed:reports.filter(x=>x.source_resolution==='no_fetchable_url_seed').length,
    places_with_failed_source_candidate:reports.filter(x=>x.source_resolution==='candidate_blocked_or_failed').length,
    places_with_unverified_fact_evidence:reports.filter(x=>x.fact_evidence_count>0).length,
    places_with_page_but_no_evidence:reports.filter(x=>x.source_resolution==='fetched_without_relevant_evidence').length,
    http_requests_including_robots:data.http_requests,
    confirmed_publishers:0,verified_facts:0,approved_photos:0,verified_entrances:0};
  return {schema:1,area_id:data.area_id,batch_number:data.batch,
    status:data.status,cost_usd_paid_providers:0,
    source_verification_complete:false,publication_allowed:false,
    counts:totals,reports,
    notice:'Quellen wurden nur automatisiert gelesen. Suchtreffer, Betreiberidentität, Originalquellenunabhängigkeit, Fakten und Besuchereingänge sind NICHT redaktionell bestätigt.'};
}
async function execute(opt,{fetchPage=safeFetch,fetchImpl=pinnedFetch,
  checkPublicHost,now=()=>Date.now(),wait=ms=>new Promise(r=>setTimeout(r,ms))}={}){
  const o={...opt},initial=input(o);
  const {dir,batch,selected,manual,fingerprint}=initial;
  const dest=path.join(dir,'source-batch-'+String(o.batch).padStart(2,'0')+'.json');
  if(!o.fetch){
    const plan={schema:1,area_id:read(path.join(dir,'pool.json')).area_id,
      batch_number:o.batch,fetch_enabled:false,network_calls:0,
      paid_api_usd:0,publication_allowed:false,
      candidates:selected.map(p=>({place_ref:p.place_ref,
        discovered_seed_urls:source.seedLinks(p,manual[p.place_ref]),
        manual_fallback_queries:p.source_queries||[]}))};
    return plan;
  }
  const unlock=lock(dir); // shared with area-review, preventing concurrent writers
  try{
    const checkpointFile=path.join(dir,'source-batch-'+String(o.batch).padStart(2,'0')+'.checkpoint.json');
    const cacheFile=path.join(dir,'source-pages-cache-v1.json');
    const pool=read(path.join(dir,'pool.json'));
    const cache=fs.existsSync(cacheFile)?read(cacheFile):{schema:1,items:{}};
    if(cache.schema!==1||!cache.items||Array.isArray(cache.items))
      throw Error('Ungültiger Quellen-Cache.');
    let state;
    if(fs.existsSync(checkpointFile)){
      state=read(checkpointFile);
      if(state.schema!==1||state.fingerprint!==fingerprint)
        throw Error('Recherchegrundlage oder --max-pages verändert. Bestehenden Lauf nicht mischen.');
      if(o.maxRequests<state.http_requests)
        throw Error('Neues Gesamt-HTTP-Budget liegt unter bereits verbrauchten Anfragen.');
    }else{
      state={schema:1,area_id:pool.area_id,batch:o.batch,fingerprint,
        status:'running',http_requests:0,created_at:new Date(now()).toISOString(),
        places:Object.fromEntries(selected.map(task=>[
          task.place_ref,{pending:source.seedLinks(task,manual[task.place_ref]),
            attempts:[],done:false}]))};
      atomic(checkpointFile,state);
    }
    const robotCache=new Map(),lastHost=new Map();
    const controlledFetch=async(url,options)=>{
      if(state.http_requests>=o.maxRequests){
        const err=Error('HTTP_REQUEST_BUDGET_EXHAUSTED');
        err.code='HTTP_REQUEST_BUDGET_EXHAUSTED';throw err;
      }
      const host=new URL(url).hostname;
      const delta=now()-(lastHost.get(host)||0);
      if(delta<1000&&lastHost.has(host))await wait(1000-delta);
      lastHost.set(host,now());
      state.http_requests++;
      // Persist the request reservation BEFORE opening the network socket.
      // Interrupted jobs therefore cannot quietly reset their HTTP budget.
      atomic(checkpointFile,state);
      return fetchImpl(url,options);
    };
    let paused=false;
    // Research pass 1 gives every POI a chance at its first seed. Only
    // subsequent passes follow visitor-information links or fallback seeds.
    for(let round=0;round<o.maxPages&&!paused;round++){
    for(const task of selected){
      const item=state.places[task.place_ref];
      if(!item||!Array.isArray(item.pending)||!Array.isArray(item.attempts))
        throw Error('Ungültiger Wiederaufnahmezustand für '+task.place_ref);
      if(item.done)continue;
      let attempted=false;
      while(item.pending.length&&item.attempts.length<o.maxPages&&!attempted){
        const next=item.pending.shift();
        if(item.attempts.some(x=>x.url===next.url))continue;
        const ttl=source.dynamicTtl(task);
        const entry=cache.items[next.url];
        let result,links=[],status='fetched';
        if(source.validCache(entry,now(),ttl)){
          result=source.cachedRecord(entry,task,next.origin);
          links=entry.links||[];status='cache_reused';
        }else{
          try{
            const journal=require('./lib/route-luna-place-search-memory.cjs');
            const fetched=await require('./lib/route-luna-source-preflight.cjs').original(o.lunaSearchRoot,o.lunaPlace||task,next.url,async (beforeRedirect,sharedRobots)=>{
              const page=await fetchPage(next.url,{
                robotCache:o.lunaSearchRoot?sharedRobots:robotCache,fetchImpl:controlledFetch,includeRawHtml:true,semanticSourceContext:o.semanticSourceContext===true,
                ...(checkPublicHost?{checkPublicHost}:{}),beforeRedirect,
              });
              return {record:source.sourceRecord(page,task,next.origin,new Date(now()).toISOString(),{semantic:o.semanticSourceContext===true}),
                links:page.raw_html?source.relevantLinks(page.raw_html,page.url):[]};
            },{now,maxAgeMs:ttl});
            result=journal.recordOf(fetched);
            if(!result){const e=Error('Local original already attempted and unavailable');e.code='LOCAL_SEARCH_ALREADY_ATTEMPTED';throw e;}
            result={...result,place_ref:task.place_ref};
            links=(fetched.links||fetched.probe?.same_site_links||[]).map(x=>typeof x==='string'?{url:x,origin:'existing_original_link'}:x);
            const checkedAt=result.checked_at;
            cache.items[next.url]={checked_at:checkedAt,
              record:{...result,place_ref:null,source_origin:'source_cache'},
              links};
            atomic(cacheFile,cache);
          }catch(e){
            if(e.code==='HTTP_REQUEST_BUDGET_EXHAUSTED'||
               String(e.message).includes('HTTP_REQUEST_BUDGET_EXHAUSTED')){
              item.pending.unshift(next);paused=true;
              state.status='paused_request_budget';
              atomic(checkpointFile,state);break;
            }
            item.attempts.push({url:next.url,origin:next.origin,status:'blocked',
              reason:String(e.message||e).slice(0,240),source_failure_class:require('./lib/route-source-failure.cjs').classify(e)});
            attempted=true;
            atomic(checkpointFile,state);continue;
          }
        }
        item.attempts.push({url:next.url,origin:next.origin,status,record:result});
        attempted=true;
        const already=new Set([...item.pending.map(x=>x.url),
          ...item.attempts.map(x=>x.url)]);
        // A specifically discovered Wikidata/Luna/Overture candidate was
        // deliberately searched for this exact place. Give it a chance to
        // be fetched before a generic same-site visitor/contact link.
        // This only changes fetch order, NEVER grants source authority.
        const hasDiscoveredPending=item.pending.some(x=>
          ['luna_web_search_citation_unverified','wikidata_P856_unverified',
           'wikidata_P973_unverified','overture_places_offline_unverified']
            .includes(x.origin));
        for(const link of [...links].reverse()){
          if(!already.has(link.url)&&item.pending.length<8){
            if(hasDiscoveredPending)item.pending.push(link);
            else item.pending.unshift(link);
            already.add(link.url);
          }
        }
        atomic(checkpointFile,state);
      }
      item.done=!item.pending.length||item.attempts.length>=o.maxPages;
      atomic(checkpointFile,state);
      if(paused)break;
    }
    }
    if(!paused)state.status='complete';
    state.updated_at=new Date(now()).toISOString();
    atomic(checkpointFile,state);
    const report=summary(state,selected);
    atomic(dest,report);
    // The next offline phase runs automatically on every completed / paused
    // source batch. It cannot promote any hints to verified dossier facts.
    const facts=analyzeBatch(report,{now:now(),pool});
    facts.input={source_batch_sha256:sha(fs.readFileSync(dest)),
      pool_sha256:sha(fs.readFileSync(path.join(dir,'pool.json'))),
      backlog_sha256:sha(fs.readFileSync(path.join(dir,'research-backlog.json')))};
    atomic(path.join(dir,'fact-batch-'+String(o.batch).padStart(2,'0')+'.json'),
      facts);
    const links=venueLinks.buildBatch(report,cache,pool,{now:now()});
    links.input={source_batch_sha256:sha(fs.readFileSync(dest)),
      pool_sha256:sha(fs.readFileSync(path.join(dir,'pool.json')))};
    atomic(path.join(dir,'venue-links-batch-'+String(o.batch).padStart(2,'0')+'.json'),
      links);
    return report;
  }finally{unlock();}
}
if(require.main===module){
  execute(parse(process.argv.slice(2))).then(r=>{
    console.log('ROUTE. Originalquellen-Charge:',JSON.stringify(
      r.counts||{planned_places:r.candidates.length}));
    console.log('Status:',r.status||(r.fetch_enabled?'fetched':'offline_plan'),
      '| Veröffentlichungen: 0 | kostenpflichtige APIs: 0');
  }).catch(e=>{console.error('ROUTE Source Fetch:',e.message);process.exitCode=1;});
}
module.exports={parse,input,summary,execute};

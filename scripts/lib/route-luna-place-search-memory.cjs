'use strict';
// Campaign-local search intent and result journal. NOT a publisher rating or
// a cross-campaign blacklist. One file per operation avoids large aggregates.
// Never persist raw HTML, image bytes, secrets or provider billing receipts.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {atomic,read}=require('../route-area-review.cjs');
const digest=value=>crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const normalizeText=value=>String(value||'').normalize('NFKC').trim().toLowerCase().replace(/\s+/gu,' ');
function normalizeUrl(value){
  try{const u=new URL(value);if(u.protocol!=='https:'||u.username||u.password)return null;
    u.hash='';u.searchParams.sort();return u.toString();}catch{return null;}
}
function venue(root,p){
  const ref=p?.candidate_ref||p?.place_ref;
  if(!root||typeof ref!=='string'||!ref)return null;
  return path.join(root,'luna-place-search-memory',digest(ref));
}
function location(root,p,channel,key){
  if(!['image','information'].includes(channel))throw Error('Invalid search channel');
  const base=venue(root,p);return base?path.join(base,channel,digest(key),'luna-search-operation.json'):null;
}
function lookup(root,p,channel,key){
  const file=location(root,p,channel,key);
  return file&&fs.existsSync(file)?read(file):null;
}
function reserve(root,p,channel,key,details={}){
  const file=location(root,p,channel,key);
  if(!file)return true;
  if(fs.existsSync(file))return false;
  fs.mkdirSync(path.dirname(file),{recursive:true});
  atomic(file,{schema:1,status:'attempt_started',kind:details.kind||channel,...(details.rememberKey===true?{operation_key:key}:{}),started_at:new Date().toISOString()});
  return true;
}
function finish(root,p,channel,key,status,{result,alias,errorClass,freeImageRetryAt}={}){
  const file=location(root,p,channel,key);if(!file)return;
  const before=lookup(root,p,channel,key);
  if(!before)throw Error('Search result has no local intent');
  const row={...before,status,finished_at:new Date().toISOString(),
    ...(result!==undefined?{result}:{}),...(alias?{alias}:{}),...(errorClass?{error_class:errorClass}:{}),
    ...(Number.isFinite(freeImageRetryAt)?{free_image_retry_at:freeImageRetryAt}:{})};
  atomic(file,row);
  if(alias&&alias!==key){
    const other=location(root,p,channel,alias);
    if(!fs.existsSync(other)){fs.mkdirSync(path.dirname(other),{recursive:true});atomic(other,{...row,alias:key});}
  }
}
function release(root,p,channel,key){
  const f=location(root,p,channel,key);
  if(f&&fs.existsSync(f)&&lookup(root,p,channel,key)?.status==='attempt_started')fs.unlinkSync(f);
}
// Only use for bounded structured metadata (not original HTML or images).
// Reuse a successful response instead of a second HTTP request, and never
// reissue a failed/interrupt-ambiguous request during this venue assignment.
async function metadata(root,p,channel,key,fn,{allowFreeImageRetry=false,now=Date.now,rememberKey=false}={}){
  if(!venue(root,p))return fn();
  const prior=lookup(root,p,channel,key);
  if(prior?.status==='settled'&&!prior.compacted)return prior.result;
  if(allowFreeImageRetry&&channel==='image'&&prior?.status==='failed'&&Number.isFinite(prior.free_image_retry_at)){
    const retryKey=key+'|explicit_transient_retry_1',retry=lookup(root,p,channel,retryKey);
    if(retry?.status==='settled'&&!retry.compacted)return retry.result;
    if(!retry&&now()>=prior.free_image_retry_at)
      return metadata(root,p,channel,retryKey,fn,{rememberKey});
    throw Object.assign(Error('Free image request already attempted or cooling down'),
      {code:'LOCAL_SEARCH_ALREADY_ATTEMPTED',retry_at:new Date(prior.free_image_retry_at).toISOString()});
  }
  if(prior||!reserve(root,p,channel,key,{kind:'free_metadata',rememberKey})){
    const e=Error('Local search already attempted');e.code='LOCAL_SEARCH_ALREADY_ATTEMPTED';throw e;
  }
  try{
    const result=await fn();
    finish(root,p,channel,key,'settled',{result:result??null});return result;
  }catch(e){
    if(e.code==='FREE_IMAGE_PROVIDER_BACKOFF'){release(root,p,channel,key);throw e;}
    finish(root,p,channel,key,'failed',{errorClass:String(e.code||e.name||'provider_error').slice(0,80),
      freeImageRetryAt:channel==='image'&&Number.isFinite(e.free_image_retry_at)?e.free_image_retry_at:undefined});throw e;
  }
}
// Original-source calls share the same journal across scouts and paid
// completion. Store only cleaned evidence, never the fetched HTML. A
// redirect target is reserved before its GET, and aliases share results.
async function original(root,p,url,fn,{retryTransient=false}={}){
  if(!venue(root,p))return fn(()=>{});
  const key=sourceKey(url)+(retryTransient?'|explicit_transient_retry_1':''),prior=lookup(root,p,'information',key);
  if(prior?.result)return prior.result;
  const duplicate=()=>{const e=Error('Local original source already attempted');e.code='LOCAL_SEARCH_ALREADY_ATTEMPTED';return e;};
  if(prior||!reserve(root,p,'information',key,{kind:'original_url'}))throw duplicate();
  const claimed=[key];
  function redirect(next){
    const k=sourceKey(next);
    if(claimed.includes(k))throw duplicate();
    const old=lookup(root,p,'information',k);
    if(old?.result){const e=duplicate();e.code='LOCAL_SOURCE_REPLAY';e.result=old.result;throw e;}
    if(old||!reserve(root,p,'information',k,{kind:'redirect_target'}))throw duplicate();
    claimed.push(k);
  }
  let result;
  try{result=await fn(redirect);}
  catch(e){
    if(e.code==='LOCAL_SOURCE_REPLAY')result=e.result;
    else{
      for(const k of claimed){
        if(e.code==='HTTP_REQUEST_BUDGET_EXHAUSTED'&&claimed.length===1)release(root,p,'information',k);
        else finish(root,p,'information',k,'failed',{errorClass:require('./route-source-failure.cjs').classify(e)});
      }
      throw e;
    }
  }
  const record=recordOf(result);
  const final=normalizeUrl(record?.source_url);
  for(const k of claimed)finish(root,p,'information',k,record?'settled':'failed',
    {result,alias:final?sourceKey(final):undefined,errorClass:result?.probe?.status});
  return result;
}
// A terminal journal retains only hashed replay keys and final statuses.
// No URL lists or successful provider metadata survive this compaction.
// Same-campaign resume still cannot unknowingly repeat an old failed plan.
function compact(root,p,{preservedOriginals=null}={}){
  const dir=venue(root,p);if(!dir||!fs.existsSync(dir))return 0;
  let count=0;
  for(const channel of ['image','information']){
    const folder=path.join(dir,channel);if(!fs.existsSync(folder))continue;
    for(const name of fs.readdirSync(folder)){
      if(!/^[a-f0-9]{64}$/.test(name))continue;
      const file=path.join(folder,name,'luna-search-operation.json');
      if(!fs.existsSync(file))continue;
      const entry=read(file);
      if(entry.status==='attempt_started')continue; // unresolved intent survives
      if(entry.compacted===true)continue;
      const record=channel==='information'?recordOf(entry.result):null;
      if(record&&preservedOriginals&&!preservedOriginals.has(originalIdentity(record)))continue;
      atomic(file,{schema:1,status:entry.status,kind:entry.kind,compacted:true,...(typeof entry.operation_key==='string'?{operation_key:entry.operation_key}:{})});count++;
    }
  }
  return count;
}
// Private snapshots are cross-campaign evidence archives, never the
// same-campaign search/financial checkpoint. Omit full temporary query
// lists while retaining original source records, photos, facts and errors.
// File citations are research leads, not proof. Count only those not
// already processed or present in the durable gallery. The caller still
// has to resolve the exact original license metadata and review the image.
// Reuse the existing D6 single explicit transient retry; an unstarted
// provider refusal is not an exhausted file lead. No new retry policy.
function freeMetadataWork(root,p,key,{now=Date.now()}={}){
 const old=lookup(root,p,'image',key);
 if(!old)return 'open';
 if(old.status==='settled')return old.compacted?'done':'open';
 if(old.status==='failed'&&Number.isFinite(old.free_image_retry_at)){
  const retry=lookup(root,p,'image',key+'|explicit_transient_retry_1');
  if(retry)return retry.status==='settled'&&!retry.compacted?'open':'done';
  return now>=old.free_image_retry_at?'open':'deferred';
 }
 return 'done';
}
function pendingPhotoCitations(row,media={}){
 const {fileIdentity,canonicalFileUrl}=require('./route-photo-assignment.cjs');
 const known=new Set([...(row?.photo_search_history||[]).flatMap(x=>x.attempted_file_pages||[]),
   ...(row?.photo_cited_followup_attempts||[]),
   ...(media.photo_candidates||[]).map(x=>x.source_url),
   ...(media.alternatives||[]).map(x=>x.source_url)].map(fileIdentity).filter(Boolean));
 const all=[...(row?.photo_search_history||[]).flatMap(x=>x.cited_file_pages||[])];
 return [...new Map(all.map(x=>[fileIdentity(x),canonicalFileUrl(x)])).entries()]
   .filter(([id,url])=>id&&url&&!known.has(id)).map(([,url])=>url);
}
function archiveRow(row){
  if(!row)return row;
  const copy={...row};
  if(Array.isArray(copy.photo_search_history))copy.photo_search_history=copy.photo_search_history.map(x=>{
    const {attempted_file_pages,cited_file_pages,...summary}=x;
    return {...summary,attempted_file_count:attempted_file_pages?.length||x.attempted_file_count||0,
      ...(cited_file_pages?{cited_file_count:cited_file_pages.length}:{})};
  });
  if(row.continuation_v2===true){
    const leads=pendingPhotoCitations(row);
    if(leads.length)copy.unprocessed_photo_citation_leads=leads;
  }
  delete copy.photo_search_pending;
  if(copy.photo_cited_followup_attempts){copy.photo_cited_followup_count=copy.photo_cited_followup_attempts.length;delete copy.photo_cited_followup_attempts;}
  // Same-campaign payment checkpoints stay in the local place-result/ledger.
  for(const key of ['completion_adaptive_window','completion_official_window','initial_audit_window']){
    if(copy[key]?.audit_input?.extraction)copy.archived_unreviewed_extraction=copy[key].audit_input.extraction;
    delete copy[key];
  }
  return copy;
}
function archiveAdditional(extra){
  if(!extra)return extra;
  const {attempted_urls,rounds,...rest}=extra;
  return {...rest,attempted_urls:[],attempted_url_count:attempted_urls?.length||extra.attempted_url_count||0,
    rounds:(rounds||[]).map(({url,...x})=>x)};
}
function archiveBatch(batch){
  if(!batch)return batch;
  return {...batch,reports:(batch.reports||[]).map(x=>({...x,
    failed_attempts:(x.failed_attempts||[]).map(({url,...failure})=>failure)}))};
}
function archiveMedia(batch){
  if(!batch)return batch;
  return {...batch,reports:(batch.reports||[]).map(x=>{
    const {completed_free_photo_queries,...rest}=x;return rest;
  })};
}
function terminalCleanup(root,p,index){
  const dir=path.join(root,'places',String(index+1).padStart(3,'0'));
  const doc=(base,name)=>{const file=path.join(base,name);return fs.existsSync(file)?read(file):null;};
  const row=doc(dir,'place-result.json');
  if(row?.place_ref!==p.candidate_ref)return {status:'checkpoint_missing_keep_search_memory'};
  const state=doc(dir,'luna-completion-state.json');
  const pendingFields=['photo_search_pending','completion_adaptive_window','completion_official_window',
    'initial_audit_window','local_visual_pending'];
  const quality=row.quality_enrichment||{},phase=quality.information_followup_state?.phase;
  const ledger=doc(dir,'paid-calls.json');
  const wall=require('./route-luna-web-search-firewall.cjs');
  if(pendingFields.some(k=>row[k])||state?.image_pending_round||quality.repair_pending||
     quality.information_followup_state?.semantic_window||
     ['semantic_pending','source_pending','draft_pending','review_pending','review_received','blocked_charge_unknown','deferred_budget','deferred_time'].includes(phase)||
     ['deferred_budget','deferred_time','budget_unavailable','blocked_charge_unknown','image_search_deferred_budget',
       'image_search_charge_or_provider_unresolved','image_led_deferred_for_safe_retry'].includes(state?.status)||
     Object.values(ledger?.entries||{}).some(e=>!['settled','settled_unusable'].includes(e?.status))||wall.pendingSearch(dir))
    return {status:'pending_search_keep_search_memory'};
  const extra=doc(dir,'luna-extra-sources.json');
  if(extra?.pending_original_fetch)return {status:'pending_search_keep_search_memory'};
  const workingMedia=doc(dir,'media-batch-01.json')?.reports?.[0]||{};
  const crawlerState=doc(venue(root,p),'image-crawler-result.json');
  if(pendingPhotoCitations(row,workingMedia).length||crawlerState?.pending_links?.length)
    return {status:'pending_research_leads_keep_search_memory'};
  // An incomplete new cohort is not a license to discard useful metadata.
  // Keep the search journal until real completion; this is storage policy,
  // not a condition on whether another place may run.
  if(row.continuation_v2===true&&!(row.auto_release_gate?.automatic_card_ready===true&&
     row.quality_enrichment?.approved===true))
    return {status:'incomplete_card_keep_search_memory'};
  const batch=doc(dir,'source-batch-01.json');
  const workspace=doc(dir,'luna-place-workspace.json');
  const screen=doc(root,'luna-free-original-sources.json')?.entries?.[p.candidate_ref];
  const frozen=doc(root,'luna-frozen-free-source-supplement.json')?.entries?.[p.candidate_ref];
  const preserved=new Set([...(batch?.reports||[]).filter(x=>x.place_ref===p.candidate_ref).flatMap(x=>x.sources||[]),
    ...(extra?.records||[]),...(extra?.unconfirmed_source_records||[]).map(x=>x.record),
    ...(workspace?.place_ref===p.candidate_ref?workspace.records||[]:[]),
    ...(screen?.original_source_records||[]),...(screen?.unconfirmed_original_source_records||[]),
    ...(frozen?.records||[])].filter(Boolean).map(originalIdentity));
  // Preserve legacy failed-plan/URL keys before removing the plain-text
  // lists. Do not mutate payment or frozen preflight checkpoints.
  for(const url of extra?.attempted_urls||[]){
    const key=sourceKey(url);
    if(reserve(root,p,'information',key,{kind:'legacy_attempted_original'}))finish(root,p,'information',key,'legacy_attempted');
  }
  const fileIdentity=require('./route-photo-assignment.cjs').fileIdentity;
  for(const url of [...(row.photo_search_history||[]).flatMap(x=>x.attempted_file_pages||[]),...(row.photo_cited_followup_attempts||[])]){
    const id=fileIdentity(url);
    if(id&&reserve(root,p,'image','file:'+id,{kind:'legacy_attempted_file'}))finish(root,p,'image','file:'+id,'legacy_attempted');
  }
  // Each atomic write is safe to replay; compact only after originals and
  // hashes are saved. Unknown request intents remain untouched.
  if(extra)atomic(path.join(dir,'luna-extra-sources.json'),archiveAdditional(extra));
  // These are mutable working media reports, not the frozen preflight or
  // paid receipts. Keep image metadata and evidence, discard query lists.
  const media=doc(dir,'media-batch-01.json');
  if(media){
    for(const report of media.reports||[])for(const value of report.completed_free_photo_queries||[]){
      if(typeof value!=='string')continue;
      let key=null;
      if(value.startsWith('text:'))key=textKey(value.slice(5));
      else if(value.startsWith('commons:')||value.startsWith('expanded:')){
        const url=normalizeUrl(value.slice(value.indexOf(':')+1));
        if(url)key='commons:'+url;
      }
      if(key&&reserve(root,p,'image',key,{kind:'legacy_completed_free_query'}))
        finish(root,p,'image',key,'legacy_attempted');
    }
    atomic(path.join(dir,'media-batch-01.json'),archiveMedia(media));
  }
  atomic(path.join(dir,'place-result.json'),archiveRow(row));
  const crawler=path.join(venue(root,p),'image-crawler-result.json');
  if(fs.existsSync(crawler))fs.unlinkSync(crawler); // compacted journal and durable media report retain evidence
  const entries_compacted=compact(root,p,{preservedOriginals:preserved});
  require('./route-luna-visual-input.cjs').clearPreviewCache(root,p);
  return {status:'terminal_search_memory_compacted',entries_compacted};
}
const recordOf=result=>result?.record||result?.probe?.original_source_record||result?.probe?.unconfirmed_original_source_record||null;
const originalIdentity=record=>JSON.stringify([normalizeUrl(record?.source_url),record?.page_sha256]);
const sourceKey=url=>'url:'+normalizeUrl(url);
const textKey=query=>'text:'+normalizeText(query);
module.exports={normalizeText,normalizeUrl,sourceKey,textKey,lookup,reserve,finish,release,metadata,original,recordOf,originalIdentity,compact,venue,terminalCleanup,archiveRow,archiveAdditional,archiveBatch,archiveMedia,pendingPhotoCitations,freeMetadataWork};

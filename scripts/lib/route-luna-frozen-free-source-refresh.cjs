'use strict';
// FREE, bounded pre-paid refresh for an ALREADY FROZEN regional candidate queue.
// This file is supplementary: never replace a paid response, ledger, old source,
// candidate ordering or original screenshot / legal-rights record.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {atomic,read}=require('../route-area-review.cjs');
const sourceScreen=require('./route-luna-free-original-source-screen.cjs');
const sourceCache=require('./route-luna-source-cache.cjs');
const provenance=require('./route-luna-source-provenance.cjs');
const policy=require('./route-luna-site-policy.cjs');
const continuity=require('./route-luna-safe-continuation.cjs');
const FILE='luna-frozen-free-source-supplement.json';
const sha=s=>crypto.createHash('sha256').update(s).digest('hex');
function select(root){
  const seedFile=path.join(root,'luna-ai-candidate-pool.json');
  const queueFile=path.join(root,'luna-dynamic-candidate-queue.json');
  if(!fs.existsSync(seedFile)||!fs.existsSync(queueFile))
    throw Error('Frozen FREE refresh requires the existing immutable paid queue and seed');
  const seed=read(seedFile),queue=read(queueFile);
  if(!Array.isArray(seed.candidates)||!Array.isArray(queue.candidates)||
    queue.candidates.length<1||queue.candidates.length>10||
    queue.candidates.some((p,i)=>!p?.candidate_ref||
      queue.candidates.findIndex(q=>q.candidate_ref===p.candidate_ref)!==i))
    throw Error('Frozen candidate queue invalid');
  // Every source must retain its existing frozen candidate reference.
  if(seed.candidates.some((p,i)=>queue.candidates[i]?.candidate_ref!==p.candidate_ref))
    throw Error('Frozen seed cannot be reordered for FREE source refresh');
  // Never silently relabel saved card directories while browsing new pages.
  const places=queue.candidates.filter((p,i)=>{
    const file=path.join(root,'places',String(i+1).padStart(3,'0'),'place-result.json');
    if(!fs.existsSync(file))return false;
    const row=read(file);
    if(row.place_ref!==p.candidate_ref)throw Error('Historical candidate checkpoint order mismatch');
    return true;
  });
  return {places,queue_signature:queue.signature,
    frozen_identity_sha256:sha(fs.readFileSync(seedFile,'utf8'))};
}
function recordsFor(report,place){
  return (report.original_source_records||[]).filter(r=>
    sourceCache.supportedRecord(r)&&policy.titleRelevant(r,place))
    .slice(0,3).map(r=>({
      ...r,place_ref:place.candidate_ref,
      source_origin:'free_frozen_checkpoint_supplement_only',
      publisher_role:provenance.classify(r.source_url,place,r),
      original_paid_source_replaced:false,
      visitor_information_reauditing_required:true
    }));
}
async function refresh(root,{scan=sourceScreen.scanOne,maxPlaces=10}={}){
  if(!Number.isInteger(maxPlaces)||maxPlaces<1||maxPlaces>10)
    throw Error('Invalid FREE refresh bound');
  continuity.ensureFinanciallySettled(root);
  const {places,queue_signature,frozen_identity_sha256}=select(root);
  const file=path.join(root,FILE),old=fs.existsSync(file)?read(file):null;
  if(old&&(old.schema!==1||old.queue_signature!==queue_signature||
    old.frozen_identity_sha256!==frozen_identity_sha256||
    !old.entries||Array.isArray(old.entries)))
    throw Error('FREE source supplement belongs to a different frozen campaign');
  const data=old||{schema:1,queue_signature,frozen_identity_sha256,entries:{},
    paid_api_calls:0,original_paid_ledgers_unchanged:true,
    original_research_sources_unchanged:true,publication_allowed:false};
  let checked=0;
  for(const p of places.slice(0,maxPlaces)){
    const oldEntry=data.entries[p.candidate_ref];
    if(oldEntry?.free_scan_completed)continue;
    // Retry genuine FREE retrieval exceptions only twice with backoff.
    // A completed 403/robots check is preserved as an observation, not a
    // pretext for an unbounded crawler or a premature paid rewrite.
    if(oldEntry&&(oldEntry.attempt_count||1)>=3)continue;
    if(oldEntry&&Date.now()-Date.parse(oldEntry.observed_at||'')<120000)continue;
    let entry;
    try{
      const report=await scan(p,{root});
      if(report?.candidate_ref!==p.candidate_ref||report?.schema!==1||
        report?.paid_eur!==0)throw Error('Free scout returned invalid or non-free report');
      const records=recordsFor(report,p);
      entry={status:report.status,free_scan_completed:true,
        records,original_pages_newly_observed:records.length,
        publisher_provenance:provenance.summarize(records,p),
        observed_at:new Date().toISOString(),
        charge_usd:0,paid_api_calls:0,publication_allowed:false};
    }catch(error){
      entry={status:'free_retrieval_unavailable',free_scan_completed:false,
        records:[],error:String(error.message||error).slice(0,220),
        charge_usd:0,paid_api_calls:0,publication_allowed:false};
    }
    entry.attempt_count=(oldEntry?.attempt_count||0)+1;
    data.entries[p.candidate_ref]=entry;
    // Save each candidate's result: a crash cannot silently trigger a paid
    // revision as though the free stage had already been checked.
    atomic(file,data);checked++;
  }
  data.checked_candidate_count=Object.values(data.entries).filter(x=>
    x.free_scan_completed).length;
  data.new_original_page_count=Object.values(data.entries).reduce((n,x)=>
    n+Math.max(0,Number(x.original_pages_newly_observed)||0),0);
  data.candidates_needing_free_retry=places.filter(p=>
    !data.entries[p.candidate_ref]?.free_scan_completed)
    .map(p=>p.candidate_ref);
  data.ready_for_quality_revision=places.every(p=>
    data.entries[p.candidate_ref]?.free_scan_completed);
  data.revisions_not_authorized_by_free_research=true;
  data.checked_now=checked;
  atomic(file,data);
  return data;
}
function forPlace(root,place){
  const file=path.join(root,FILE);
  if(!fs.existsSync(file))return [];
  const data=read(file);
  if(data.schema!==1||!data.entries||Array.isArray(data.entries))
    throw Error('Invalid frozen free supplement');
  return (data.entries[place.candidate_ref]?.records||[]).filter(r=>
    r.place_ref===place.candidate_ref&&sourceCache.supportedRecord(r)&&
    policy.titleRelevant(r,place));
}
module.exports={FILE,select,recordsFor,refresh,forPlace};

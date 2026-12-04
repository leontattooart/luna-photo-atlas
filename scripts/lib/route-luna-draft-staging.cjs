'use strict';
// Always persist the private local outbox first. Missing credentials, an
// unavailable staging DB or oversized document never abort another card.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),zlib=require('node:zlib');
const {atomic,read}=require('../route-area-review.cjs');
const staging=require('./route-supabase-staging.cjs');
const searchMemory=require('./route-luna-place-search-memory.cjs');
const chunks=require('./route-luna-staging-chunks.cjs');
const STAGING_URL='https://fmrjnmzkizpqyxjyhemr.supabase.co';
const TABLE='route_luna_research_drafts',FILE='luna-draft-staging-outbox.json',RECOVERY='luna-private-staging-recovered.json';
const hash=x=>crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex');
// JSONB changes object key order. Hash a canonical JSON serialization so
// a retrieved snapshot can be verified independently of database ordering.
function stable(x){
 if(Array.isArray(x))return '['+x.map(stable).join(',')+']';
 if(x&&typeof x==='object')return '{'+Object.keys(x).filter(k=>x[k]!==undefined).sort().map(k=>JSON.stringify(k)+':'+stable(x[k])).join(',')+'}';
 return JSON.stringify(x);
}
function snapshotHash(x){
 const h=crypto.createHash('sha256');
 // Match JSON serialization semantics, sorted object keys, unchanged array
 // order. Plain persisted JSON is the contract, including null array holes.
 function visit(v,inArray=false){
   if(v&&typeof v.toJSON==='function')v=v.toJSON();
   if(Array.isArray(v)){h.update('[');for(let i=0;i<v.length;i++){if(i)h.update(',');visit(v[i],true);}h.update(']');return;}
   if(v&&typeof v==='object'){h.update('{');let first=true;
     for(const k of Object.keys(v).sort()){
       if(v[k]===undefined||typeof v[k]==='function'||typeof v[k]==='symbol')continue;
       if(!first)h.update(',');first=false;h.update(JSON.stringify(k)+':');visit(v[k]);
     }h.update('}');return;
   }
   h.update(JSON.stringify(v)??(inArray?'null':'null'));
 }
 visit(x);return h.digest('hex');
}
function doc(dir,name){const file=path.join(dir,name);try{return fs.existsSync(file)?read(file):null;}catch{return null;}}
// A missing optional source file is valid; an existing unreadable file is
// not equivalent to missing evidence. Do not upload a silently incomplete
// dossier or overwrite an existing outbox when a source checkpoint fails.
function sourceDoc(dir,name){
 const file=path.join(dir,name);
 return fs.existsSync(file)?read(file):null;
}
function dossier(root,p,index,row){
 const dir=path.join(root,'places',String(index+1).padStart(3,'0'));
 const seed=doc(root,'luna-ai-candidate-pool.json')||doc(root,'luna-dynamic-candidate-queue.json');
 if(!seed||!p?.candidate_ref||row?.place_ref!==p.candidate_ref||!/^[A-Z]{2}$/.test(p.country_code||''))return null;
 // Only research material; never credentials, provider charge receipts,
 // raw response headers, app account data or user authentication records.
 const openResearch=row.continuation_v2===true?{
   unprocessed_photo_citations:searchMemory.pendingPhotoCitations(row,doc(dir,'media-batch-01.json')?.reports?.[0]||{}),
   unverified_crawler_links:(require('./route-luna-image-webcrawler.cjs').previous(root,p)?.pending_links||[]),
   unverified_original_source_citations:(()=>{
     const pending=require('./route-luna-web-search-firewall.cjs').pendingSearch(dir);
     const cited=pending?.response?.sources||pending?.response?.source_citations||[];
     const allowed=require('./route-luna-complete-place.cjs').eligibleOriginalLink;
     return [...new Set(cited.map(x=>allowed(x,cited)).filter(Boolean))];
   })(),publication_allowed:false}:null;
 const research={snapshot_schema:2,candidate:p,place_result:searchMemory.archiveRow(row),
   ...(openResearch?{open_research_leads:openResearch}:{}),original_source_batch:searchMemory.archiveBatch(sourceDoc(dir,'source-batch-01.json')),
   additional_sources:searchMemory.archiveAdditional(sourceDoc(dir,'luna-extra-sources.json')),workspace:sourceDoc(dir,'luna-place-workspace.json'),
   media:searchMemory.archiveMedia(doc(dir,'media-batch-01.json')),completion:doc(dir,'luna-completion-state.json'),
   publication_allowed:false};
 // Snapshot digest intentionally includes the research state so later
 // changes produce a distinct version; exact same version is idempotent.
 return {campaign_sha256:hash(seed),candidate_ref:p.candidate_ref,snapshot_sha256:snapshotHash(research),
   country_code:p.country_code,name:p.name,dossier:research,publication_allowed:false};
}
// Only the oversized private JSON transport uses this lossless envelope.
// No schema migration or increased REST payload cap. Small snapshots retain
// the old representation. Verify the canonical ORIGINAL dossier digest on
// recovery, with a bounded decompression budget and no financial replay.
const MAX_WIRE=5*1024*1024,MAX_DECODED=64*1024*1024;
function packSnapshot(payload){
 if(Buffer.byteLength(JSON.stringify(payload),'utf8')<=MAX_WIRE)return payload;
 const raw=Buffer.from(JSON.stringify(payload.dossier),'utf8');
 if(raw.length>MAX_DECODED)return null;
 const compressed=zlib.gzipSync(raw,{level:6}).toString('base64');
 const packed={...payload,dossier:{snapshot_schema:3,encoding:'gzip+base64',
   decoded_bytes:raw.length,compressed_dossier:compressed,publication_allowed:false}};
 return Buffer.byteLength(JSON.stringify(packed),'utf8')<=MAX_WIRE?packed:null;
}
function unpackSnapshot(item){
 if(item?.dossier?.snapshot_schema!==3)return item;
 const d=item.dossier;
 if(item.publication_allowed!==false||d.publication_allowed!==false||
    d.encoding!=='gzip+base64'||!Number.isSafeInteger(d.decoded_bytes)||
    d.decoded_bytes<1||d.decoded_bytes>MAX_DECODED||
    typeof d.compressed_dossier!=='string'||d.compressed_dossier.length>MAX_WIRE||
    !/^[A-Za-z0-9+/]+={0,2}$/u.test(d.compressed_dossier))return null;
 try{
   const raw=zlib.gunzipSync(Buffer.from(d.compressed_dossier,'base64'),{maxOutputLength:d.decoded_bytes});
   if(raw.length!==d.decoded_bytes)return null;
   const decoded=JSON.parse(raw.toString('utf8'));
   if(decoded?.snapshot_schema!==2||decoded.publication_allowed!==false||
      snapshotHash(decoded)!==item.snapshot_sha256)return null;
   return {...item,dossier:decoded};
 }catch{return null;}
}
function config(){
 const url=String(process.env.ROUTE_LUNA_DRAFT_STAGING_URL||'').replace(/\/+$/,'');
 const key=process.env.ROUTE_EDITORIAL_SERVICE_ROLE_KEY;
 return url===STAGING_URL&&key?{base:url,key}:null;
}
async function saveDraft(root,p,index,row,{send=staging.request,settings=config()}={}){
 const dir=path.join(root,'places',String(index+1).padStart(3,'0'));
 try{
   const payload=dossier(root,p,index,row);
   if(!payload)return {status:'no_valid_private_dossier'};
   const file=path.join(dir,FILE),old=sourceDoc(dir,FILE);
   if(old?.snapshot_sha256===payload.snapshot_sha256&&old.status==='stored_private_staging')
     return {status:old.status,reused:true};
   const pending={schema:1,status:'pending_private_staging',snapshot_sha256:payload.snapshot_sha256,
     payload,publication_allowed:false};
   atomic(file,pending);
   if(!settings||settings.base!==STAGING_URL)return {status:'pending_private_staging_credentials'};
   const wire=packSnapshot(payload);
   if(!wire){
     if(!await chunks.upload(payload,{send,settings,table:TABLE}))return {status:'pending_private_staging_size_limit'};
   }else await send(settings,TABLE,{method:'POST',
     query:'on_conflict=campaign_sha256%2Ccandidate_ref%2Csnapshot_sha256',
     body:wire,prefer:'resolution=ignore-duplicates,return=minimal',timeoutMs:5000});
   atomic(file,{schema:1,status:'stored_private_staging',snapshot_sha256:payload.snapshot_sha256,
     publication_allowed:false});
   return {status:'stored_private_staging'};
 }catch{return {status:'pending_private_staging_retry',publication_allowed:false};}
}
// Never restore old receipts, preflight counters, approvals or paid stage
// checkpoints into a new budget. A recovered snapshot is an archive plus
// original-page leads and a narrowly revalidated factual draft.
function validSnapshot(item,p){
 const d=item?.dossier,c=d?.candidate,row=d?.place_result;
 return Boolean(item?.publication_allowed===false&&d?.publication_allowed===false&&
   d?.snapshot_schema===2&&row?.publication_allowed===false&&
   item.candidate_ref===p?.candidate_ref&&c?.candidate_ref===p.candidate_ref&&
   row?.place_ref===p.candidate_ref&&item.country_code===p.country_code&&c.country_code===p.country_code&&
   typeof p.source_url==='string'&&p.source_url===c.source_url&&
   Number.isFinite(p.latitude)&&Number.isFinite(p.longitude)&&
   p.latitude===c.latitude&&p.longitude===c.longitude&&
   /^[a-f0-9]{64}$/.test(item.campaign_sha256||'')&&
   !String(p.candidate_ref).startsWith('ci:')&&
   item.snapshot_sha256===snapshotHash(d));
}
function quoted(value){return encodeURIComponent('"'+String(value).replace(/\\/g,'\\\\').replace(/"/g,'\\"')+'"');}
function reuseOriginals(root,p,d){
 const cache=require('./route-luna-source-cache.cjs');
 const policy=require('./route-luna-site-policy.cjs');
 const originals=[...(d.original_source_batch?.reports||[]).filter(x=>x.place_ref===p.candidate_ref).flatMap(x=>x.sources||[]),
   ...(d.additional_sources?.records||[]),...(d.workspace?.place_ref===p.candidate_ref?d.workspace.records||[]:[])];
 const records=originals.filter(x=>cache.supportedRecord(x)&&policy.titleRelevant(x,p));
 cache.ingest(root,records,{origin:'private_staging_original_recovery'});
 return records.length;
}
async function restoreDraft(root,p,index,{send=staging.request,settings=config()}={}){
 const dir=path.join(root,'places',String(index+1).padStart(3,'0'));
 const file=path.join(dir,RECOVERY);
 try{
   if(fs.existsSync(path.join(dir,'place-result.json')))return {status:'local_progress_preferred'};
   if(fs.existsSync(dir)&&fs.readdirSync(dir).some(x=>x===FILE||x==='paid-calls.json'||/^ai-ledger-.*\.json$/.test(x)||x==='source-discovery-01.checkpoint.json'))
     return {status:'local_financial_checkpoint_preferred'};
   const seed=doc(root,'luna-ai-candidate-pool.json')||doc(root,'luna-dynamic-candidate-queue.json');
   if(!seed||!p?.candidate_ref||!p.source_url||!Array.isArray(seed.candidates)||
      !seed.candidates.some(x=>x.candidate_ref===p.candidate_ref))return {status:'no_eligible_recovery_identity'};
   const current=hash(seed);
   const old=doc(dir,RECOVERY);
   if(old?.campaign_sha256!==current&&validSnapshot(old,p)){
     return {status:'recovered_private_staging',reused:true,original_records:reuseOriginals(root,p,old.dossier)};
   }
   if(!settings||settings.base!==STAGING_URL||!settings.key)return {status:'private_recovery_credentials_missing'};
   const query='select=campaign_sha256,candidate_ref,snapshot_sha256,country_code,publication_allowed,dossier'
     +'&candidate_ref=eq.'+quoted(p.candidate_ref)+'&country_code=eq.'+encodeURIComponent(p.country_code)
     +'&publication_allowed=eq.false&order=created_at.desc,snapshot_sha256.desc&limit=1';
   const rows=await send(settings,TABLE,{query,timeoutMs:5000});
   if(!Array.isArray(rows)||rows.length>1)return {status:'private_recovery_invalid_response'};
   if(!rows.length)return {status:'no_private_snapshot'};
   const remote=rows[0];
   if(remote?.candidate_ref!==p.candidate_ref||remote.country_code!==p.country_code||remote.publication_allowed!==false)
     return {status:'private_recovery_identity_or_digest_mismatch'};
   if(remote.campaign_sha256===current)return {status:'same_campaign_financial_checkpoint_required'};
   const item=remote?.dossier?.snapshot_schema===4?
     await chunks.restore(remote,{send,settings,table:TABLE,snapshotHash}):unpackSnapshot(remote);
   if(!validSnapshot(item,p))return {status:'private_recovery_identity_or_digest_mismatch'};
   if(item.campaign_sha256===current)return {status:'same_campaign_financial_checkpoint_required'};
   fs.mkdirSync(dir,{recursive:true});
   atomic(file,item); // Only the snapshot; never materialize arbitrary paths.
   return {status:'recovered_private_staging',original_records:reuseOriginals(root,p,item.dossier)};
 }catch{return {status:'private_recovery_unavailable'};}
}
function recoveredExtraction(root,dir,p,source){
 try{
  const item=doc(dir,RECOVERY);
  const seed=doc(root,'luna-ai-candidate-pool.json')||doc(root,'luna-dynamic-candidate-queue.json');
  if(!seed||!validSnapshot(item,p)||item.campaign_sha256===hash(seed))return null;
  const prior=item.dossier.place_result.extraction;
  if(!prior?.facts?.length||!prior.proposed_copy)return null;
  const ai=require('./route-area-ai.cjs');
  const evidence=ai.collectEvidence(source,{all:true});
  const byId=new Map(evidence.map(e=>[e.evidence_id,e]));
  if(!prior.facts.every(f=>{const e=byId.get(f.evidence_id);return e&&e.source_url===f.source_url&&e.page_sha256===f.page_sha256&&typeof f.supporting_quote==='string'&&e.snippet.includes(f.supporting_quote);}))return null;
  // Re-run deterministic validation; the ordinary independent skeptic will
  // examine these facts and prose again before any new quality decision.
  const extraction=ai.validExtract({facts:prior.facts,tourist_suitability:prior.tourist_suitability,
    unresolved_questions:prior.unresolved_questions,...prior.proposed_copy},evidence);
  if(extraction.facts.length!==prior.facts.length)return null;
  const ids=[...new Set(extraction.facts.map(f=>f.evidence_id))];
  // A valid stored extraction should not be regenerated merely because
  // its cited evidence exceeds the former 18k proxy. Build the actual
  // independent audit locally to validate model context; the central
  // charge ledger will still check the real remaining allowance/time.
  const planned=require('./route-luna-audit-windows.cjs').plan(p,{evidence:ai.evidenceByIds(source,ids),extraction},
    {maxOutputTokens:950,allowSparse:true,expandedLunaEvidence:true});
  if(!planned.calls.length)return null;
  return {extraction,evidence_ids:ids};
 }catch{return null;}
}
module.exports={STAGING_URL,TABLE,FILE,RECOVERY,dossier,saveDraft,restoreDraft,recoveredExtraction,snapshotHash,validSnapshot,packSnapshot,unpackSnapshot};

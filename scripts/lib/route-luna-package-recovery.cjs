'use strict';
// National Luna dossier reuse: carry ONLY evidence/draft work to a new
// candidate slot. Financial ledgers never move: their charges remain with the
// original package and are included in the national spending calculation.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {atomic,read}=require('../route-area-review.cjs');
const EVIDENCE_FILES=['source-batch-01.json','luna-extra-sources.json','luna-place-workspace.json'];
const MAX_INDEX=50000;
function slot(i){return String(i+1).padStart(3,'0');}
function safePackageId(s){return typeof s==='string'&&/^[a-z0-9_-]{1,120}$/i.test(s);}
function register(root,packageId){
  if(!safePackageId(packageId))throw Error('Unsafe national dossier package ID');
  const file=path.join(root,'packages',packageId,'luna-dynamic-candidate-queue.json');
  const alternative=path.join(root,'packages',packageId,'luna-ai-candidate-pool.json');
  const src=fs.existsSync(file)?file:alternative;
  if(!fs.existsSync(src))return {};
  const listed=read(src).candidates||[];
  if(!Array.isArray(listed)||listed.length>1000)throw Error('Invalid candidate dossier index');
  const entries={};
  for(let i=0;i<listed.length;i++){
    const p=listed[i],entryPath=path.join(root,'packages',packageId,'places',
      slot(i),'place-result.json');
    if(!p?.candidate_ref||!p.source_url||!fs.existsSync(entryPath))continue;
    const row=read(entryPath);
    if(row.place_ref!==p.candidate_ref||row.status==='ready_for_import')continue;
    entries[p.candidate_ref]={package_id:packageId,slot:slot(i),
      candidate_ref:p.candidate_ref,source_url:p.source_url,
      country_code:p.country_code,status:row.status||'partial',
      research_stage:row.extraction?'draft_present':'evidence_only'};
  }
  return entries;
}
function restore(root,targetPackageDir,candidates,index,expectCountry){
  if(!root||!targetPackageDir||!Array.isArray(candidates)||!index||
     typeof index!=='object'||Object.keys(index).length>MAX_INDEX)
    throw Error('Invalid shared dossier recovery input');
  const restored=[];
  for(let i=0;i<candidates.length;i++){
    const target=candidates[i],pointer=index[target?.candidate_ref];
    if(!pointer||!safePackageId(pointer.package_id)||
       !/^\d{3,5}$/.test(pointer.slot||'')||pointer.country_code!==expectCountry||
       pointer.candidate_ref!==target.candidate_ref||
       pointer.source_url!==target.source_url)continue;
    const sourceDir=path.join(root,'packages',pointer.package_id,'places',pointer.slot);
    const sourceFile=path.join(sourceDir,'place-result.json');
    const destinationDir=path.join(targetPackageDir,'places',slot(i));
    const destinationFile=path.join(destinationDir,'place-result.json');
    if(path.resolve(sourceDir)===path.resolve(destinationDir)||
       fs.existsSync(destinationFile)||!fs.existsSync(sourceFile))continue;
    const oldRow=read(sourceFile);
    if(oldRow?.place_ref!==target.candidate_ref||oldRow.status==='ready_for_import'||
       !oldRow.extraction&&!oldRow.ai_audit&&!oldRow.visual_recommendations)continue;
    // Preserve original copy, model observations, source hashes, and visual
    // notes, but NEVER assume the old proof still applies to new Commons
    // metadata or to fresher visitor-fact expiry rules.
    const next={...oldRow,status:'needs_more_research',
      auto_release_gate:null,publication_allowed:false,
      quality_enrichment:oldRow.quality_enrichment?{
        ...oldRow.quality_enrichment,approved:false,audit:null,
        status:'recovered_prose_needs_reaudit'}:undefined,
      recovered_from:{package_id:pointer.package_id,slot:pointer.slot,
        previous_status:oldRow.status,proof_requires_recheck:true}};
    fs.mkdirSync(destinationDir,{recursive:true});
    for(const name of EVIDENCE_FILES){
      const from=path.join(sourceDir,name),to=path.join(destinationDir,name);
      if(fs.existsSync(from)&&!fs.existsSync(to)){
        const data=read(from);
        atomic(to,data);
      }
    }
    atomic(destinationFile,next);
    const digest=crypto.createHash('sha256').update(JSON.stringify(next)).digest('hex');
    atomic(path.join(destinationDir,'luna-dossier-recovery.json'),{
      schema:1,source_package:pointer.package_id,source_slot:pointer.slot,
      candidate_ref:target.candidate_ref,row_digest:digest,
      financial_ledger_copied:false,old_photos_not_automatically_approved:true,
      original_billed_work_preserved_in_source_package:true,
      publication_allowed:false});
    restored.push(target.candidate_ref);
  }
  return restored;
}
module.exports={EVIDENCE_FILES,register,restore};

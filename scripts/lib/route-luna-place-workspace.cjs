'use strict';
// Durable place-local original source inventory, independent of AI input limits.
const fs=require('node:fs'),path=require('node:path');
const {atomic,read}=require('../route-area-review.cjs');
const cache=require('./route-luna-source-cache.cjs');
const policy=require('./route-luna-site-policy.cjs');
const FILE='luna-place-workspace.json';
// Only transfer a validated identity review between the exact same original
// URL and content hash. Never transfer authority to another page/version.
function sameOriginal(a,b,place){
  if(a.source_url!==b.source_url||a.page_sha256!==b.page_sha256)return null;
  const identity=require('./route-luna-source-identity-review.cjs');
  const preferred=identity.valid(b,place)&&!identity.valid(a,place)?b:a;
  const at=[a,b].map(x=>x.last_checked_at||x.checked_at)
    .filter(x=>Number.isFinite(Date.parse(x))).sort((x,y)=>Date.parse(y)-Date.parse(x))[0];
  return at&&Date.parse(at)>Date.parse(preferred.last_checked_at||preferred.checked_at)?
    {...preferred,last_checked_at:at}:preferred;
}
function observe(dir,place,records){
  const current=records.filter(Boolean),ref=place.candidate_ref;
  if(!ref||!fs.existsSync(dir))return current;
  const file=path.join(dir,FILE);
  let old=null;
  if(fs.existsSync(file)){
    try{
      old=read(file);
      if(old?.schema!==1||old.place_ref!==ref||!Array.isArray(old.records))
        throw Error('workspace identity or schema mismatch');
    }catch{
      // Keep the existing checkpoint for recovery. Never replace it with
      // a smaller, apparently successful snapshot after a read failure.
      console.warn('ROUTE: original place workspace unreadable; existing checkpoint retained');
      // Do not silently use an incomplete current view as if it were complete.
      // This is a real storage failure, not a new source/quality requirement.
      throw Error('Original place workspace unreadable; restore the preserved checkpoint before further paid research');
    }
  }
  const map=new Map();
  let changed=!old;
  // Historical observations remain archived even if a newer name/alias
  // no longer qualifies them for current evidence. Do not prune originals.
  for(const rec of old?.records||[]){
    if(!cache.supportedRecord(rec))throw Error('Invalid archived original record; preserve workspace for recovery');
    const key=JSON.stringify([cache.canonical(rec.source_url),rec.page_sha256]);
    map.set(key,rec);
  }
  for(const rec of current){
    if(!cache.supportedRecord(rec)||!policy.titleRelevant(rec,place))continue;
    const key=JSON.stringify([cache.canonical(rec.source_url),rec.page_sha256]);
    const before=map.get(key);
    if(!before){map.set(key,rec);changed=true;}
    else{
      const merged=sameOriginal(before,rec,place);
      if(merged&&JSON.stringify(merged)!==JSON.stringify(before)){map.set(key,merged);changed=true;}
      else if(!merged&&Date.parse(rec.last_checked_at||rec.checked_at)>Date.parse(before.last_checked_at||before.checked_at)){
        map.set(key,{...before,last_checked_at:rec.last_checked_at||rec.checked_at});changed=true;
      }
    }
  }
  const snapshots=[...map.values()];
  if(changed){
    try{atomic(file,{schema:1,place_ref:ref,records:snapshots,claim_groups:old?.claim_groups||[],publication_allowed:false});}
    catch(error){
      console.warn('ROUTE: original place workspace update not persisted; previous checkpoint retained');
      throw error;
    }
  }
  const active=new Map();
  // Old snapshots are retained but only latest fetched version is current.
  for(const rec of [...current,...snapshots.filter(r=>policy.titleRelevant(r,place))]){
    const key=cache.canonical(rec.source_url);if(!key)continue;
    const before=active.get(key);
    const time=Date.parse(rec.last_checked_at||rec.checked_at||'');
    const prev=Date.parse(before?.last_checked_at||before?.checked_at||'');
    const merged=before&&sameOriginal(before,rec,place);
    if(merged)active.set(key,merged);
    else if(!before||(Number.isFinite(time)&&(!Number.isFinite(prev)||time>prev)))
      active.set(key,rec);
  }
  return [...active.values()];
}
// Exact claim grouping is a working index, never a new factual approval.
function observeFacts(dir,place,extraction,audit){
  const file=path.join(dir,FILE);
  if(!fs.existsSync(file))return;
  try{
    const state=read(file);
    if(state.schema!==1||state.place_ref!==place.candidate_ref)return;
    const before=JSON.stringify(state.claim_groups||[]);
    const groups=new Map((state.claim_groups||[]).map(x=>[x.key,x]));
    const reviews=new Map((audit?.facts_after_skeptic||[]).map(x=>[x.fact_id,x]));
    const clean=x=>typeof x==='string'?x.replace(/\s+/gu,' ').trim():'';
    for(const fact of extraction?.facts||[]){
      if(!fact.fact_id||!fact.evidence_id||!fact.source_url||!fact.kind||!clean(fact.value))continue;
      // Never merge differing prices, visitor groups, dates or scope.
      const key=JSON.stringify([fact.kind,clean(fact.value),clean(fact.scope),clean(fact.validity_note)]);
      const group=groups.get(key)||{key,kind:fact.kind,value:fact.value,scope:fact.scope,
        validity_note:fact.validity_note,source_refs:[]};
      const ref={fact_id:fact.fact_id,evidence_id:fact.evidence_id,source_url:fact.source_url,
        page_sha256:fact.page_sha256,checked_at:fact.checked_at,supporting_quote:fact.supporting_quote};
      const existing=group.source_refs.find(x=>x.fact_id===ref.fact_id&&x.page_sha256===ref.page_sha256);
      const review=reviews.get(fact.fact_id);
      const status=review?.review_status||'unreviewed';
      if(existing){if(review)existing.review_status=status;}
      else group.source_refs.push({...ref,review_status:status});
      groups.set(key,group);
    }
    const next=[...groups.values()];
    if(JSON.stringify(next)!==before)
      atomic(file,{...state,claim_groups:next});
  }catch{/* Paid responses and original sources remain the durable authority. */}
}
// Called only after explicit approved import succeeds; keep original
// source batches, published proof, payment receipts and historical audits.
function clearApproved(root,bundle,approval){
  // The importer has already verified the signed bundle; direct callers
  // cannot use a legacy digest or stale export for cleanup.
  if(approval.editorial_signoff!==true||approval.image_and_license_signoff!==true||
     approval.legal_rights_signoff!==true||
     bundle.digest_version!==2||bundle.digest!==approval.bundle_digest||
     require('./route-luna-review-digest.cjs').reviewDigest(bundle.cards,2)!==bundle.digest)return 0;
  const realRoot=fs.realpathSync(root);
  const inside=file=>{const rel=path.relative(realRoot,fs.realpathSync(file));
    return rel!==''&&rel!=='..'&&!rel.startsWith('..'+path.sep)&&!path.isAbsolute(rel);};
  const approved=new Set((approval.approved_places||[]).map(x=>x.place_ref));
  let removed=0;
  for(const item of bundle.cards||[]){
    if(!approved.has(item.place_ref)||!item.package_id||
       path.basename(item.package_id)!==item.package_id||['.','..'].includes(item.package_id))continue;
    const pkg=path.join(root,'packages',item.package_id);
    const places=path.join(pkg,'places');
    const exported=path.join(pkg,'route-ready-cards.json');
    if(!fs.existsSync(places)||!fs.existsSync(exported)||!inside(places)||!inside(exported))continue;
    const current=read(exported).cards||[];
    if(!current.some(x=>x.place_ref===item.place_ref&&
      x.evidence?.proof_digest===item.card?.evidence?.proof_digest&&
      JSON.stringify(x)===JSON.stringify(item.card)&&
      x.editorial_review_status==='independently_audited'))continue;
    for(const entry of fs.readdirSync(places,{withFileTypes:true})){
      if(!entry.isDirectory()||!/^\d+$/u.test(entry.name))continue;
      const file=path.join(places,entry.name,FILE);
      if(!fs.existsSync(file)||fs.lstatSync(file).isSymbolicLink()||!inside(file))continue;
      if(read(file).place_ref===item.place_ref){fs.unlinkSync(file);require('./route-luna-large-checkpoint.cjs').cleanup(file);removed++;}
    }
  }
  return removed;
}
module.exports={FILE,observe,observeFacts,clearApproved};

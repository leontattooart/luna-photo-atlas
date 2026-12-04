'use strict';
// L32 bridge between one fixed-five package and the shared campaign ledger.
// Used only when the immutable manifest carries the L32 marker
// (coordinator-mode sharedLedger). Steps inside route-luna-five-ai-led:
//  1. start:   read the ledger snapshot, keep it in the package archive,
//              give the names of held / finished places to discovery as
//              exclusions (prompt) - hard dedup is step 2.
//  2. select:  BEFORE the first paid research call reserve every selected
//              place; a place another package holds or finished is dropped
//              (the package continues with the rest, like any partial batch).
//              Keys come from the photo atlas (atlas_place_id) so spelling
//              variants of one place share one key.
//  3. run:     heartbeats keep the reservations alive while the queue runs.
//  4. finish:  every researched place is reported as premium (accept) or
//              rejected with its primary blocker and its cost; the rest of
//              the package spend (discovery) is booked as campaign spend.
//              A report that cannot reach the ledger is kept as a pending
//              file and retried on the next start of the same package.
const fs=require('node:fs'),path=require('node:path');
const L=require('./route-luna-campaign-ledger.cjs');
const START='luna-ledger-snapshot-start.json',RES='luna-ledger-reservations.json',REPORT='luna-ledger-report.json',PENDING='luna-ledger-report-pending.json';
const EUR_PER_USD=1.2,HEARTBEAT_MS=5*60000;
const readJson=f=>JSON.parse(fs.readFileSync(f,'utf8'));
function writeJson(file,value){const tmp=file+'.tmp-'+process.pid;fs.writeFileSync(tmp,JSON.stringify(value,null,1));fs.renameSync(tmp,file);}
function open(manifest,{store=null,now}={}){
 const budget=Number(manifest.ledger_budget_eur);
 return L.createLedger(store||L.supabaseStore(),{campaignId:manifest.ledger_campaign_id,budgetEur:Number.isFinite(budget)&&budget>0?budget:Number(process.env.ROUTE_LUNA_LEDGER_BUDGET_EUR||0),...(now?{now}:{})});
}
function keyFor(candidate,atlas){
 if(atlas){
  const lib=require('./route-luna-photo-atlas.cjs');
  const m=lib.lookup(atlas,candidate);
  if(m&&m.score>=2)return m.place.atlas_place_id;
 }
 return L.placeKey(candidate);
}
// Names for the discovery prompt: everything other packages hold or finished.
function exclusions(snapshot){
 return [...new Set([...snapshot.accepted,...snapshot.rejected,...snapshot.in_progress].map(r=>r.name).filter(n=>typeof n==='string'&&n.length>=3))].slice(-400);
}
async function start(root,ledger){
 const snap=await ledger.snapshot();
 const file=path.join(root,START);
 if(!fs.existsSync(file))writeJson(file,{schema:1,snapshot:snap,publication_allowed:false});
 else writeJson(path.join(root,'luna-ledger-snapshot-latest.json'),{schema:1,snapshot:snap,publication_allowed:false});
 return snap;
}
async function reserveSelection(root,ledger,candidates,{holder,atlas=null,estimateEur=0.2}={}){
 const kept=[],dropped=[],keys={};
 for(const c of candidates){
  const key=keyFor(c,atlas);
  const r=await ledger.reserve({...c,atlas_place_id:key.startsWith('name:')?undefined:key,category:c.primary_category||c.category||null},holder,{estimateEur});
  if(r.reserved){kept.push(c);keys[c.candidate_ref]=r.key;}
  else dropped.push({candidate_ref:c.candidate_ref,name:c.name,key:r.key,reason:r.reason});
 }
 writeJson(path.join(root,RES),{schema:1,holder,keys,dropped,publication_allowed:false});
 return {kept,dropped,keys};
}
function reservations(root){const f=path.join(root,RES);return fs.existsSync(f)?readJson(f):null;}
// Resume of a frozen package: its reservations must still be its own.
async function confirm(root,ledger,holder){
 const r=reservations(root);if(!r)return [];
 const lost=[];
 for(const key of Object.values(r.keys)){try{await ledger.heartbeat(key,holder);}catch(e){if(e.code==='LEDGER_RESERVATION_LOST')lost.push(key);else throw e;}}
 if(lost.length)throw Object.assign(Error('LEDGER_RESERVATION_LOST: '+lost.join(', ')),{code:'LEDGER_RESERVATION_LOST',lost});
 return Object.values(r.keys);
}
function heartbeats(ledger,keys,holder,{intervalMs=HEARTBEAT_MS,log=()=>{}}={}){
 const failures=[];
 const timer=setInterval(()=>{for(const k of keys)ledger.heartbeat(k,holder).catch(e=>{failures.push({key:k,error:String(e.message).slice(0,120)});log('ledger heartbeat failed: '+k);});},intervalMs);
 timer.unref?.();
 return {stop:()=>clearInterval(timer),failures};
}
const reasonCode=x=>String(x||'unknown').toLowerCase().replace(/[^a-z0-9_]+/gu,'_').replace(/^_+|_+$/gu,'').slice(0,80).padEnd(3,'_');
// Outcomes of every researched place of this package (from its own files).
function outcomes(root,researchedCandidates,keys,atlas=null){
 const out=[];
 for(let i=0;i<researchedCandidates.length;i++){
  const c=researchedCandidates[i],file=path.join(root,'places',String(i+1).padStart(3,'0'),'place-result.json');
  if(!fs.existsSync(file))continue;
  const row=readJson(file);if(row.place_ref!==c.candidate_ref)continue;
  const premium=row.status==='ready_for_import';
  const blocker=row.research_outcome?.proof_diagnosis?.primary_blocker||row.research_outcome?.outcome||row.status;
  out.push({candidate_ref:c.candidate_ref,name:c.name,key:keys[c.candidate_ref]||keyFor(c,atlas),premium,
   reason:premium?null:reasonCode(blocker),cost_eur:+((Number(row.budget_used_or_reserved_usd)||0)*EUR_PER_USD).toFixed(4)});
 }
 return out;
}
// Idempotent: a resumed package never reports a place twice and books only
// the spend that is not booked yet.
async function report(root,ledger,{holder,rows,packageSpendEur}){
 const file=path.join(root,REPORT),prev=fs.existsSync(file)?readJson(file):null;
 const already=new Set((prev?.reported||[]).map(r=>r.candidate_ref));
 const done=[...(prev?.reported||[])],pending=[];
 for(const r of rows){
  if(already.has(r.candidate_ref))continue;
  try{
   if(r.premium)await ledger.accept(r.key,holder,{costEur:r.cost_eur});
   else await ledger.reject(r.key,holder,{reason:r.reason,costEur:r.cost_eur});
   done.push(r);
  }catch(e){
   // A replacement place this package never reserved: book its cost only.
   if(e.code==='LEDGER_RESERVATION_LOST'){try{await ledger.spend(r.cost_eur);done.push({...r,unreserved:true});}catch{pending.push(r);}continue;}
   pending.push(r);
  }
 }
 const placeSpend=[...done,...pending].reduce((s,r)=>s+r.cost_eur,0);
 const otherTotal=Math.max(0,+(packageSpendEur-placeSpend).toFixed(4));
 const bookedBefore=Number(prev?.other_spend_booked_eur)||0;
 let booked=bookedBefore;
 const delta=+(otherTotal-bookedBefore).toFixed(4);
 if(delta>0){try{await ledger.spend(delta);booked=otherTotal;}catch{}}
 const result={schema:1,holder,reported:done,pending,other_package_spend_eur:otherTotal,other_spend_booked_eur:booked,publication_allowed:false};
 writeJson(file,result);
 const pf=path.join(root,PENDING);
 if(pending.length||booked<otherTotal)writeJson(pf,{schema:1,holder,rows:pending,package_spend_eur:packageSpendEur,publication_allowed:false});
 else if(fs.existsSync(pf))fs.unlinkSync(pf);
 return result;
}
async function retryPending(root,ledger){
 const f=path.join(root,PENDING);if(!fs.existsSync(f))return null;
 const p=readJson(f);
 return report(root,ledger,{holder:p.holder,rows:p.rows,packageSpendEur:p.package_spend_eur});
}
module.exports={START,RES,REPORT,PENDING,HEARTBEAT_MS,open,keyFor,exclusions,start,reserveSelection,reservations,confirm,heartbeats,outcomes,report,retryPending,reasonCode};

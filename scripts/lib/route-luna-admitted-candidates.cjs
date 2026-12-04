'use strict';
// L20.10b: structural registry only. No replacement authority or runtime
// admission writer. The original seed, clock and charge ledger stay intact.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {isDeepStrictEqual:eq}=require('node:util');
const {read,atomic}=require('../route-area-review.cjs');
const mode=require('./route-luna-coordinator-mode.cjs'),budget=require('./route-luna-budget-policy.cjs'),clock=require('./route-luna-time-budget.cjs'),finance=require('./route-luna-coordinator-finance.cjs');
const gallery=require('./route-luna-adaptive-images.cjs'),regional=require('./route-luna-bodensee-regional.cjs'),unique=require('./route-luna-unique-ready.cjs');
const FILE='luna-admitted-candidate-registry.json',VERSION='LUNA_ADMITTED_CANDIDATE_REGISTRY_V1';
const SEED='luna-ai-candidate-pool.json',IDENTITY='luna-ai-campaign-identity.json';
const sha=x=>crypto.createHash('sha256').update(x).digest('hex');
const hash=x=>sha(JSON.stringify(x));
const isHash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/u.test(x);
const copy=x=>JSON.parse(JSON.stringify(x));
function fail(s){throw Error('FINANCIAL_STATE_UNSAFE: adaptive registry '+s);}
function keys(x,expected){return Boolean(x&&typeof x==='object'&&!Array.isArray(x)&&eq(Object.keys(x).sort(),[...expected].sort()));}
function readPlain(file){
 try{if(!fs.lstatSync(file).isFile())fail('nonregular anchor or registry file');return read(file);}
 catch(e){if(/FINANCIAL_STATE_UNSAFE/u.test(String(e.message)))throw e;fail('missing/unreadable '+path.basename(file));}
}
function rawHash(file){if(!fs.lstatSync(file).isFile())fail('nonregular anchor');return sha(fs.readFileSync(file));}
function maxReserve(goal){return Math.min(goal,4);}
function validPlace(p){
 if(!p||typeof p.candidate_ref!=='string'||!p.candidate_ref.trim()||
    typeof p.name!=='string'||!p.name.trim()||!Number.isFinite(p.latitude)||Math.abs(p.latitude)>90||
    !Number.isFinite(p.longitude)||Math.abs(p.longitude)>180||!/^[A-Z]{2}$/u.test(p.country_code||''))fail('invalid candidate');
 gallery.checkedRequirements(p);
}
function inBoxes(p,boxes){
 return Array.isArray(boxes)&&boxes.some(b=>Array.isArray(b)&&b.length===4&&b.every(Number.isFinite)&&b[0]<=b[2]&&b[1]<=b[3]&&p.latitude>=b[0]&&p.latitude<=b[2]&&p.longitude>=b[1]&&p.longitude<=b[3]);
}
function bound(root){
 root=path.resolve(root);
 const token=finance.owner(root);
 // Read each authoritative anchor as a regular file before using existing
 // parsers. Bind exact bytes, not caller-provided hashes or mutable token.
 const files=[budget.MANIFEST,SEED,clock.CLOCK_FILE,IDENTITY].map(f=>path.join(root,f));
 const before=files.map(rawHash);
 const manifest=budget.readCampaignBudget(root),seed=readPlain(files[1]),fixed=clock.readFixedClock(root),identity=readPlain(files[3]);
 if(!mode.replacementEnabled(manifest)||!mode.assertMode(manifest,seed))fail('policy is not enabled');
 if(manifest.policy!=='EUR100_FIXED_FIVE_DEEP_V1'||manifest.goal!==5||manifest.country_code!==seed.country_code||
    seed.schema!==1||seed.goal!==manifest.goal||seed.publication_allowed!==false||
    seed.fixed_five_deep_research!==true||seed.independent_place_budget!==true||seed.continuation_v2!==true||
    seed.national_proportional_cohort===true||seed.discovery_mode!=='luna_led'||
    !Array.isArray(seed.candidates)||seed.candidates.length<1||seed.candidates.length>manifest.goal)fail('invalid original seed or authorization');
 if(!fixed||fixed.policy!=='FIXED_FIVE_ORIGINAL_DEADLINE_V2'||fixed.eligible_count!==seed.candidates.length||
    !eq(fixed.candidate_refs,seed.candidates.map(p=>p.candidate_ref)))fail('original clock/cohort mismatch');
 clock.verifyFrozenDebit(root,fixed);
 budget.independentCohort(root);
 if(!keys(identity,['schema','signature','publication_allowed'])||identity.schema!==1||identity.publication_allowed!==false||typeof identity.signature!=='string')fail('invalid original campaign identity');
 let signature;try{signature=JSON.parse(identity.signature);}catch{fail('invalid campaign identity signature');}
 const area=signature?.area;
 if(!area||area.area_id!==seed.area_id||area.country_code!==seed.country_code||signature.fixedFive!==true||signature.national===true)fail('foreign original campaign identity');
 const mixed=regional.assertSeed(seed);
 if(regional.assertArea(area)!==mixed)fail('regional scope mismatch');
 const refs=new Set();
 for(const p of seed.candidates){
  validPlace(p);
  if(refs.has(p.candidate_ref)||(!mixed&&p.country_code!==seed.country_code))fail('duplicate or foreign original candidate');
  refs.add(p.candidate_ref);
 }
 gallery.assertPool(seed);
 if(finance.owner(root)!==token||!eq(before,files.map(rawHash)))fail('owner or original anchors changed during read');
 const anchor={manifest_sha256:before[0],seed_sha256:before[1],clock_sha256:before[2],campaign_identity_sha256:before[3],
    original_goal:manifest.goal,original_count:seed.candidates.length,original_cap_cents:manifest.research_budget_cap_cents,original_deadline_ms:fixed.original_deadline_ms};
 return {root,token,manifest,seed,area,mixed,anchor,binding:hash([VERSION,anchor])};
}
function genesis(b){
 const body={schema:1,policy:VERSION,anchor:copy(b.anchor),binding:b.binding,publication_allowed:false};
 const genesis_sha256=hash(body);
 return {...body,genesis_sha256,events:[],head_sha256:genesis_sha256};
}
function eventBody(b,previous,sequence,slot,outgoing,p,evidence){
 return {schema:1,kind:outgoing?'replace_slot':'fill_vacant_slot',binding:b.binding,previous_sha256:previous,sequence,
  slot,previous_index:outgoing?.index??null,previous_ref:outgoing?.candidate.candidate_ref??null,
  admitted_index:b.seed.candidates.length+sequence,candidate:copy(p),admission_evidence_sha256:evidence,publication_allowed:false};
}
function checkNew(b,p,entries){
 validPlace(p);
 if(b.mixed?!regional.verified(p):p.country_code!==b.seed.country_code||
    !inBoxes(p,[...(b.area.boxes||[]),...(b.area.expansion_boxes||[])]))fail('foreign replacement geography');
 if(entries.some(x=>unique.duplicateAssessment(x.candidate,p).kind!=='different')||
    (b.mixed&&regional.duplicate(p,entries.map(x=>x.candidate))))fail('duplicate or ambiguous previously admitted candidate');
}
function project(b,j,{expectedHead=null}={}){
 const g=genesis(b);
 if(!keys(j,Object.keys(g))||j.schema!==1||j.policy!==VERSION||j.publication_allowed!==false||
    j.binding!==b.binding||!eq(j.anchor,b.anchor)||j.genesis_sha256!==g.genesis_sha256||
    !Array.isArray(j.events)||j.events.length>maxReserve(b.manifest.goal))fail('invalid registry anchor or admission bound');
 const entries=b.seed.candidates.map((candidate,i)=>({index:i+1,slot:i+1,candidate:copy(candidate),state:'current',origin:'original'}));
 let head=g.genesis_sha256;
 for(let i=0;i<j.events.length;i++){
  const e=j.events[i],out=entries.find(x=>x.slot===e?.slot&&x.state==='current');
  const vacant=!out&&mode.scaleResilience(b.manifest)&&Number.isSafeInteger(e?.slot)&&e.slot>b.seed.candidates.length&&e.slot<=b.manifest.goal;
  if((!out&&!vacant)||!isHash(e?.admission_evidence_sha256))fail('invalid outgoing slot or missing decision binding');
  checkNew(b,e.candidate,entries);
  const body=eventBody(b,head,i+1,e.slot,out,e.candidate,e.admission_evidence_sha256);
  const next=hash(body);
  if(!eq(e,{...body,event_sha256:next}))fail('invalid admission chain, ordering or identity');
  if(out){out.state='parked';out.parked_by_sequence=i+1;}
  entries.push({index:e.admitted_index,slot:e.slot,candidate:copy(e.candidate),state:'current',origin:'reserve',admitted_by_sequence:i+1});
  head=next;
 }
 if(j.head_sha256!==head||expectedHead!==null&&expectedHead!==head)fail('registry head mismatch or truncated checkpoint');
 return {policy:VERSION,binding:b.binding,head_sha256:head,entries,current:entries.filter(x=>x.state==='current'),
    parked:entries.filter(x=>x.state==='parked'),original_goal:b.manifest.goal,original_count:b.seed.candidates.length,
    admissions:j.events.length,remaining_admissions:maxReserve(b.manifest.goal)-j.events.length,
    // These are occupied scheduling slots, not Premium/financial states.
    // 10d/e/f/g must prove current state and authorization before any use.
    authorizes_replacement:false,authorizes_paid_request:false,publication_allowed:false};
}
function assertDirectories(b,view){
 const dir=path.join(b.root,'places');
 if(!fs.existsSync(dir))return;
 const known=new Set(view.entries.map(x=>String(x.index).padStart(3,'0')));
 for(const e of fs.readdirSync(dir,{withFileTypes:true})){
  if(e.name==='_discovery')continue;
  if((e.isDirectory()||e.isSymbolicLink())&&!known.has(e.name))fail('unregistered place directory');
  if(e.isSymbolicLink())fail('linked place directory');
  if(e.isDirectory()&&known.has(e.name)){
   const result=path.join(dir,e.name,'place-result.json');
   if(fs.existsSync(result)){
    const row=readPlain(result),entry=view.entries.find(x=>String(x.index).padStart(3,'0')===e.name);
    if(row.place_ref!==entry.candidate.candidate_ref||row.publication_allowed!==false)fail('place directory belongs to another candidate');
   }
  }
 }
}
function load(root,{expectedHead=null}={}){
 const b=bound(root),j=readPlain(path.join(b.root,FILE)),view=project(b,j,{expectedHead});
 assertDirectories(b,view);
 if(finance.owner(b.root)!==b.token)fail('owner changed');
 return {journal:j,...view};
}
// Explicit genesis creation only, before research queue/work. A resume
// with missing registry never guesses a new history. No replacement writer.
function initialize(root){
 const b=bound(root),file=path.join(b.root,FILE);
 if(fs.existsSync(file))return load(root);
 if(fs.existsSync(path.join(b.root,'luna-dynamic-candidate-queue.json'))||
    fs.existsSync(path.join(b.root,'luna-ai-campaign-result.json')))fail('missing registry for already started campaign');
 const j=genesis(b),view=project(b,j);
 assertDirectories(b,view);
 for(const entry of view.entries){
  const dir=path.join(b.root,'places',String(entry.index).padStart(3,'0'));
  if(fs.existsSync(dir)&&fs.readdirSync(dir).some(n=>n==='place-result.json'||n==='paid-calls.json'||n==='luna-completion-state.json'||/^ai-ledger-.*\.json$/u.test(n)))fail('missing registry for existing research');
 }
 if(finance.owner(b.root)!==b.token)fail('owner changed');
 atomic(file,j);
 return load(root,{expectedHead:j.head_sha256});
}
// In-memory structural transition for future admission integration and
// offline tests. Digest is an opaque reference, NOT a valid verdict.
// This never writes the journal, releases money, or starts a worker.
function preview(root,{slot,previousRef,candidate,evidenceSha256,expectedHead}={}){
 if(!isHash(expectedHead)||!isHash(evidenceSha256))fail('missing expected head or evidence binding');
 const b=bound(root),old=load(root,{expectedHead}),out=old.current.find(x=>x.slot===slot);
 const vacant=!out&&previousRef===null&&mode.scaleResilience(b.manifest)&&Number.isSafeInteger(slot)&&slot>b.seed.candidates.length&&slot<=b.manifest.goal;
 if(!vacant&&(!out||out.candidate.candidate_ref!==previousRef))fail('stale or invalid outgoing slot');
 if(old.remaining_admissions<=0)fail('admission bound exhausted');
 checkNew(b,candidate,old.entries);
 const body=eventBody(b,old.head_sha256,old.admissions+1,slot,out,candidate,evidenceSha256),event={...body,event_sha256:hash(body)};
 const journal={...old.journal,events:[...old.journal.events,event],head_sha256:event.event_sha256};
 const view=project(b,journal);
 if(finance.owner(b.root)!==b.token)fail('owner changed');
 return {journal,...view};
}
module.exports={FILE,VERSION,maxReserve,initialize,load,preview};

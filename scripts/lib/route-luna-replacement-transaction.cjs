'use strict';
// L20.10f: local owner-locked metadata transaction only. The existing
// execution and direct charge gates remain closed. No worker is called.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{isDeepStrictEqual:eq}=require('node:util');
const {read}=require('../route-area-review.cjs'),registry=require('./route-luna-admitted-candidates.cjs'),reserve=require('./route-luna-lazy-reserve.cjs'),finance=require('./route-luna-coordinator-finance.cjs'),envelope=require('./route-luna-replacement-envelope.cjs'),clock=require('./route-luna-time-budget.cjs'),safe=require('./route-luna-safe-continuation.cjs'),pool=require('./route-luna-resource-pool.cjs');
const FILE='luna-replacement-transaction.json',MARKER='luna-admission-origin.json',VERSION='LUNA_REPLACEMENT_TRANSACTION_V1';
const hash=finance.hash,isHash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/u.test(x);
function fail(s){throw Error('FINANCIAL_STATE_UNSAFE: replacement transaction '+s);}
const dirFor=(root,index)=>path.join(root,'places',String(index).padStart(3,'0'));
function regular(file){if(!fs.lstatSync(file).isFile())fail('nonregular transaction file');return read(file);}
function syncDir(dir){const fd=fs.openSync(dir,'r');try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
function durable(root,file,value){
 // All three targets live on the same filesystem. A temp in root is
 // inert after process loss; it cannot be confused with a place or ledger.
 const temp=path.join(root,'.luna-admission-tmp-'+crypto.randomUUID());
 let fd;
 try{
  fd=fs.openSync(temp,'wx',0o600);fs.writeFileSync(fd,JSON.stringify(value,null,2)+'\n');fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;
  fs.renameSync(temp,file);syncDir(path.dirname(file));if(path.dirname(file)!==root)syncDir(root);
 }finally{if(fd!==undefined)fs.closeSync(fd);fs.rmSync(temp,{force:true});}
}
function save(root,body){durable(root,path.join(root,FILE),{...body,checkpoint_sha256:hash(body)});}
function dossierDigest(dir){
 if(!fs.existsSync(dir)||!fs.lstatSync(dir).isDirectory())fail('outgoing dossier missing');
 const rows=[],buffer=Buffer.alloc(65536);
 function visit(d,rel){
  for(const name of fs.readdirSync(d).sort()){
   const file=path.join(d,name),key=rel?rel+'/'+name:name,stat=fs.lstatSync(file);
   if(stat.isDirectory()){rows.push([key,'dir']);visit(file,key);continue;}
   if(!stat.isFile())fail('nonregular outgoing dossier entry');
   const h=crypto.createHash('sha256'),fd=fs.openSync(file,'r');
   try{for(let n;(n=fs.readSync(fd,buffer,0,buffer.length,null))>0;)h.update(buffer.subarray(0,n));}
   finally{fs.closeSync(fd);}
   rows.push([key,stat.size,h.digest('hex')]);
  }
 }
 visit(dir,'');return hash(rows);
}
function marker(record){
 const e=record.event;
 return {schema:1,policy:VERSION,registry_binding:e.binding,event_sha256:e.event_sha256,
  admission_evidence_sha256:e.admission_evidence_sha256,slot:e.slot,index:e.admitted_index,candidate_ref:e.candidate.candidate_ref,
  previous_index:e.previous_index,previous_ref:e.previous_ref,publication_allowed:false};
}
function validRecord(r,binding,previous,sequence){
 if(!r||!r.event||!r.evidence||!r.prior_evidence||!isHash(r.advice_sha256))fail('invalid transition record');
 const {record_sha256,...body}=r,e=r.event,{event_sha256,...eventBody}=e;
 const vacancy=e.kind==='fill_vacant_slot'&&e.previous_index===null&&e.previous_ref===null;
 if(!isHash(record_sha256)||hash(body)!==record_sha256||hash(eventBody)!==event_sha256||
   e.schema!==1||!(vacancy?r.parked_dossier_sha256===null:e.kind==='replace_slot'&&isHash(r.parked_dossier_sha256))||
   e.binding!==binding||e.previous_sha256!==previous||e.sequence!==sequence||e.publication_allowed!==false||
   r.evidence.policy!==envelope.VERSION||r.evidence.registry_head_sha256!==previous||
   e.admission_evidence_sha256!==hash(r.evidence)||r.evidence.prior_evidence_sha256!==hash(r.prior_evidence)||
   r.prior_evidence.registry_binding!==binding||r.prior_evidence.registry_head_sha256!==previous||
   r.prior_evidence.slot!==e.slot||r.prior_evidence.previous_ref!==e.previous_ref||r.prior_evidence.previous_index!==e.previous_index||
   r.prior_evidence.reserve_ref!==e.candidate?.candidate_ref||r.prior_evidence.reserve_candidate_sha256!==hash(e.candidate)||
   r.prior_evidence.owner_sha256!==r.evidence.owner_sha256||
   r.publication_allowed!==false)fail('invalid or unbound transaction record');
 return e.event_sha256;
}
function outgoingDigest(root,event){return event.kind==='fill_vacant_slot'?null:dossierDigest(dirFor(root,event.previous_index));}
function assertMarker(root,r,{pending=false}={}){
 const dir=dirFor(root,r.event.admitted_index),file=path.join(dir,MARKER);
 if(!fs.existsSync(dir)){if(pending)return false;fail('committed admission directory missing');}
 if(!fs.lstatSync(dir).isDirectory())fail('invalid admission directory');
 if(pending&&fs.readdirSync(dir).some(n=>n!==MARKER))fail('work started before transaction completion');
 if(!fs.existsSync(file)){if(pending)return false;fail('committed admission marker missing');}
 if(!eq(regular(file),marker(r)))fail('admission marker mismatch');
 return true;
}
function inspect(root){
 root=path.resolve(root);
 const token=finance.owner(root),view=registry.load(root),file=path.join(root,FILE);
 if(!fs.existsSync(file))fail('missing independent admission checkpoint');
 const {checkpoint_sha256,...body}=regular(file);
 if(!isHash(checkpoint_sha256)||hash(body)!==checkpoint_sha256||body.schema!==1||body.policy!==VERSION||
   body.registry_binding!==view.binding||body.genesis_head!==view.journal.genesis_sha256||body.publication_allowed!==false||
   !Array.isArray(body.committed)||!Array.isArray(body.aborted)||body.committed.length>registry.maxReserve(view.original_goal)||
   body.aborted.length>32||!Object.hasOwn(body,'pending'))fail('invalid independent checkpoint');
 let head=body.genesis_head;
 for(let i=0;i<body.committed.length;i++){
  const r=body.committed[i];head=validRecord(r,view.binding,head,i+1);
  if(!eq(r.event,view.journal.events[i]))fail('registry rollback or committed event mismatch');
  assertMarker(root,r);
  if(outgoingDigest(root,r.event)!==r.parked_dossier_sha256)fail('parked dossier changed');
 }
 if(body.committed_head!==head)fail('independent committed head mismatch');
 let phase='idle',outgoingChanged=false;
 if(body.pending!==null){
  const r=body.pending,next=validRecord(r,view.binding,head,body.committed.length+1);
  if(view.head_sha256===head&&view.admissions===body.committed.length){
   if(fs.existsSync(dirFor(root,r.event.admitted_index)))fail('new directory before registry commit');
   outgoingChanged=outgoingDigest(root,r.event)!==r.parked_dossier_sha256;
   phase='prepared';
  }else if(view.head_sha256===next&&view.admissions===body.committed.length+1&&eq(view.journal.events.at(-1),r.event)){
   if(outgoingDigest(root,r.event)!==r.parked_dossier_sha256)fail('registered outgoing dossier changed');
   assertMarker(root,r,{pending:true});phase='registered';
  }else fail('pending transition and registry disagree');
 }else if(view.head_sha256!==head||view.admissions!==body.committed.length)fail('registry head not independently committed');
 if(finance.owner(root)!==token)fail('owner changed');
 return {root,token,view,body,phase,outgoingChanged};
}
function initialize(root){
 root=path.resolve(root);const token=finance.owner(root),view=registry.load(root),file=path.join(root,FILE);
 if(fs.existsSync(file))return inspect(root);
 // 10g must initialize this before any original worker. Never reconstruct
 // a lost checkpoint from an already started registry/work directory.
 if(view.admissions||view.entries.some(e=>fs.existsSync(dirFor(root,e.index))))fail('missing checkpoint for started campaign');
 if(finance.owner(root)!==token)fail('owner changed');
 save(root,{schema:1,policy:VERSION,registry_binding:view.binding,genesis_head:view.head_sha256,
  committed_head:view.head_sha256,committed:[],aborted:[],pending:null,publication_allowed:false});
 return inspect(root);
}
function response(status,fields={}){
 return {schema:1,policy:VERSION,status,...fields,authorizes_paid_request:false,authorizes_resource_release:false,
  authorizes_worker_execution:false,publication_allowed:false};
}
function abortPrepared(x,reason){
 if(x.phase!=='prepared'||finance.owner(x.root)!==x.token)fail('cannot abort after registry commit');
 const body=x.body;
 if(body.aborted.length>=32)fail('aborted intent bound exhausted');
 save(x.root,{...body,pending:null,aborted:[...body.aborted,{record_sha256:body.pending.record_sha256,previous_head:body.committed_head,reason}]});
 return response('preserved_original',{reason,registry_head_sha256:body.committed_head});
}
function finishRegistered(x){
 if(x.phase!=='registered'||finance.owner(x.root)!==x.token)fail('not registered or owner changed');
 const r=x.body.pending,dir=dirFor(x.root,r.event.admitted_index);
 safe.ensureFinanciallySettled(x.root);
 envelope.projection(x.root,{expectedHead:r.event.event_sha256});
 if(!fs.existsSync(dir)){fs.mkdirSync(dir,{mode:0o700});syncDir(path.dirname(dir));}
 if(!assertMarker(x.root,r,{pending:true}))durable(x.root,path.join(dir,MARKER),marker(r));
 const checked=inspect(x.root);
 if(checked.phase!=='registered'||!eq(checked.body.pending,r)||finance.owner(x.root)!==x.token)fail('transition changed before finish');
 save(x.root,{...checked.body,committed_head:r.event.event_sha256,committed:[...checked.body.committed,r],pending:null});
 const done=inspect(x.root);
 return response('committed',{registry_head_sha256:done.view.head_sha256,record_sha256:r.record_sha256,
  admitted_index:r.event.admitted_index,previous_index:r.event.previous_index,candidate_ref:r.event.candidate.candidate_ref});
}
function recover(root){
 const x=inspect(root);
 safe.ensureFinanciallySettled(x.root);
 if(x.phase==='prepared'){
  // No registry change means no admission. After any restart, discard the
  // stale decision rather than using its old owner/time. A fresh request
  // can reconsider the same lead if the original resources still fit.
  return abortPrepared(x,'uncommitted_intent_requires_fresh_review');
 }
 // Registry rename is the point of no return. Finishing private metadata
 // is allowed even after the original time expires; no research or charge.
 if(x.phase==='registered')return finishRegistered(x);
 return response('idle',{registry_head_sha256:x.view.head_sha256});
}
function checkedReview(x,advice,vacancy){
 const q=envelope.review(x.root,{advice,expectedHead:x.view.head_sha256,vacancy});
 if(q.decision!=='consider_resource_feasible_reserve')return {blocked:q.reason||'remaining_work_not_validated'};
 const e=q.evidence,prior=q.revalidation?.evidence,p=q.revalidation?.reserve_candidate;
 if(!e||!prior||!p||e.policy!==envelope.VERSION||hash(e)!==q.evidence_sha256||
   hash(prior)!==q.revalidation.evidence_sha256||e.prior_evidence_sha256!==hash(prior)||
   q.revalidation.decision!=='consider_validated_reserve'||q.outcome?.fits!==true||
   [q,q.revalidation].some(a=>a.authorizes_paid_request!==false||a.authorizes_replacement!==false||a.publication_allowed!==false)||
   e.registry_head_sha256!==x.view.head_sha256||prior.registry_head_sha256!==x.view.head_sha256||
   prior.registry_binding!==x.view.binding||e.owner_sha256!==hash(x.token)||prior.owner_sha256!==hash(x.token)||
   prior.previous_ref!==(vacancy?null:advice?.candidate_ref)||prior.previous_index!==(vacancy?null:advice?.original_index)||
   prior.reserve_ref!==p.candidate_ref||prior.reserve_candidate_sha256!==hash(p))fail('invalid fresh decision binding');
 const actual=envelope.projection(x.root,{expectedHead:x.view.head_sha256}),card=actual.cards.find(c=>c.index===prior.previous_index&&c.candidate_ref===prior.previous_ref&&c.slot===prior.slot);
 if(vacancy){
  if(x.view.current.some(entry=>entry.slot===prior.slot))fail('vacant slot changed');
 }else if(!card||card.state!=='current'||card.certificate?.reason!=='terminal_incomplete'||
   hash(card.certificate)!==prior.terminal_certificate_sha256)fail('outgoing terminal release changed');
 for(const k of ['original_cap_usd','original_base_usd','discovery_held_usd','total_held_usd','original_deadline_ms','effective_deadline_ms'])
  if(e[k]!==actual[k])return {blocked:'original_resources_changed'};
 const available=reserve.load(x.root),lead=reserve.selectLead(available);
 if(!lead||available.inventory_sha256!==prior.reserve_inventory_sha256||!eq(lead.candidate,p)||
   lead.preflight_sha256!==prior.reserve_preflight_sha256)return {blocked:'reserve_changed'};
 const fit=envelope.fit({remaining_usd:actual.remaining_usd,remaining_ms:actual.remaining_ms,cards:e.active_holds,newCard:e.reserve_completion});
 if(!fit.fits||fit.required_total_usd!==e.required_total_usd||fit.required_total_ms!==e.required_total_ms)return {blocked:fit.reason};
 if(finance.owner(x.root)!==x.token)fail('owner changed');
 return {evidence:e,prior,p};
}
function admit(root,{advice=null,expectedHead,vacancy=false}={}){
 const x=inspect(root);
 if(x.phase!=='idle')return recover(x.root); // never start a second transaction on recovery
 if(!isHash(expectedHead))return response('preserved_original',{reason:'missing_expected_head'});
 if(expectedHead!==x.view.head_sha256){
  const prior=x.body.committed.find(r=>r.event.previous_sha256===expectedHead&&r.advice_sha256===hash(vacancy?null:advice));
  if(prior)return response('already_committed',{registry_head_sha256:x.view.head_sha256,admitted_index:prior.event.admitted_index});
  return response('preserved_original',{reason:'stale_expected_head'});
 }
 if(x.body.aborted.length>=32||x.view.remaining_admissions<=0)return response('preserved_original',{reason:'transition_bound_exhausted'});
 const q=checkedReview(x,advice,vacancy);
 if(q.blocked)return response('preserved_original',{reason:q.blocked});
 const next=registry.preview(x.root,{slot:q.prior.slot,previousRef:q.prior.previous_ref,candidate:q.p,evidenceSha256:hash(q.evidence),expectedHead});
 const event=next.journal.events.at(-1),recordBody={event,evidence:q.evidence,prior_evidence:q.prior,advice_sha256:hash(vacancy?null:advice),
  parked_dossier_sha256:outgoingDigest(x.root,event),publication_allowed:false};
 const record={...recordBody,record_sha256:hash(recordBody)};
 if(finance.owner(x.root)!==x.token)fail('owner changed before intent');
 save(x.root,{...x.body,pending:record}); // durable before authoritative mutation
 const prepared=inspect(x.root);
 if(prepared.outgoingChanged)return abortPrepared(prepared,'outgoing_evidence_changed_after_intent');
 const fresh=checkedReview(prepared,advice,vacancy);
 if(fresh.blocked||!eq(fresh.evidence,q.evidence)||!eq(fresh.prior,q.prior)||!eq(fresh.p,q.p))
  return abortPrepared(prepared,fresh.blocked||'decision_changed_after_intent');
 const final=inspect(x.root),actual=envelope.projection(x.root,{expectedHead});
 if(final.phase!=='prepared'||!eq(final.body.pending,record)||finance.owner(x.root)!==x.token)fail('intent changed before registry commit');
 if(final.outgoingChanged)return abortPrepared(final,'outgoing_evidence_changed_after_review');
 if(actual.remaining_ms<=record.evidence.required_total_ms+clock.MIN_SAFE_PAID_REQUEST_WINDOW_MS||
   actual.total_held_usd!==record.evidence.total_held_usd||actual.effective_deadline_ms!==record.evidence.effective_deadline_ms)
  return abortPrepared(final,'resources_changed_after_intent');
 // One atomic registry rename parks the old slot and admits the new one.
 // Do not create the new place directory before this commit point.
 durable(x.root,path.join(x.root,registry.FILE),next.journal);
 return finishRegistered(inspect(x.root));
}
module.exports={FILE,MARKER,VERSION,initialize,inspect,recover,admit};

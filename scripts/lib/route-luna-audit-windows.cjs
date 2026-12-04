'use strict';
const ai=require('./route-area-ai.cjs');
const key=e=>JSON.stringify([e.evidence_id,e.source_url,e.page_sha256]);
function plan(place,{evidence,extraction,prose_evidence_keys=[]},{maxOutputTokens=900,allowSparse=false,expandedLunaEvidence=false,build=ai.buildCall,strictCompleteContext=false}={}){
 const call=(items,output=maxOutputTokens)=>build('skeptic',place,items,extraction,{
   model:'gpt-6-luna',maxOutputTokens:output,allowSparse,expandedSkepticEvidence:true,expandedLunaEvidence});
 if(strictCompleteContext){
   const available=new Map(evidence.map(e=>[key(e),e]));
   if(prose_evidence_keys.some(k=>!available.has(k))||(extraction.facts||[]).some(f=>{
     const e=available.get(key(f));
     return !e||typeof f.supporting_quote!=='string'||!f.supporting_quote||!e.snippet.includes(f.supporting_quote);
   }))return {calls:[],error:'A required fact quote or full draft passage is missing; no partial audit',evidence_missing:true};
 }
 try{return {calls:[call(evidence)],split:false};}
 catch(error){if(error.code!=='LUNA_CONTEXT_REQUIRES_WINDOWS')throw error;}
 const cited=new Set((extraction.facts||[]).map(key));
 const available=new Map(evidence.map(e=>[key(e),e]));
 const prose=new Set(prose_evidence_keys);
 if([...cited,...prose].some(k=>!available.has(k)))return {calls:[],error:'A claimed fact or prose input lacks its exact original passage',context_overflow:true};
 // The newly written prose is based on the extraction window. Preserve
 // that whole window (not only its cited facts) in EVERY audit part.
 const mandatory=e=>prose.has(key(e))||e.field==='geographic_place_identity';
 const output=Math.max(maxOutputTokens,3000);
 const attempt=items=>{try{return call(items,output);}catch(e){if(e.code!=='LUNA_CONTEXT_REQUIRES_WINDOWS')throw e;return null;}};
 function pack(core,extra){
   if(!extra.length)return null;
   // Empty core is legitimate for a draft without structured claims.
   if(core.length&&!attempt(core))return null;
   const calls=[];
   for(let at=0;at<extra.length;){
     let lo=1,hi=extra.length-at,best=null,n=0;
     while(lo<=hi){const mid=Math.floor((lo+hi)/2),chunk=extra.slice(at,at+mid),fullKeys=new Set(chunk.map(key)),
       c=attempt([...core.filter(e=>!e.split_audit_exact_quote_only||!fullKeys.has(key(e))),...chunk]);
       if(c){best=c;n=mid;lo=mid+1;}else hi=mid-1;}
     if(!best)return null;
     calls.push(best);at+=n;
   }
   return calls;
 }
 // Every part sees ALL claims and original cited passages, all the
 // context used for the current draft, and the geographic proofs.
 let calls=pack(evidence.filter(e=>mandatory(e)||cited.has(key(e))),
   evidence.filter(e=>!mandatory(e)&&!cited.has(key(e))));
 if(calls)return {calls,split:true};
 // If the full cited core is too large (or leaves too little room for
 // a remaining full excerpt), retain each verbatim supporting quote in
 // every part instead. Every full original is still reviewed in a part.
 const quotes=new Map();
 for(const f of extraction.facts||[]){
   const e=available.get(key(f));
   if(typeof f.supporting_quote!=='string'||!f.supporting_quote||!e.snippet.includes(f.supporting_quote))
     return {calls:[],error:'Missing exact supporting quote for complete split audit',context_overflow:true};
   if(mandatory(e))continue;
   const id=JSON.stringify([key(f),f.supporting_quote]);
   if(!quotes.has(id))quotes.set(id,{...e,snippet:f.supporting_quote,split_audit_exact_quote_only:true});
 }
 calls=pack([...evidence.filter(mandatory),...quotes.values()],evidence.filter(e=>!mandatory(e)));
 if(!calls)return {calls:[],error:'Mandatory full draft context, claim proofs or original passage exceed safe model context; no partial approval',context_overflow:true};
 return {calls,split:true};
}
function combine(audits,extraction){
 const rejected=new Set(audits.flatMap(a=>a.rejected_fact_ids));
 const conflicts=new Map();
 for(const a of audits){
   if(!Array.isArray(a.structured_conflicts)||a.structured_conflicts.length!==a.contradictions.length)
     throw Error('Split audit requires structured conflict results');
   for(const c of a.structured_conflicts){
     const resolution=c.editorial_resolution;
     const safe=resolution?.fact_ids?.some(id=>rejected.has(id))?{...c,editorial_resolution:null}:c;
     const k=JSON.stringify([safe.topic,safe.geographic,safe.description]);
     const prior=conflicts.get(k);
     // Never choose one conflicting editorial decision arbitrarily.
     conflicts.set(k,prior&&JSON.stringify(prior.editorial_resolution)!==JSON.stringify(safe.editorial_resolution)?{...safe,editorial_resolution:null}:safe);
   }
 }
 const decisions=new Map(),ambiguous=new Set();
 const choiceKey=c=>JSON.stringify([...(c.editorial_resolution?.fact_ids||[])].sort());
 for(const c of conflicts.values())if(c.editorial_resolution){
   const k=choiceKey(c),choice=JSON.stringify([c.editorial_resolution.mode,c.editorial_resolution.preferred_fact_id||null]);
   if(decisions.has(k)&&decisions.get(k)!==choice)ambiguous.add(k);
   decisions.set(k,choice);
 }
 const structured_conflicts=[...conflicts.values()].map(c=>c.editorial_resolution&&ambiguous.has(choiceKey(c))?{...c,editorial_resolution:null}:c);
 return {rejected_fact_ids:[...rejected],facts_after_skeptic:extraction.facts.map(f=>({...f,review_status:rejected.has(f.fact_id)?'skeptic_rejected':'needs_human_review'})),
   concerns:[...new Set(audits.flatMap(a=>a.concerns))],contradictions:structured_conflicts.map(c=>c.description),structured_conflicts,
   recommendation:audits.some(a=>a.recommendation==='reject_candidate')?'reject_candidate':audits.some(a=>a.recommendation==='insufficient_evidence')?'insufficient_evidence':'needs_human_review',
   human_fact_checker_completed:false,human_skeptic_completed:false,publication_allowed:false,
   split_audit:{completed_windows:audits.length,all_claims_in_each_window:true}};
}
async function review(root,dir,place,input,charge,{kind,maxOutputTokens,allowSparse=false,expandedLunaEvidence=false,build,strictCompleteContext=false}={}){
 const p=plan(place,input,{maxOutputTokens,allowSparse,expandedLunaEvidence,build,strictCompleteContext});
 if(!p.calls.length)return {status:p.evidence_missing?'evidence_missing':'context_unfit',error:p.error,context_overflow:!p.evidence_missing};
 const audits=[];
 for(const c of p.calls){
   // Existing charged() checks an exact durable receipt BEFORE budget and
   // time gates. Stable input/order makes split audit resumable after a crash.
   const stage=p.split?kind+'_window_'+c.request_sha256.slice(0,24):kind;
   const reply=charge.d7Recovery===true?await require('./route-luna-unusable-recovery.cjs').recover(root,dir,stage,c,charge.d7Raw,
     {validate:output=>Boolean(ai.validAudit(output,input.extraction))}):await charge(root,dir,stage,c);
   if(reply.status!=='settled')return reply;
   try{audits.push(ai.validAudit(reply.output,input.extraction));}
   catch(error){return {status:'unusable_paid',error:String(error.message).slice(0,180)};}
 }
 try{return {status:'settled',audit:p.split?combine(audits,input.extraction):audits[0]};}
 catch(error){return {status:'unusable_paid',error:String(error.message).slice(0,180)};}
}
module.exports={plan,combine,review};

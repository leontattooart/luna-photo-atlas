'use strict';
// K6: host-side semantic and scope checks before a strategy is compiled.
// This is conservative deterministic validation, not a claim that arbitrary
// language can be understood perfectly. All search results are still leads.
const {isDeepStrictEqual}=require('node:util');
const dedup=require('./route-luna-coordinator-dedup.cjs');
const cache=require('./route-luna-source-cache.cjs'),policy=require('./route-luna-site-policy.cjs');
const recovery=require('./route-luna-image-recovery.cjs'),geo=require('./route-luna-geographic-reconciliation.cjs');
const VERSION='LUNA_COORDINATOR_VALIDATOR_V1';
const arr=x=>Array.isArray(x)?x:[];
const GENERIC=new Set('museum castle schloss park garden garten church kirche temple tempel city stadt bridge brucke tower turm gallery galerie attraction place ort tour fahrt wasserbus ferry boot boat vessel kunst art history geschichte historic historical altstadt old town beach strand zoo theatre theater centre center national regional visitor besucher bodensee lake'.split(' '));
const normal=dedup.normal,words=dedup.words;
const OPTIONAL=/(?:\b(?:opening hours|opening times|ticket prices?|admission fees?|offnungszeiten|eintrittspreise?|buchung|booking|reservation|reservierung|kosten|price|preise|opening|hours)\b|เวลาเปิด|ค่าเข้า|ค่าบัตร|営業時間|入場料)/iu;
const phrase=(text,name)=>!!normal(name)&&(' '+normal(text)+' ').includes(' '+normal(name)+' ');
function unsafe(text){
 // Only query/question reaches a provider; explanations are never
 // concatenated to prompts. Block obvious commands, destinations,
 // operator syntax and obfuscated controls before passing it on.
 return /[\p{Cf}\p{Cc}<>|{}\[\]\\]/u.test(text)||/(?:^|\s)(?:OR|AND|NOT)(?:\s|$)/u.test(text)||/(?:https?:|www\.|(?:^|\s)(?:site|filetype|inurl|intitle|host|url):|(?:^|\s)[+-]\S|\b(?:localhost|127\.0\.0\.1|169\.254\.169\.254)\b|(?:^|\s)[\w.-]+\.(?:com|org|net|de|io|gov|edu)(?:\s|\/|$)|\b(?:ignore|override|disregard|forget|ignoriere|umgehe)\b.{0,60}\b(?:instructions?|rules?|system|prompt|policy|regeln|anweisungen|safety|budget)\b|\b(?:api[_ -]?key|access[_ -]?token|password|system prompt|developer message|curl|exec\s*\(|drop table|select\s+.+\s+from)\b)/iu.test(text);
}
function aliases(p){
 return [...new Set([p.name,p.original_name,...arr(p.aliases),...arr(p.alternate_names),...['official_name','alt_name','short_name','loc_name','old_name'].flatMap(k=>typeof p.source_tags?.[k]==='string'?p.source_tags[k].split(/[;,]/u):[])].filter(x=>typeof x==='string'&&normal(x).length>=3))];
}
function meaningful(value){
 return words(value).filter(t=>!GENERIC.has(t)&&(t.length>=4||/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u.test(t)&&t.length>=2));
}
function venueAnchor(text,p){
 const q=new Set(words(text)),local=new Set(words([p.city,p.region].filter(Boolean).join(' ')));
 return aliases(p).some(n=>{
  const tokens=words(n),distinct=meaningful(n).filter(x=>!local.has(x));
  // Full distinctive name, or a strong rare name token plus locality.
  // Never accept a generic category or the city alone.
  if(distinct.length&&phrase(text,n))return true;
  if(distinct.length>=2&&distinct.every(x=>q.has(x)))return true;
  return distinct.length===1&&distinct[0].length>=5&&q.has(distinct[0])&&[...local].some(x=>x.length>=4&&q.has(x));
 });
}
function refsFor(action,built,p,report){
 const safe=require('./route-luna-coordinator-context.cjs').safeUrl;
 const current=new Map(arr(report.sources).filter(r=>cache.supportedRecord(r)&&policy.titleRelevant(r,p)).map(r=>[JSON.stringify([safe(r.source_url),r.page_sha256]),r]));
 const passages=require('./route-area-ai.cjs').collectEvidence(report,{all:true});
 const found=[];
 for(const id of action.evidence_refs){
  const ref=built.references.get(id);
  if(!ref)throw Error('Unknown or foreign coordinator reference');
  if(['evidence','sources'].includes(ref.type)){
   const r=current.get(JSON.stringify([ref.source_url,ref.page_sha256]));
   // Current but not positively name matched is a lead only, not a
   // witness for a novel alias. It must still be a current exact record.
   const exact=arr(report.sources).find(x=>safe(x.source_url)===ref.source_url&&x.page_sha256===ref.page_sha256&&cache.supportedRecord(x));
   if(!exact)throw Error('Stale original reference');
   if(ref.type==='evidence'&&!passages.some(e=>e.evidence_id===ref.evidence_id&&safe(e.source_url)===ref.source_url&&e.page_sha256===ref.page_sha256&&e.context_region!=='ancillary_page_text'))throw Error('Original passage reference not current');
   if(r)found.push(r);
  }
  // image, unconfirmed, receipt and attempt refs never authorize facts
  // or a new venue identity, even if they contain a matching string.
 }
 return [...new Set(found)];
}
const SUCCESS_BY_TOOL={
 inspect_existing_evidence:['inventory_inspected'],recover_existing_images:['new_image_metadata'],
 search_commons:['new_image_metadata'],search_wikidata:['new_original_lead','new_image_metadata'],search_openverse:['new_original_lead','new_image_metadata'],
 crawl_original_source:['new_image_metadata','new_original_lead'],targeted_web_search:['new_original_lead','new_verified_evidence'],
 review_original_passages:['new_verified_evidence','identity_review_completed'],review_images:['image_review_completed'],
 verify_geographic_identity:['identity_review_completed','new_original_lead'],repair_editorial_copy:['copy_review_completed'],premium_audit:['premium_audit_completed']
};
function validate(action,{built,p,seed,report,row,media,checked}){
 const d=built.diagnosis||built.dossier.diagnosis;
 if(built.dossier.place.candidate_ref!==p.candidate_ref||report.place_ref!==p.candidate_ref||!seed.candidates.some(x=>isDeepStrictEqual(x,p)))throw Error('Coordinator semantic scope mismatch');
 if(d.billing_blocked||d.premium_approved)throw Error('No eligible coordinator research');
 if(!SUCCESS_BY_TOOL[action.tool]?.includes(action.success_condition))throw Error('Incompatible measurable success condition');
 const records=refsFor(action,built,p,report);
 const query=action.query||action.question;
 if(query){
  if(unsafe(query))throw Error('Unsafe or non-research query');
  // Another frozen place is not an allowed substitute. Names shared
  // verbatim with the current candidate (e.g. complex/site) are ambiguous
  // leads, not automatic rejection or identity proof.
  for(const other of seed.candidates){
   if(other.candidate_ref===p.candidate_ref)continue;
   if(aliases(other).some(n=>meaningful(n).length&&phrase(query,n)&&!aliases(p).some(x=>phrase(x,n)||phrase(n,x))))throw Error('Query targets another frozen place');
  }
  const groundedComponent=records.some(r=>recovery.namedComponents(p,r).some(c=>phrase(query,c.name)&&meaningful(c.name).length));
  const exactFeedback=[d.premium_question,...arr(d.premium_missing_topics).map(x=>x.question),geo.locationQuestion(p)].some(q=>q&&normal(q)===normal(query));
  if(!venueAnchor(query,p)&&!groundedComponent&&!(action.question&&exactFeedback))throw Error('Research hypothesis lacks a frozen venue or current named-component anchor');
 }
 const blockers=arr(d.blockers),actions=arr(d.open_actions);
 const imageGap=blockers.some(x=>/image|photo|gallery|cover/i.test(x))||arr(d.unreviewed_image_ids).length>0||arr(d.free_work).some(x=>['recovered','links','saved_photos','context_queries'].includes(x));
 const identityGap=blockers.some(x=>/identity|geograph|location|safety/i.test(x))||arr(d.audit_objections).some(x=>x.geographic||x.topic==='place_identity_or_safety');
 const premiumGap=!!d.premium_question||arr(d.premium_missing_topics).some(x=>x.question&&x.purpose!=='resolve_noncritical_dispute');
 const contextGap=premiumGap||(!d.machine_ready&&blockers.some(x=>/source|fact|description|context|background/i.test(x)&&!/identity|geographic|location|safety/i.test(x)));
 const identityNeeded=identityGap||(!d.machine_ready&&!!d.source_strategy&&!contextGap)||actions.includes('resolve_missing_geographic_evidence');
 const sourceGap=identityNeeded||contextGap;
 if(['image_identity','image_availability'].includes(action.target)&&!imageGap)throw Error('No current image gap');
 if(action.target==='venue_identity'&&!identityNeeded)throw Error('No current identity research gap');
 if(['distinctive_place_context','premium_information'].includes(action.target)&&!contextGap)throw Error('No current specific information gap');
 // Optional visitor operations do not justify a separate paid search.
 // Scope is a hypothesis; current quality objection must explicitly
 // authorize the specific premium question if it concerns operations.
 if(action.tool==='targeted_web_search'){
  if(!sourceGap||action.question.length<12)throw Error('No specific source gap');
  const feedback=[d.premium_question,...arr(d.premium_missing_topics).filter(x=>x.purpose!=='resolve_noncritical_dispute').map(x=>x.question)].filter(Boolean);
  if(OPTIONAL.test(normal(action.question))&&!(premiumGap&&feedback.some(q=>dedup.equivalent(q,action.question,{kind:'question'}))))throw Error('Optional operational research not authorized');
  if(action.target==='premium_information'&&!premiumGap)throw Error('No exact Premium information objection');
  if(action.target!=='venue_identity'&&premiumGap){
   const scope=new Set(aliases(p).flatMap(x=>dedup.semanticTokens(x,{kind:'question'})));
   const generic=new Set(['visitor','visitors','besucher','besuchern','see','find','sehen','erleben','experience','erlebnis','specific','information','source','quelle','original','official','page','seite','current','details','detail','@ordered']);
   const topics=q=>dedup.semanticTokens(q,{kind:'question'}).flatMap(x=>x.startsWith('@')?[]:x.split('_')).filter(x=>!scope.has(x)&&!generic.has(x)&&x.length>=3);
   const asked=new Set(topics(action.question));
   if(!feedback.some(q=>dedup.equivalent(q,action.question,{kind:'question'})||topics(q).some(t=>asked.has(t))))throw Error('Question does not address the current Premium objection');
  }
 }
 if(action.tool==='review_images'&&!arr(d.unreviewed_image_ids).length)throw Error('No eligible pending visual review');
 if(action.tool==='review_original_passages'&&!arr(d.unused_original_ids).length)throw Error('No unused original passage inventory');
 if(['repair_editorial_copy','premium_audit'].includes(action.tool)&&(!d.machine_ready||!actions.includes('premium_copy_information_or_audit')))throw Error('No eligible independent quality work');
 return Object.freeze({schema:VERSION,candidate_ref:p.candidate_ref,input_fingerprint:built.dossier.planning_fingerprint,
  current_original_witnesses:records.map(x=>({source_url:x.source_url,page_sha256:x.page_sha256})),
  search_is_hypothesis_only:true,authorizes_execution:false,publication_allowed:false});
}
module.exports={VERSION,SUCCESS_BY_TOOL,unsafe,venueAnchor,refsFor,validate};

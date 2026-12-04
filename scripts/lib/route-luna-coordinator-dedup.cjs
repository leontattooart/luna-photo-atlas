'use strict';
// K7: deterministic, conservative semantic equivalence for known query
// forms, plus exact existing journal/firewall identity. Not a general
// language-understanding model. Never declares a lead true or a job done.
const crypto=require('node:crypto'),memory=require('./route-luna-place-search-memory.cjs');
const wall=require('./route-luna-web-search-firewall.cjs'),broad=require('./route-free-media-v3.cjs');
const VERSION='LUNA_COORDINATOR_DEDUP_V1';
const arr=x=>Array.isArray(x)?x:[];
const digest=x=>crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex');
const normal=x=>String(x||'').normalize('NFKC').toLowerCase().replace(/ß/gu,'ss').normalize('NFKD').replace(/(\p{Script=Latin})\p{M}+/gu,'$1').normalize('NFC').replace(/[^\p{L}\p{N}\p{M}]+/gu,' ').trim();
const segmenter=new Intl.Segmenter('und',{granularity:'word'});
const words=x=>[...segmenter.segment(normal(x))].filter(s=>s.isWordLike).map(s=>s.segment);
const MAP=new Map(Object.entries({
 fotos:'photo',foto:'photo',photos:'photo',photographs:'photo',photograph:'photo',bilder:'photo',bild:'photo',images:'photo',image:'photo',pictures:'photo',picture:'photo',
 anschrift:'address',adresse:'address',address:'address',postal:'postal',postanschrift:'address',standort:'location',located:'location',location:'location',lage:'location',befindet:'location',situated:'location',liegt:'location',
 ausstellung:'exhibition',ausstellungen:'exhibition',exhibitions:'exhibition',exhibit:'exhibit',exponate:'exhibit',exponat:'exhibit',exhibits:'exhibit',
 sammlung:'collection',sammlungen:'collection',collections:'collection',dauerausstellung:'permanent_exhibition',permanent:'permanent',
 geschichte:'history',historie:'history',history:'history',historical:'historical',historisch:'historical',
 schiff:'vessel',ship:'vessel',vessel:'vessel',boot:'boat',boote:'boat',boats:'boat',waterbus:'wasserbus',
 museum:'museum',museums:'museum',schloss:'castle',castle:'castle',innenhof:'courtyard',courtyard:'courtyard',
 offnungszeiten:'opening_hours',opening:'opening',hours:'hours',eintritt:'admission',admission:'admission',
 gemeinde:'municipality',municipality:'municipality',landkreis:'district',district:'district',region:'region',
 offiziell:'official',offizielle:'official',offiziellen:'official',official:'official',aktueller:'current',aktuelle:'current',aktuell:'current',current:'current',
 innen:'interior',innenansicht:'interior',interior:'interior',aussen:'exterior',aussenansicht:'exterior',exterior:'exterior',
}));
const FILL=new Set('a an the of at in on for from to and with by is are was were be been do does did can could would should what which where how please find search show provide identify determine tell me about actual exact named its it this der die das den dem des ein eine einer eines einem einer von vom im am zum zur zu und mit bei auf ist sind war waren wird werden sich bitte suche finde zeige nenne welche welcher welches was wo wie kann konnen man nach uber fuer fur'.split(' '));
const PHOTO_FILL=new Set(['photo','wikimedia','commons','openverse']);
function semanticTokens(value,{kind='query'}={}){
 let raw=words(value).map(x=>MAP.get(x)||x);
 // Keep negations, numbers, named terms and qualifiers. Only safe
 // equivalent phrase forms are folded. Different time/scope stays new.
 const joined=raw.join(' ').replace(/\bpermanent exhibition\b/gu,'permanent_exhibition')
  .replace(/\bopening hours\b/gu,'opening_hours').replace(/\bwater bus\b/gu,'wasserbus');
 const relational=new Set('before after from to between versus vs without nach vor zwischen seit bis von ohne gegen through entlang durch'.split(' '));
 const ordered=raw.some(x=>relational.has(x)&&!['to','from','von','nach'].includes(x))||
   (raw.includes('from')&&raw.includes('to'))||(raw.includes('von')&&raw.includes('nach'));
 raw=joined.split(' ').filter(x=>x&&(!FILL.has(x)||ordered&&relational.has(x))&&!(kind==='query'&&PHOTO_FILL.has(x)));
 // Do not collapse directional routes or relational clauses by sorting.
 return ordered?['@ordered',...raw]:[...new Set(raw)].sort();
}
function equivalent(a,b,{kind='query'}={}){
 const x=semanticTokens(a,{kind}),y=semanticTokens(b,{kind});
 return x.length>0&&x.length===y.length&&x.every((v,i)=>v===y[i]);
}
function provider(tool){return {search_commons:'commons',search_wikidata:'wikidata',search_openverse:'openverse'}[tool]||null;}
function journalKey(tool,query){
 if(tool==='search_commons')return memory.textKey(query);
 if(tool==='search_wikidata')return 'wikidata:coordinator:'+memory.textKey(query);
 if(tool==='search_openverse')return 'openverse:'+memory.normalizeUrl(broad.openverseUrl(query));
 return null;
}
function decodeKey(k){
 if(typeof k!=='string')return null;
 k=k.replace(/\|explicit_transient_retry_1$/u,'');
 if(k.startsWith('text:'))return {provider:'commons',query:k.slice(5)};
 if(k.startsWith('wikidata:coordinator:text:'))return {provider:'wikidata',query:k.slice('wikidata:coordinator:text:'.length)};
 if(k.startsWith('openverse:'))try{
  const u=new URL(k.slice(10));if(u.origin==='https://api.openverse.org'&&u.pathname==='/v1/images/'&&(!u.searchParams.get('page')||u.searchParams.get('page')==='1'))return {provider:'openverse',query:u.searchParams.get('q')};
 }catch{}
 return null;
}
function queryHistory(built){
 const out=[];
 for(const a of arr(built.inventory?.attempts)){
  const decoded=a.query_provider&&a.query_text?{provider:a.query_provider,query:a.query_text}:decodeKey(a.query_key||a.operation_key);
  if(decoded?.query&&['settled','failed','attempt_started','completed_free_metadata_work'].includes(a.status))
   out.push({...decoded,status:a.status,ref:a.ref,compacted:a.compacted===true});
 }
 return out;
}
function actionIdentity(action,built){
 const target=action.tool==='targeted_web_search'&&['premium_information','distinctive_place_context'].includes(action.target)?'distinctive_place_context':action.target;
 // Local/no-param workers operate on the whole candidate workspace.
 // Different labels, rationale, conditions or evidence order cannot
 // turn the same worker over the same material input into new work.
 const family=['repair_editorial_copy','premium_audit'].includes(action.tool)?'quality_worker':
   action.tool==='verify_geographic_identity'?'geographic_worker':action.tool;
 const intent=action.query?['query',provider(action.tool),semanticTokens(action.query)]:
   action.question?['question',target,semanticTokens(action.question,{kind:'question'})]:['workspace',family];
 return {family,intent_key:digest([VERSION,built.dossier.place.candidate_ref,intent]),
  action_key:digest([VERSION,built.dossier.place.candidate_ref,intent,built.dossier.planning_fingerprint]),
  material_fingerprint:built.dossier.planning_fingerprint};
}
function planningIdentity(built){
 const d=built.dossier;
 return {material_key:digest([d.schema,d.place.candidate_ref,d.planning_fingerprint]),
  window_key:digest([VERSION,d.schema,d.place.candidate_ref,d.planning_fingerprint,d.window])};
}
function comparePlan(actions,built){
 const seen=new Set(),duplicates=[];
 for(const [i,a] of actions.entries()){
  const id=actionIdentity(a,built);
  if(seen.has(id.intent_key))duplicates.push(i);
  seen.add(id.intent_key);
 }
 return duplicates;
}
function currentQueryHistory(root,p){
 const fs=require('node:fs'),path=require('node:path'),base=memory.venue(root,p);
 if(!base)return [];
 const dir=path.join(base,'image');if(!fs.existsSync(dir))return [];
 const out=[];
 for(const n of fs.readdirSync(dir).sort()){
  if(!/^[a-f0-9]{64}$/u.test(n))continue;
  const file=path.join(dir,n,'luna-search-operation.json');if(!fs.existsSync(file))continue;
  const j=JSON.parse(fs.readFileSync(file,'utf8')),decoded=decodeKey(j.operation_key);
  if(decoded?.query&&['settled','failed','attempt_started'].includes(j.status))out.push({...decoded,status:j.status,compacted:j.compacted===true});
 }
 return out;
}
function queryDecision(action,built,{root,p,now=Date.now()}){
 const key=journalKey(action.tool,action.query);
 if(!key)return null;
 const prior=memory.lookup(root,p,'image',key);
 // A saved response is usable work, not permission to issue a fresh
 // provider request. Preserve the existing single explicit free retry.
 if(prior){
  const work=memory.freeMetadataWork(root,p,key,{now});
  if(prior.status==='settled'&&!prior.compacted)return {status:'reuse_existing_result',journal_key:key};
  if(work==='deferred')return {status:'deferred_existing_provider_backoff',journal_key:key};
  if(prior.status==='failed'&&work==='open')return {status:'existing_retry_or_replay',journal_key:key};
  return {status:'duplicate_or_unresolved_exact_query',journal_key:key};
 }
 // Same provider and same distinctive meaning only. Cross-provider
 // alternatives are distinct; a new actual scene/date/qualifier is new.
 const matches=[...currentQueryHistory(root,p),...queryHistory(built)].filter(x=>x.provider===provider(action.tool)&&equivalent(x.query,action.query)).map(x=>({...x,key:journalKey(action.tool,x.query)}));
 if(matches.length){
  const read=x=>memory.lookup(root,p,'image',x.key);
  const reusable=matches.find(x=>read(x)?.status==='settled'&&!read(x).compacted);
  if(reusable)return {status:'reuse_equivalent_result',journal_key:reusable.key,canonical_query:reusable.query};
  const retry=matches.find(x=>read(x)?.status==='failed'&&memory.freeMetadataWork(root,p,x.key,{now})==='open');
  if(retry)return {status:'existing_retry_or_replay',journal_key:retry.key,canonical_query:retry.query};
  const deferred=matches.find(x=>read(x)?.status==='failed'&&memory.freeMetadataWork(root,p,x.key,{now})==='deferred');
  if(deferred)return {status:'deferred_existing_provider_backoff',journal_key:deferred.key};
  return {status:'duplicate_equivalent_query',journal_key:matches[0].key,prior_ref:matches[0].ref};
 }
 return {status:'distinct_query',journal_key:key};
}
function sourcePlan(action,built,{dir,question=action.question}){
 const need=[action.target==='venue_identity'?'venue_identity':'distinctive_place_context'];
 const state=wall.load(dir);
 // Keep D11 receipt replay separate from any new planning decision.
 if(wall.pendingSearch(dir))return {status:'existing_source_receipt_first',need,question,excluded_strategies:[]};
 const matching=state.searches.filter(x=>Array.isArray(x.targeted_fields)&&x.targeted_fields.includes(need[0])&&typeof x.question==='string'&&x.question&&equivalent(x.question,question,{kind:'question'}));
 // Reuse the actual first logical target, not a cosmetic rephrasing.
 // Across older equivalent targets, union used angles so a paraphrase
 // never reopens an already billed operator/municipal/etc. search.
 const canonical=matching[0]?.question||question;
 const used=[...new Set(matching.map(x=>x.strategy).filter(x=>wall.STRATEGIES.some(s=>s[0]===x)))].sort();
 const next=wall.nextStrategy(state,need,canonical,{excludedStrategies:used});
 if(!next)return {status:'no_distinct_paid_source_angle',need,question:canonical,excluded_strategies:used};
 const permitted=wall.permit(state,{need,strategyAware:true,strategy:next.id,targetKey:next.targetKey});
 return {status:permitted.allowed?'distinct_source_angle':'blocked_source_firewall',need,question:canonical,excluded_strategies:used,strategy:next.id,target_key:next.targetKey,reason:permitted.reason};
}
function historyDecision(action,built,history=[],{source=null}={}){
 const effective=source?{...action,tool:'targeted_web_search',target:source.need[0],query:'',question:source.question}:action;
 const id=actionIdentity(effective,built);
 // The same target can legitimately have another unused independent
 // source angle. Do not let a previous no-gain action ban that angle.
 if(source?.strategy){id.source_strategy=source.strategy;id.action_key=digest([id.action_key,source.strategy]);}
 // K9 supplies durable host-owned records. A receipt or interrupted
 // action is never treated as safely completed just because a plan exists.
 for(const h of history){
  if(h?.candidate_ref!==built.dossier.place.candidate_ref)throw Error('Foreign coordinator action history');
  if(typeof h.action_key!=='string'||!/^[a-f0-9]{64}$/u.test(h.action_key)||!['settled','no_gain','pending','unknown_charge','precharge_refused','deferred'].includes(h.status))throw Error('Invalid coordinator action history');
 }
 const same=history.filter(h=>h.action_key===id.action_key);
 if(history.some(h=>h.status==='unknown_charge'||h.status==='pending'))return {...id,status:'existing_action_reconciliation'};
 if(same.some(h=>h.status==='settled'||h.status==='no_gain'))return {...id,status:'unchanged_action_already_completed'};
 // A proven precharge refusal consumes no logical strategy. K8 checks
 // actual new affordability/time; do not make a speculative retry here.
 if(same.some(h=>h.status==='precharge_refused'||h.status==='deferred'))return {...id,status:'recheck_existing_deferred_action'};
 return {...id,status:'distinct_action'};
}
module.exports={VERSION,normal,words,semanticTokens,equivalent,provider,journalKey,decodeKey,queryHistory,currentQueryHistory,queryDecision,sourcePlan,actionIdentity,planningIdentity,comparePlan,historyDecision};

'use strict';
// K2: bounded, versioned, candidate-scoped read-only research inventory.
// All model-facing original text is untrusted data; references are leads,
// not approvals. The host retains the complete inventory and exact versions.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const ai=require('./route-area-ai.cjs'),commons=require('./route-commons-media.cjs');
const proof=require('./route-luna-evidence-proof.cjs'),memory=require('./route-luna-place-search-memory.cjs');
const cache=require('./route-luna-source-cache.cjs'),policy=require('./route-luna-site-policy.cjs'),wall=require('./route-luna-web-search-firewall.cjs');
const SCHEMA='LUNA_COORDINATOR_DOSSIER_V1';
const dedup=require('./route-luna-coordinator-dedup.cjs');
const digest=x=>crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex');
const bytes=x=>Buffer.byteLength(JSON.stringify(x),'utf8');
const arr=x=>Array.isArray(x)?x:[];
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const maybe=(file,alt)=>fs.existsSync(file)?read(file):alt;
const key=(type,x)=>type+'_'+digest(x);
function safeUrl(x){
 if(typeof x!=='string'||x.length>1800)return null;
 try{const u=new URL(x);if(u.protocol!=='https:'||u.username||u.password||u.search)return null;
  u.hash='';return u.toString();}catch{return null;}
}
// Defense in depth for obvious credentials, not a general PII detector.
// Never send arbitrary object fields, raw responses, headers, HTML or secrets.
const clip=(x,n=500)=>typeof x==='string'?x.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/gu,'')
 .replace(/\b(?:sk-[A-Za-z0-9_-]{12,}|Bearer\s+[A-Za-z0-9._~+\/=-]{8,}|(?:api[_ -]?key|access[_ -]?token|password|secret)\s*[:=]\s*["']?[^\s"';,]{5,})/giu,'[redacted]')
 .replace(/https?:\/\/[^\s<>"']+/giu,u=>safeUrl(u)||'[redacted-url]').trim().slice(0,n):'';
const strings=x=>[...new Set(arr(x).filter(y=>typeof y==='string').map(y=>clip(y,160)))].sort();
function order(items){return [...items].sort((a,b)=>a.ref.localeCompare(b.ref));}
function distinct(items){return [...new Map(items.map(x=>[x.ref,x])).values()];}
function number(x){return Number.isFinite(x)&&x>=0?x:0;}
function placeDir(root,p){
 const pool=maybe(path.join(root,'luna-ai-candidate-pool.json'),null);
 if(!pool)return null; // in-memory unit fixture, not a campaign
 const adaptive=require('./route-luna-coordinator-mode.cjs').replacementEnabled(pool)&&fs.existsSync(path.join(root,require('./route-luna-replacement-transaction.cjs').FILE));
 const candidates=arr(adaptive?require('./route-luna-adaptive-e1.cjs').cohort(root,{prepared:true}).pool.candidates:pool.candidates),matches=candidates.map((x,i)=>x.candidate_ref===p.candidate_ref?i:-1).filter(i=>i>=0);
 if(matches.length!==1)throw Error('Coordinator candidate not uniquely frozen');
 return path.join(root,'places',String(matches[0]+1).padStart(3,'0'));
}
function journals(root,p){
 const base=memory.venue(root,p),photos=[],originals=[],operations=[];
 if(!base)return {photos,originals,operations};
 for(const channel of ['image','information']){
  const dir=path.join(base,channel);
  if(!fs.existsSync(dir))continue;
  for(const n of fs.readdirSync(dir).sort()){
   if(!/^[a-f0-9]{64}$/u.test(n))continue;
   const file=path.join(dir,n,'luna-search-operation.json');if(!fs.existsSync(file))continue;
   const j=read(file);
   const q=dedup.decodeKey(j.operation_key);
   operations.push({ref:key('operation',[channel,n]),channel,kind:clip(j.kind,80),status:clip(j.status,80),error_class:clip(j.error_class,80),compacted:j.compacted===true,...(q?.query?{query_provider:q.provider,query_text:clip(q.query,160)}:{})});
   if(j.status!=='settled'||j.compacted)continue;
   if(channel==='image'){
    const candidates=Array.isArray(j.result)?j.result:commons.fromApi(j.result,p);
    for(const x of candidates||[])if(x?.id&&x.source_url)photos.push(x);
   }else{
    const original=memory.recordOf(j.result);
    if(cache.supportedRecord(original))originals.push(original);
   }
  }
 }
 return {photos,originals,operations};
}
function receiptInventory(dir){
 if(!dir)return [];
 const items=[];
 // Never serialize request bodies, response text or raw provider receipts.
 for(const n of fs.existsSync(dir)?fs.readdirSync(dir).sort():[]){
  if(n!=='paid-calls.json'&&!/^ai-ledger-.*\.json$/u.test(n))continue;
  const j=read(path.join(dir,n));
  if(j?.schema!==1||!j.entries||Array.isArray(j.entries)||typeof j.entries!=='object')throw Error('FINANCIAL_STATE_UNSAFE: invalid coordinator receipt inventory');
  for(const [id,e] of Object.entries(j.entries))items.push({ref:key('receipt',[n,id]),kind:clip(e?.kind,100),status:clip(e?.status,80),
   settled:['settled','settled_unusable'].includes(e?.status),cost_usd:number(e?.cost_usd),reserved_usd:number(e?.reserved_max_usd)});
 }
 return order(items);
}
// L20.2f: material evidence identity is independent of current offers,
// allowance, clock, ledger, technical backoff and failed strategy counts.
const MATERIAL_POLICY='LUNA_RESEARCH_MATERIAL_V1';
const volatile=new Set(['checked_at','last_checked_at','content_changed_at','generated_at','updated_at','created_at','fetched_at','reviewed_at','timestamp','elapsed_seconds','retry_after_at']);
function materialStable(x){
 if(Array.isArray(x))return x.map(materialStable);
 if(x&&typeof x==='object')return Object.fromEntries(Object.keys(x).sort().filter(k=>!volatile.has(k)).map(k=>[k,materialStable(x[k])]));
 return x;
}
function materialSet(xs){
 return [...new Map(arr(xs).map(materialStable).map(x=>[JSON.stringify(x),x])).entries()].sort(([a],[b])=>a.localeCompare(b)).map(([,x])=>x);
}
function researchMaterial(p,row,checked,inventory,gallery,diagnosis){
 const v=checked.visitor_information||{},q=row.quality_enrichment||{},a=row.ai_audit||{},pictures=checked.pictures||{};
 const imageMaterial=arr(inventory.images).map(({local_unusable,prior_visual_result,...x})=>({...x,prior_visual_result:prior_visual_result?{
   current_context:prior_visual_result.current_context,identity_likely:prior_visual_result.identity_likely,cover_suitable:prior_visual_result.cover_suitable,different_view:prior_visual_result.different_view}:null}));
 return digest(materialStable({policy:MATERIAL_POLICY,candidate:{ref:p.candidate_ref,name:p.name,original_name:p.original_name,aliases:materialSet(p.aliases),city:p.city,region:p.region,country:p.country_code,latitude:p.latitude,longitude:p.longitude,category:p.primary_category,experience:p.experience,scope:p.experience_scope},
   sources:materialSet(inventory.sources),evidence:materialSet(inventory.evidence),unconfirmed:materialSet(inventory.unconfirmed),images:materialSet(imageMaterial),
   accepted_facts:materialSet(v.accepted_fact_proofs),price_guidance:v.price_guidance,opening_hours_guidance:v.opening_hours_guidance,opening_hours_unresolved:v.opening_hours_unresolved,
   conflicts:checked.conflict_resolution,location:checked.location_assessment,copy:checked.visitor_safe_copy,
   machine_ready:checked.automatic_card_ready===true,tier:checked.card_tier,blockers:materialSet(diagnosis.blockers),
   editorial_approved:diagnosis.premium_approved===true,editorial_context_digest:checked.editorial_context_digest,
   accepted_images:materialSet(pictures.candidates_with_proof),cover:pictures.cover_photo,gallery_requirement:pictures.gallery_requirement||p.gallery_requirements,
   gallery_profile:gallery?{target_images:gallery.target_images,research_profile_revision:gallery.research_profile_revision,areas:materialSet(gallery.documented_visitor_areas),motifs:materialSet(gallery.motif_hypotheses)}:null,
   visitor_assessment:checked.visitor_field_assessment||null,
   fact_audit:{recommendation:a.recommendation,contradictions:materialSet(a.contradictions),rejected:materialSet(a.rejected_fact_ids),structured:materialSet(a.structured_conflicts)},
   image_led_audit:row.image_led_audit,image_led_copy_approved:row.image_led_copy_approved===true,
   editorial:{sections:q.sections,audit:q.audit,question:diagnosis.premium_question,missing_topics:materialSet(diagnosis.premium_missing_topics),conflict_repair:q.conflict_repair}}));
}
function build({root,p,row={},report,media={},state={},inspection={},remainingUsd=0,remainingMs=0,maxBytes=30000,window=0}){
 if(!p?.candidate_ref||report?.place_ref!==p.candidate_ref||row.place_ref&&row.place_ref!==p.candidate_ref||media.place_ref&&media.place_ref!==p.candidate_ref)throw Error('Coordinator dossier candidate mismatch');
 if(!Number.isSafeInteger(maxBytes)||maxBytes<12000||maxBytes>60000||!Number.isSafeInteger(window)||window<0)throw Error('Invalid coordinator context window');
 if(!Number.isFinite(remainingUsd)||remainingUsd<0||!Number.isFinite(remainingMs)||remainingMs<0)throw Error('Invalid coordinator resource snapshot');
 const dir=placeDir(root,p),extra=dir?maybe(path.join(dir,'luna-extra-sources.json'),{}):{},raw=journals(root,p);
 const sources=arr(report.sources).filter(r=>cache.supportedRecord(r)&&safeUrl(r.source_url));
 const current=new Set(sources.map(r=>JSON.stringify([r.source_url,r.page_sha256])));
 const evidence=distinct(ai.collectEvidence({place_ref:p.candidate_ref,sources,geographic_identity_evidence:arr(report.geographic_identity_evidence)},{all:true})
 .filter(e=>current.has(JSON.stringify([e.source_url,e.page_sha256]))&&e.context_region!=='ancillary_page_text'&&safeUrl(e.source_url))
 .map(e=>({ref:key('evidence',[e.evidence_id,e.source_url,e.page_sha256]),evidence_id:e.evidence_id,source_url:safeUrl(e.source_url),page_sha256:e.page_sha256,field:clip(e.field,80),excerpt:clip(e.snippet,800),historical:e.historical_event_reference===true})));
 const named=distinct(sources.map(r=>({ref:key('source',[r.source_url,r.page_sha256]),source_url:safeUrl(r.source_url),page_sha256:r.page_sha256,title:clip(r.title,200),venue_name_match:policy.titleRelevant(r,p)})));
 const unconfirmed=distinct([...raw.originals,...arr(report.unconfirmed_sources).filter(x=>x.place_ref===p.candidate_ref).map(x=>x.record),...arr(extra.unconfirmed_source_records).filter(x=>x.place_ref===p.candidate_ref).map(x=>x.record)]
 .filter(r=>cache.supportedRecord(r)&&safeUrl(r.source_url)&&!current.has(JSON.stringify([r.source_url,r.page_sha256])))
 .map(r=>({ref:key('unconfirmed',[r.source_url,r.page_sha256]),source_url:safeUrl(r.source_url),page_sha256:r.page_sha256,title:clip(r.title,200),identity_hint:clip(r.identity_excerpt,500),status:'not_current_verified_original',may_be_used_as_fact:false})));
 const reviews=new Map(arr(row.visual_recommendations).map(x=>[x.id,x]));
 const photos=distinct([...raw.photos,...arr(media.alternatives),...arr(media.photo_candidates)].filter(x=>x?.id&&safeUrl(x.source_url))
 .map(x=>{
  const v=reviews.get(x.id),licensed=proof.licenseClaim(x);
  const reviewMatches=!x.context_review_key||x.context_review_key===v?.context_review_key;
  return {ref:key('image',[x.id,x.source_url,x.file_sha1||null]),image_id:x.id,source_url:safeUrl(x.source_url),file_sha1:clip(x.file_sha1,80),title:clip(x.file_title,240),description:clip(x.description_hint,400),
   metadata_identity:clip(x.identity_status,100),license:clip(x.license,80),license_record_plausible:licensed,rights_warning:!!x.has_rights_warning,rights_human_cleared:false,
   rejection_flags:strings(x.identity_risk_flags).slice(0,12),local_unusable:arr(row.local_visual_unusable_ids).includes(x.id),
   context_review_key:clip(x.context_review_key,64),prior_visual_result:v?{current_context:reviewMatches,identity_likely:v.identity_likely===true,cover_suitable:v.cover_suitable===true,different_view:v.different_view===true,reason:clip(v.explanation,220)}:null};
 }));
 const history=arr(row.photo_search_history).map(x=>({ref:key('photo_attempt',[x.strategy_id,x.input_key,x.round]),channel:'image',strategy:clip(x.strategy_id,100),status:clip(x.status,80),new_candidates:number(x.new_candidates),
  attempted_files:arr(x.attempted_file_pages).map(safeUrl).filter(Boolean).sort().slice(0,12),cited_count:arr(x.cited_file_pages).length,
  ...(p.gallery_requirements&&x.search_steering?{search_angle:{family:clip(x.search_steering.family,80),subject:clip(x.search_steering.subject,145),original_source:safeUrl(x.search_steering.evidence_url),outcome:clip(x.search_steering.outcome,100),new_original_file_leads:number(x.search_steering.new_original_file_leads)}}:{})}));
 const q=row.quality_enrichment||{},follow=q.information_followup_state||{};
 const info=arr(follow.source_search_history).map((x,i)=>({ref:key('info_attempt',[i,x.next_strategy,x.result]),channel:'information',strategy:clip(x.next_strategy,100),status:clip(x.result,80),new_evidence:number(x.new_evidence)}));
 const sourceHistory=dir?wall.load(dir):{searches:[],nonbillable_refusals:[]};
 const sourceAttempts=arr(sourceHistory.searches).map(x=>({ref:key('source_attempt',[x.request_signature,x.target_key,x.strategy]),channel:'information',strategy:clip(x.strategy,100),targeted_fields:strings(x.targeted_fields),question:clip(x.question,500),status:clip(x.status,80),new_evidence:number(x.new_meaningful_fields),found_fields:strings(x.found_fields),cited_originals:arr(x.cited_original_urls).map(safeUrl).filter(Boolean).sort()}));
 const refusals=arr(sourceHistory.nonbillable_refusals).map(x=>({ref:key('source_refusal',[x.request_signature,x.status]),channel:'information',strategy:clip(x.strategy,100),status:clip(x.status,80),nonbillable:true}));
 const urls=arr(extra.attempted_urls).map(safeUrl).filter(Boolean).map(url=>({ref:key('attempted_url',url),channel:'information',source_url:url,status:'attempted_original'}));
 const preflight=maybe(path.join(root,'luna-free-image-screen.json'),{}).entries?.[p.candidate_ref];
 const scoped=preflight?.candidate_ref===p.candidate_ref&&preflight.source_url===p.source_url?preflight:{};
 const freeQueries=[...new Set([...arr(media.completed_free_photo_queries),...arr(media.context_free_queries_completed),...arr(scoped.completed_query_keys)])].filter(x=>typeof x==='string').map(x=>{
  const q=dedup.decodeKey(x);
  return {ref:key('free_query',x),channel:'image',kind:'completed_free_query_key',query_key:clip(x,200),status:'completed_free_metadata_work',...(q?.query?{query_provider:q.provider,query_text:clip(q.query,160)}:{})};
 });
 // Historical journals may only have a hash. Recover text from actual
 // known preflight terms if and only if the corresponding exact intent
 // exists; do not treat a merely proposed search as already attempted.
 for(const query of [...arr(scoped.queries),...arr(p.photo_search_terms),...require('./route-luna-image-recovery.cjs').freeQueries(p,sources).map(x=>x.query),...require('./route-free-media-v3.cjs').sourceAliasVariants(p)]){
  if(typeof query!=='string'||query.length>200)continue;
  for(const tool of ['search_commons','search_openverse']){
   const k=dedup.journalKey(tool,query),j=memory.lookup(root,p,'image',k);
   if(j)freeQueries.push({ref:key('free_query',k),channel:'image',kind:'original_query_intent',query_provider:dedup.provider(tool),query_text:clip(query,160),status:clip(j.status,80),compacted:j.compacted===true});
  }
 }
 const originalOutcomes=arr(extra.rounds).filter(x=>x?.url&&safeUrl(x.url)).map(x=>({ref:key('original_outcome',[x.url,x.status,x.round]),channel:'information',source_url:safeUrl(x.url),status:clip(x.status,100),found_fields:strings(x.new_field_types)}));
 const allHistory=distinct([...history,...info,...sourceAttempts,...refusals,...urls,...freeQueries,...originalOutcomes,...raw.operations]);
 const receipts=receiptInventory(dir);
 const inventory={sources:order(named),evidence:order(evidence),unconfirmed:order(unconfirmed),images:order(photos),attempts:order(allHistory),receipts};
 const checked=row.auto_release_gate||{};
 // A gallery profile is a bounded search hypothesis; never present it as
 // independently verified location, asset rights, or a required motif.
 const adaptive=require('./route-luna-adaptive-images.cjs');
 const requirement=p.gallery_requirements?adaptive.checkedRequirements(p):null;
 const galleryProgress=requirement?adaptive.galleryProgress(p,checked.pictures,sources):null;
 const researchProfile=requirement?adaptive.researchProfile(p,sources):null;
 const angle=inspection.distinct_image_angle;
 const gallery=galleryProgress?{policy:requirement.policy,extent:clip(p.gallery_profile.extent,50),confidence:clip(p.gallery_profile.confidence,50),
  ...galleryProgress,documented_visitor_areas:arr(researchProfile.documented_areas).map(x=>({name:clip(x.name,90),source:safeUrl(x.source_url),search_hint:clip(x.query,140)})),motif_groups:strings(p.gallery_profile.motif_groups).slice(0,3),
  motif_hypotheses:arr(p.gallery_profile.motifs).filter(m=>!m.context_only&&['direct_venue','documented_component'].includes(m.relation)).slice(0,3).map(m=>({subject:clip(m.subject_de,90),query:clip(m.search_term,120),relation:clip(m.relation,50),source_hint:safeUrl(m.evidence_url),source_current:sources.some(r=>r.source_url===m.evidence_url&&policy.titleRelevant(r,p)),unverified_search_hint:true})),
  search_decision:clip(inspection.image_search_decision,100),
  distinct_ordinary_angle:angle&&inspection.actions?.some(x=>['existing_completion_strategy','optional_gallery_research'].includes(x))?{family:clip(angle.family,80),subject:clip(angle.subject,145),source_hint:safeUrl(angle.evidence_url),semantic_key:clip(angle.semantic_key,64)}:null,
  goal_is_not_release_gate:true,publication_allowed:false}:null;
 const diagnosis={
  blockers:strings(checked.blockers||row.quality_blockers),
  machine_ready:checked.automatic_card_ready===true,premium_approved:inspection.approved===true||Boolean(gallery&&inspection.editorial_approved===true),
  completion_status:clip(state.status,100),audit_objections:arr(row.ai_audit?.structured_conflicts).slice(0,24).map(x=>({topic:clip(x.topic,80),geographic:x.geographic===true,description:clip(x.description,500)})),
  premium_question:clip(q.research_feedback?.question||follow.question,500),premium_phase:clip(follow.phase,100),
  premium_missing_topics:arr(q.audit?.missing_topics).slice(0,12).map(x=>({topic:clip(x.topic,80),question:clip(x.question,400),purpose:clip(x.purpose,80)})),
  source_strategy:clip(inspection.source_strategy,100),open_actions:strings(inspection.actions),free_work:strings(inspection.free_work),receipt_work:strings(inspection.receipt_work),
  unused_original_ids:arr(inspection.unused_originals).filter(x=>Array.isArray(x)&&x.length===2).map(x=>key('evidence_version',x)).sort(),
  unreviewed_image_ids:strings(inspection.unreviewed_images),billing_blocked:inspection.billing_blocked===true||receipts.some(x=>!x.settled),
  technical_image_blocker:inspection.technical_image_blocker?true:false,
  technical_source_blocker:inspection.technical_source_blocker?true:false,
  ...(gallery?{gallery,preferred_channel:clip(inspection.preferred_channel,50)}:{}),
  ...(policy.visitorProfileEnabled(row)?{host_research_potential:{execution_state:inspection.research_potential?.execution_state||'specific_unresolved_gap',
   actions:arr(inspection.research_potential?.actions).slice(0,32).map(a=>({kind:clip(a.kind,100),channel:clip(a.channel,30),mode:clip(a.mode,30),availability:clip(a.availability,40),action_key:require('./route-luna-continuation-plan.cjs').ordinaryActionKey(p.candidate_ref,a)})),
   candidate_ref:p.candidate_ref,selected:inspection.next_research_action?{kind:clip(inspection.next_research_action.kind,100),channel:clip(inspection.next_research_action.channel,30),mode:clip(inspection.next_research_action.mode,30),availability:clip(inspection.next_research_action.availability,40)}:null,diagnosis_only:true},
   visitor_fields:policy.visitorFieldSummary(checked),technical_source_blocker:inspection.research_potential?.channels?.information?.technical_pause===true}:{}),
  ...(row.coordinator_execution_policy==='INTERLEAVED_RESEARCH_V1'?{early_image_stalled:inspection.early_image_stalled===true,early_source_stalled:inspection.early_source_stalled===true,early_image_provider_unavailable:inspection.early_image_provider_unavailable===true}:{})
 };
 const place={candidate_ref:p.candidate_ref,name:clip(p.name,200),original_name:clip(p.original_name,200),city:clip(p.city,160),region:clip(p.region,160),country_code:clip(p.country_code,4),category:clip(p.primary_category,100)};
 // Full inventory identity vs substantive planning identity: spending,
 // time, failed-attempt counters, refreshed diagnostics or round labels
 // alone cannot justify paying again. Exact source versions are retained.
 const material={blockers:diagnosis.blockers,machine_ready:diagnosis.machine_ready,premium_approved:diagnosis.premium_approved,audit_objections:diagnosis.audit_objections,premium_question:diagnosis.premium_question,premium_missing_topics:diagnosis.premium_missing_topics,open_actions:diagnosis.open_actions,free_work:diagnosis.free_work,receipt_work:diagnosis.receipt_work,unused_original_ids:diagnosis.unused_original_ids,unreviewed_image_ids:diagnosis.unreviewed_image_ids,source_strategy:diagnosis.source_strategy,...(gallery?{gallery,preferred_channel:policy.visitorProfileEnabled(row)?clip(inspection.ordinary_preferred_channel,50):diagnosis.preferred_channel}:{}),...(row.coordinator_execution_policy==='INTERLEAVED_RESEARCH_V1'?{early_image_stalled:diagnosis.early_image_stalled,early_source_stalled:diagnosis.early_source_stalled,early_image_provider_unavailable:diagnosis.early_image_provider_unavailable}:{})};
 const materialImages=inventory.images.map(({prior_visual_result,...x})=>({...x,prior_visual_result:prior_visual_result?{current_context:prior_visual_result.current_context,identity_likely:prior_visual_result.identity_likely,cover_suitable:prior_visual_result.cover_suitable,different_view:prior_visual_result.different_view}:null}));
 const profiled=policy.visitorProfileEnabled(row);
 const planningFingerprint=profiled?researchMaterial(p,row,checked,inventory,gallery,diagnosis):digest([place,inventory.sources,inventory.evidence,inventory.unconfirmed,materialImages,material]);
 const fingerprint=digest([planningFingerprint,inventory.attempts,inventory.receipts.map(x=>[x.ref,x.kind,x.status]),diagnosis]);
 const counts=Object.fromEntries(Object.entries(inventory).map(([k,v])=>[k,v.length]));
 const base={schema:SCHEMA,...(profiled?{material_policy:MATERIAL_POLICY}:{}),place,diagnosis:{...diagnosis,unused_original_ids:diagnosis.unused_original_ids.slice(0,24),unreviewed_image_ids:diagnosis.unreviewed_image_ids.slice(0,24),audit_objections:diagnosis.audit_objections.slice(0,8),premium_missing_topics:diagnosis.premium_missing_topics.slice(0,6)},resources:{remaining_usd:remainingUsd,remaining_ms:Math.floor(remainingMs)},fingerprint,planning_fingerprint:planningFingerprint,inventory_counts:counts,window:0,next_window:null,sources:[],evidence:[],unconfirmed:[],images:[],attempts:[],receipts:[],publication_allowed:false};
 const priority={sources:named,evidence:evidence,unconfirmed,images:[...photos].sort((a,b)=>Number(b.license_record_plausible)-Number(a.license_record_plausible)||Number(!!a.prior_visual_result)-Number(!!b.prior_visual_result)||a.ref.localeCompare(b.ref)),attempts:allHistory,receipts};
 const keys=Object.keys(priority),cursor=Object.fromEntries(keys.map(k=>[k,0]));
 // Fair interleaving and deterministic pagination. Skipped oversized items
 // are never silently lost; throw if an individual bounded item cannot fit.
 let dossier,index=0;
 for(;;){
  dossier={...base,window:index,next_window:index+1,...Object.fromEntries(keys.map(k=>[k,[]]))};
  if(bytes(dossier)>maxBytes)throw Error('Mandatory coordinator context exceeds window');
  let progress=true;
  while(progress){
   progress=false;
   for(const k of keys){
    const next=priority[k][cursor[k]];
    if(!next)continue;
    dossier[k].push(next);
    if(bytes(dossier)>maxBytes){dossier[k].pop();continue;}
    cursor[k]++;progress=true;
   }
  }
  const more=keys.some(k=>cursor[k]<priority[k].length);
  if(more&&!keys.some(k=>dossier[k].length))throw Error('Coordinator inventory item exceeds context window');
  if(!more)dossier.next_window=null;
  if(index===window)break;
  if(!more)throw Error('Coordinator context window no longer exists');
  index++;
 }
 const references=new Map(keys.flatMap(k=>dossier[k].map(x=>[x.ref,{type:k,...x}])));
 return {dossier,references,inventory,diagnosis};
}
module.exports={SCHEMA,build,safeUrl,researchMaterial,MATERIAL_POLICY};

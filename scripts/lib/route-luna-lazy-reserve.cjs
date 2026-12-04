'use strict';
// L20.10c: bounded lazy reserve, based solely on existing settled Discovery
// and already stored free scout records. No model, network, admission or spend.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{isDeepStrictEqual:eq}=require('node:util');
const {read,atomic}=require('../route-area-review.cjs'),registry=require('./route-luna-admitted-candidates.cjs'),finance=require('./route-luna-coordinator-finance.cjs'),budget=require('./route-luna-budget-policy.cjs'),clock=require('./route-luna-time-budget.cjs'),safe=require('./route-luna-safe-continuation.cjs'),curator=require('./route-luna-curation-plan.cjs'),historyDb=require('./route-luna-research-history.cjs'),regional=require('./route-luna-bodensee-regional.cjs'),gallery=require('./route-luna-gallery-profile.cjs'),requirements=require('./route-luna-adaptive-images.cjs'),image=require('./route-luna-free-image-screen.cjs'),source=require('./route-luna-free-original-source-screen.cjs'),early=require('./route-luna-r7-improvements.cjs'),discovery=require('./route-luna-led-discovery.cjs');
const FILE='luna-lazy-reserve.json',VERSION='LUNA_LAZY_RESERVE_V1',CHECKPOINT='luna-ai-discovery-checkpoint.json';
const sha=x=>crypto.createHash('sha256').update(x).digest('hex'),hash=x=>sha(JSON.stringify(x));
function fail(s){throw Error('FINANCIAL_STATE_UNSAFE: lazy reserve '+s);}
function file(root,n){
 const f=path.join(root,n);
 if(!fs.existsSync(f)||!fs.lstatSync(f).isFile())fail('missing/nonregular '+n);
 const bytes=fs.readFileSync(f);return {data:read(f),digest:sha(bytes)};
}
function inArea(p,area){
 return [...(area.boxes||[]),...(area.expansion_boxes||[])].some(b=>Array.isArray(b)&&b.length===4&&b.every(Number.isFinite)&&p.latitude>=b[0]&&p.latitude<=b[2]&&p.longitude>=b[1]&&p.longitude<=b[3]);
}
function bound(root){
 root=path.resolve(root);
 const token=finance.owner(root),view=registry.load(root),manifest=budget.readCampaignBudget(root);
 const seed=file(root,'luna-ai-candidate-pool.json').data,identity=file(root,'luna-ai-campaign-identity.json').data;
 const {area,plan,inventory,history,fixedFive}=JSON.parse(identity.signature);
 if(!fixedFive||area.country_code!==manifest.country_code||plan?.country_code!==area.country_code||history?.country_code!==area.country_code||plan?.campaign?.target_unique!==manifest.goal)fail('foreign identity or plan');
 curator.verifyPlan(plan);curator.verifyInventory(inventory,plan);historyDb.verify(history);
 const mixed=regional.assertSeed(seed);
 if(mixed&&(!regional.assertEnvelope(plan)||!regional.assertEnvelope(inventory)||!regional.assertEnvelope(history)))fail('foreign regional history');
 const checkpoint=file(root,CHECKPOINT),cp=checkpoint.data;
 const signature=hash({version:discovery.VERSION,area,plan,inventory,history,fixedFive,gallery_profile_policy:manifest.gallery_profile_policy,gallery_requirements_policy:manifest.gallery_requirements_policy});
 if(cp.schema!==1||cp.publication_allowed!==false||cp.signature!==signature||!Array.isArray(cp.found)||cp.found.length>10||
    new Set(cp.found.map(p=>p.candidate_ref)).size!==cp.found.length||!Array.isArray(cp.attempts)||!cp.attempts.length)fail('invalid or foreign discovery checkpoint');
 const summary=file(root,'luna-ai-discovery-summary.json').data;
 if(summary.publication_allowed!==false||summary.engine!==discovery.VERSION||summary.fixed_five_deep_research!==true||summary.replacement_discovery_allowed!==false||
    summary.financial_reconciliation_required===true||summary.accepted_prospects!==cp.found.length||summary.discovery_calls!==cp.attempts.length||
    !eq(summary.selection?.map(p=>[p.ref,p.name,p.source_url]),seed.candidates.map(p=>[p.candidate_ref,p.name,p.source_url])))fail('original discovery selection mismatch');
 for(const p of seed.candidates)if(!cp.found.some(q=>eq(p,q)))fail('original candidate not exactly in discovery');
 clock.verifyFrozenDebit(root,clock.readFixedClock(root));
 safe.ensureFinanciallySettled(root);
 const ledger=finance.ledger(path.join(root,'places','_discovery')),witnesses=new Map(),seen=new Set();
 const resilient=require('./route-luna-coordinator-mode.cjs').scaleResilience(manifest);
 const refill=resilient?require('./route-luna-candidate-refill.cjs'):null;
 const follow=refill?.progress(root);
 const modeLib=require('./route-luna-coordinator-mode.cjs'),openSources=manifest.open_policy!==undefined&&modeLib.focusedDiscovery(manifest)&&modeLib.openEvidence(manifest);
 if(follow&&(follow.signature!==cp.signature||new Set([...cp.found,...follow.found].map(p=>p.candidate_ref)).size!==cp.found.length+follow.found.length))fail('foreign refill discovery checkpoint');
 // A candidate must reproduce from a real settled response in the frozen
 // ledger, not simply from a caller's proposed object or fake checkpoint.
 const attempts=[...cp.attempts,...(follow?.attempts||[])];
 for(let i=0;i<attempts.length;i++){
  const attempt=attempts[i],key=attempt.request_sha256,e=ledger.entries[key],extra=i>=cp.attempts.length;
  if(attempt.round!==i+1||typeof key!=='string'||!/^[a-f0-9]{64}$/u.test(key)||seen.has(key)||
     !e||e.kind!==(extra?refill.kindFor(i+1):'luna_led_discovery_'+(i+1))||!safe.discoveryAttemptSettled(root,attempt)||
     e.status!==(attempt.status==='settled'?'settled':'settled_unusable'))fail('unmatched original discovery receipt');
  seen.add(key);
  const reply=e.response,receipt=e.provider_receipt;
  if(e.status==='settled'&&(!reply||reply.cost_usd!==e.cost_usd||attempt.provider_response_id!==(reply.response_id||null)))fail('settled discovery response mismatch');
  const rescue=resilient&&e.status==='settled_unusable'&&attempt.output_truncated===true&&receipt?.status==='incomplete';
  const places=e.status==='settled'?reply.output?.places:rescue?discovery.completePlaces(receipt.partial_output_text):null;
  const citations=e.status==='settled'?reply.sources||[]:receipt?.all_web_source_urls||receipt?.verified_web_citation_urls||[];
  if(!Array.isArray(places))continue;
  const candidates=extra?follow.found:cp.found;
  for(const original of places.slice(0,12)){
   const fix=resilient&&(attempt.coordinate_repairs||[]).find(x=>x.outcome==='admitted_after_independent_recheck'&&
    x.name===String(original.name||'').slice(0,80)&&eq(x.from,[original.latitude,original.longitude])&&Array.isArray(x.to)&&x.to.length===2);
   const raw=fix?{...original,latitude:fix.to[0],longitude:fix.to[1]}:original;
   // L30.2: reproduce exactly as the discovery admitted it (open discovery
   // marks listing sources); historical campaigns unchanged.
   const v=curator.normalize(raw,{area,plan,inventory,history,citations,...(openSources?{openSources:true}:{})});
   if(!v.candidate||raw.experience_scope!=='fixed_venue')continue;
   const candidate=requirements.bindRequirements(gallery.attach(raw.gallery_profile,{...v.candidate,experience_scope:raw.experience_scope},manifest.gallery_profile_policy));
   if(early.special(candidate))continue;
   const found=candidates.find(p=>p.candidate_ref===candidate.candidate_ref);
   if(!found)continue;
   const {regional_country_witness,...rest}=found;
   if(!eq(candidate,mixed?rest:found)||mixed&&!regional.verified(found))continue;
   if(!witnesses.has(found.candidate_ref))witnesses.set(found.candidate_ref,{candidate:found,receipt_sha256:key,discovery_round:i+1,candidate_sha256:hash(found),...(extra?{refill_policy:refill.VERSION}:{})});
  }
 }
 if(Object.entries(ledger.entries).some(([k,e])=>e.kind.startsWith('luna_led_discovery_')&&!seen.has(k)))fail('unaccounted discovery receipt');
 if(refill&&Object.entries(ledger.entries).some(([k,e])=>refill.isRefillKind(e.kind)&&!seen.has(k)&&
   (k!==follow?.pending?.call?.request_sha256||e.kind!==refill.kindFor(follow.pending.round))))fail('unaccounted refill discovery receipt');
 if([...cp.found,...(follow?.found||[])].some(p=>!witnesses.has(p.candidate_ref)))fail('candidate lacks matching original settled discovery response');
 if(finance.owner(root)!==token)fail('owner changed');
 return {root,token,view,manifest,seed,area,plan,inventory,history,mixed,checkpoint,witnesses};
}
function duplicate(b,p,others){
 return others.some(q=>curator.looksDuplicate(p,q))||(b.mixed&&regional.duplicate(p,others));
}
function entries(b){
 const prior=[...b.seed.candidates,...b.inventory.places,...b.history.history];
 const pending=[...b.witnesses.values()].filter(x=>{
  const p=x.candidate;
  return !x.refill_policy&&p.publication_allowed===false&&p.experience_scope==='fixed_venue'&&p.free_recheck_of_history!==true&&
   !early.special(p)&&(b.mixed?regional.verified(p):p.country_code===b.seed.country_code&&inArea(p,b.area))&&
   !duplicate(b,p,prior);
 });
 const chosen=[],categories=new Map();
 for(const p of b.seed.candidates)categories.set(p.primary_category,(categories.get(p.primary_category)||0)+1);
 // No image-count or fixed category quota. Prefer existing appeal first,
 // then diversity for equally appealing leads; no invented completion odds.
 while(pending.length&&chosen.length<registry.maxReserve(b.manifest.goal)){
  pending.sort((a,c)=>c.candidate.appeal_score-a.candidate.appeal_score||
   (categories.get(a.candidate.primary_category)||0)-(categories.get(c.candidate.primary_category)||0)||
   a.candidate.candidate_ref.localeCompare(c.candidate.candidate_ref));
  const next=pending.shift(),p=next.candidate;
  if(duplicate(b,p,chosen.map(x=>x.candidate)))continue;
  chosen.push(next);categories.set(p.primary_category,(categories.get(p.primary_category)||0)+1);
 }
 return chosen;
}
function expected(b){
 const body={schema:1,policy:VERSION,registry_binding:b.view.binding,discovery_checkpoint_sha256:b.checkpoint.digest,
   limit:registry.maxReserve(b.manifest.goal),entries:entries(b),publication_allowed:false};
 return {...body,inventory_sha256:hash(body)};
}
function scout(root,name,engine){
 const p=path.join(root,name);
 if(!fs.existsSync(p))return {};
 const d=file(root,name).data;
 if(d.schema!==1||d.engine!==engine||d.publication_allowed!==false||!d.entries||typeof d.entries!=='object'||Array.isArray(d.entries))fail('invalid free scout '+name);
 return d.entries;
}
function matched(p,e){
 return e?.schema===1&&e.candidate_ref===p.candidate_ref&&e.source_url===p.source_url&&e.publication_allowed===false&&e.paid_eur===0;
}
function observe(p,images,sources,open=false){
 const i=images[p.candidate_ref],s=sources[p.candidate_ref],im=matched(p,i),sm=matched(p,s);
 const closed=sm&&(s.explicit_temporary_public_closure===true||s.status==='named_original_temporarily_closed');
 const technical=im&&i.status==='temporarily_unavailable_or_incomplete'||sm&&['temporary_source_provider_failure','unresolved_source_access_or_identity'].includes(s.status);
 const checked=im&&sm&&['sufficient_unverified_commons_metadata','insufficient_commons_metadata'].includes(i.status)&&
   ['named_original_source','named_independent_nature_geodata','no_named_readable_original_source'].includes(s.status);
 return {status:closed?'closed_hold':technical?'technical_hold':!checked?'free_preflight_needed':'candidate_bound_preflight_available',
   image_status:im?i.status:'missing_or_stale',source_status:sm?s.status:'missing_or_stale',
   promising_image_metadata:im&&image.good(i),named_original_or_nature_geodata:sm&&source.verified(s),
   // L30.1 (open-evidence campaigns): licensed photos that only carry an
   // identity anchor (camera geotag near the place, partial name, Openverse
   // query) are a real image prospect for the visual review, exactly as for
   // current places since L26 – not only file-name matches.
   ...(open?{image_anchor_metadata:Boolean(im&&image.anchorProspect(i))}:{}),
   preflight_sha256:hash([im?i:null,sm?s:null]),preflight_is_not_premium:true};
}
function view(b,inventory){
 const images=scout(b.root,'luna-free-image-screen.json',image.VERSION),sources=scout(b.root,'luna-free-original-sources.json',source.VERSION);
 const rows=inventory.entries.map(x=>{
  const p=x.candidate,used=b.view.entries.find(e=>e.candidate.candidate_ref===p.candidate_ref);
  if(used&&!eq(used.candidate,p))fail('admitted candidate differs from frozen reserve lead');
  const current=observe(p,images,sources,require('./route-luna-coordinator-mode.cjs').openEvidence(b.manifest));
  const conflict=!used&&duplicate(b,p,b.view.entries.map(e=>e.candidate));
  return {...x,...current,status:used?'already_admitted':conflict?'duplicate_hold':current.status};
 });
 for(const admitted of b.view.entries.filter(e=>e.origin==='reserve'))if(!inventory.entries.some(x=>eq(x.candidate,admitted.candidate)))fail('admitted candidate lacks frozen reserve provenance');
 const available=rows.filter(x=>x.status==='candidate_bound_preflight_available').sort((a,c)=>c.candidate.appeal_score-a.candidate.appeal_score||
  Number(c.named_original_or_nature_geodata)-Number(a.named_original_or_nature_geodata)||Number(c.promising_image_metadata)-Number(a.promising_image_metadata)||
  inventory.entries.findIndex(x=>x.candidate.candidate_ref===a.candidate.candidate_ref)-inventory.entries.findIndex(x=>x.candidate.candidate_ref===c.candidate.candidate_ref));
 if(finance.owner(b.root)!==b.token)fail('owner changed');
 return {inventory,rows,available,inventory_sha256:inventory.inventory_sha256,registry_head_sha256:b.view.head_sha256,
  paid_discovery_allowed:false,authorizes_replacement:false,authorizes_paid_request:false,publication_allowed:false};
}
function load(root){
 const b=bound(root),actual=file(b.root,FILE).data;
 if(!eq(actual,expected(b)))fail('reserve inventory differs from original discovery');
 const refills=[...b.witnesses.values()].filter(x=>x.refill_policy);
 if(!refills.length)return view(b,actual);
 const {inventory_sha256,...body}=actual;
 const combined={...body,entries:[...body.entries,...refills],original_inventory_sha256:inventory_sha256};
 return view(b,{...combined,inventory_sha256:hash(combined)});
}
function initialize(root){
 const b=bound(root),p=path.join(b.root,FILE);
 if(fs.existsSync(p))return load(root);
 if(b.view.admissions!==0)fail('missing reserve after admission');
 const inventory=expected(b),result=view(b,inventory);
 if(finance.owner(b.root)!==b.token)fail('owner changed');
 atomic(p,inventory);return result;
}
// L20.3 (2.1): the most attractive CHECKED lead whose free preflight already
// shows the known short completion path (promising licensed image metadata AND
// a named original source or nature geodata). An earlier checked lead with
// poor evidence no longer hides a feasible one behind it. Order unchanged:
// appeal first, then evidence, then frozen inventory order. Never a verdict
// about place quality; unchecked leads stay unchecked (lazy free scout).
function selectLead(inventory){
 const rows=inventory?.available||[];
 return rows.find(x=>x.promising_image_metadata===true&&x.named_original_or_nature_geodata===true)||
  // L30.1: open-evidence campaigns also take a lead whose photos are anchored
  // candidates (identity still decided by the visual review); the named
  // original source / nature geodata requirement stays.
  rows.find(x=>x.image_anchor_metadata===true&&x.named_original_or_nature_geodata===true)||null;
}
module.exports={selectLead,FILE,VERSION,initialize,load};

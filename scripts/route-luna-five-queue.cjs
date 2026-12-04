#!/usr/bin/env node
'use strict';
// ROUTE: dynamically replenish the candidate queue; process one place at a
// time, images first, Luna only. Never interpret a draft as publication.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {atomic,read,lock}=require('./route-area-review.cjs');
const core=require('./route-luna-five-sequential.cjs');
const proof=require('./lib/route-luna-evidence-proof.cjs');
const adaptiveImages=require('./lib/route-luna-adaptive-images.cjs');
const completion=require('./lib/route-luna-complete-place.cjs');
const sourceAi=require('./lib/route-area-ai.cjs');
const exporter=require('./lib/route-luna-ready-export.cjs');
const priority=require('./lib/route-luna-outcome-priority.cjs');
const efficiency=require('./lib/route-luna-efficiency-optimizer.cjs');
const continuity=require('./lib/route-luna-safe-continuation.cjs');
const paidPreflight=require('./lib/route-luna-paid-preflight-gate.cjs');
const budgetPolicy=require('./lib/route-luna-budget-policy.cjs');
const sourceCache=require('./lib/route-luna-source-cache.cjs');
const searchFirewall=require('./lib/route-luna-web-search-firewall.cjs');
const completionBudget=require('./lib/route-luna-completion-budget.cjs');
const timeBudget=require('./lib/route-luna-time-budget.cjs');
const nextSafeAction=require('./lib/route-luna-next-safe-action.cjs');
const wikiThrottle=require('./lib/route-luna-wikimedia-throttle.cjs');
const unique=require('./lib/route-luna-unique-ready.cjs');
const qualityPass=require('./lib/route-luna-quality-pass.cjs');
const cohortOutcome=require('./lib/route-luna-cohort-outcome.cjs');
const MODEL='gpt-6-luna',GOAL=5,MIN_IMAGES=3;
function optional(f,v){return fs.existsSync(f)?read(f):v;}
function hash(x){return crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex');}
function normalized(s){return String(s||'').normalize('NFKC').replace(/\s*\([^)]*\)\s*$/u,'').toLocaleLowerCase('en')
  .replace(/[\p{P}\p{S}]/gu,' ').replace(/\s+/g,' ').trim();}
function point(p){return [Number(p.latitude),Number(p.longitude)];}
function distanceKm(a,b){
  const [lat1,lon1]=point(a),[lat2,lon2]=point(b),r=Math.PI/180;
  const z=Math.sin((lat2-lat1)*r/2)**2+Math.cos(lat1*r)*Math.cos(lat2*r)*
    Math.sin((lon2-lon1)*r/2)**2;
  return 12742*Math.asin(Math.min(1,Math.sqrt(z)));
}
function duplicate(a,b){
  if(unique.samePlace(a,b))return true;
  if(a.candidate_ref===b.candidate_ref)return true;
  if(distanceKm(a,b)>=0.22)return false;
  const names=new Set([a.name,a.original_name].map(normalized).filter(Boolean));
  return [b.name,b.original_name].map(normalized).some(n=>names.has(n));
}
function readArea(file,pool){
  const area=read(file);
  const regional=require('./lib/route-luna-bodensee-regional.cjs');
  if(regional.assertArea(area)!==regional.assertSeed(pool))throw Error('Regional area/seed mismatch');
  if(area.area_id!==pool.area_id||area.country_code!==pool.country_code||
     !Array.isArray(area.boxes)||!area.boxes.length||area.boxes.length>8||
     area.boxes.some(box=>!Array.isArray(box)||box.length!==4||
       box.some(n=>typeof n!=='number'||!Number.isFinite(n))||
       box[0]>=box[2]||box[1]>=box[3]||
       box[0]<-90||box[2]>90||box[1]<-180||box[3]>180))
    throw Error('Invalid or mismatched geographic candidate discovery region');
  return area;
}
function fromOsm(entry){
  if(!entry||!['node','way','relation'].includes(entry.type)||
     !Number.isSafeInteger(entry.id)||!entry.tags||typeof entry.tags.name!=='string')
    return null;
  const tags=entry.tags;
  const pos=entry.center||entry;
  if(!Number.isFinite(pos.lat)||!Number.isFinite(pos.lon))return null;
  if(!Object.values(tags).some(Boolean))return null;
  const important=Boolean(tags.wikidata||tags.wikipedia||tags.website||tags.image||
    tags.wikimedia_commons||tags['heritage:operator']);
  const appropriate=Boolean(tags.tourism==='attraction'||tags.tourism==='museum'||
    ['archaeological_site','ruins','temple','monument','castle'].includes(tags.historic));
  if(!appropriate)return null;
  return {name:tags['name:en']||tags.name,original_name:tags['name:th']||tags.name,
    candidate_ref:'osm:'+entry.type+'/'+entry.id,
    latitude:pos.lat,longitude:pos.lon,country_code:'TH',
    city:tags['addr:city']||'Sukhothai',region:'Sukhothai',
    source_tags:Object.fromEntries(['website','contact:website','operator:website','wikidata',
      'wikipedia','image','wikimedia_commons','historic','tourism'].filter(k=>tags[k]).map(k=>[k,tags[k]])),
    wikidata_id:tags.wikidata||null,
    source_url:'https://www.openstreetmap.org/'+entry.type+'/'+entry.id,
    discovery_score:(important?25:0)+
      (tags.wikimedia_commons||tags.image?20:0)+
      (tags.website?10:0)+(tags.wikidata?8:0)+
      (tags.tourism==='museum'?6:0)};
}
function queryFor(box){
  const b=box.join(',');
  return '[out:json][timeout:35];('+[
    'nwr["tourism"~"^(attraction|museum)$"]('+b+');',
    'nwr["historic"~"^(archaeological_site|ruins|temple|monument|castle)$"]('+b+');'
  ].join('')+');out center;';
}
async function fetchOverpass(url,query,{fetchImpl=fetch}={}){
  const response=await fetchImpl(url,{method:'POST',body:'data='+encodeURIComponent(query),
    headers:{'Content-Type':'application/x-www-form-urlencoded',
      'User-Agent':'ROUTE-public-landmark-research/1.0 (contact: github.com/leontattooart)'},
    signal:AbortSignal.timeout(45000)});
  if(!response.ok)throw Error('OSM candidate discovery HTTP '+response.status);
  const data=await response.json();
  if(!Array.isArray(data.elements))throw Error('Invalid OSM discovery response');
  return data.elements;
}

const WIKI_LANDMARK=/\b(?:wat|temple|museum|historical|heritage|national park|archaeological|ruins)\b|(?:^|[\s(])วัด|อุทยานประวัติศาสตร์|พิพิธภัณฑ์|โบราณสถาน/iu;
function fromWikipedia(row,lang){
  if(!row||row.ns!==0||!Number.isSafeInteger(row.pageid)||
     !Number.isFinite(row.lat)||!Number.isFinite(row.lon)||
     typeof row.title!=='string'||!WIKI_LANDMARK.test(row.title))return null;
  const title=row.title.trim();
  return {name:title,original_name:title,
    candidate_ref:'wikipedia:'+lang+'/'+row.pageid,
    latitude:row.lat,longitude:row.lon,country_code:'TH',
    city:'Sukhothai',region:'Sukhothai',
    source_url:'https://'+lang+'.wikipedia.org/wiki/'+encodeURIComponent(title.replace(/ /g,'_')),
    source_tags:{wikipedia:lang+':'+title},
    lead_source_urls:['https://'+lang+'.wikipedia.org/wiki/'+encodeURIComponent(title.replace(/ /g,'_'))],
    discovery_score:3};
}
async function discoverWikipedia(area,{fetchImpl=fetch}={}){
  const result=[];
  const jobs=[];
  for(const box of area.boxes){
    const lat=(box[0]+box[2])/2,lon=(box[1]+box[3])/2;
    for(const lang of ['th','en']){
      const u=new URL('https://'+lang+'.wikipedia.org/w/api.php');
      for(const [k,v] of Object.entries({action:'query',list:'geosearch',
        gscoord:lat+'|'+lon,gsradius:'10000',gslimit:'100',
        format:'json',formatversion:'2'}))u.searchParams.set(k,v);
      jobs.push({url:u.toString(),lang});
    }
  }
  // Wikimedia geosearch is free, but parallel bursts caused HTTP429 for
  // many prior destinations. Serialize short read-only calls and obey the
  // provider Retry-After; a rate-limit is not evidence a place is unsuitable.
  const rows=[];
  for(const job of jobs){
    try{
      const r=await wikiThrottle.request(job.url,{fetchImpl,timeoutMs:15000});
      if(!r.ok)throw Error('Wikipedia geosearch HTTP '+r.status);
      const d=await r.json();
      if(!Array.isArray(d?.query?.geosearch))throw Error('Invalid Wikipedia geosearch payload');
      rows.push({status:'fulfilled',
        value:d.query.geosearch.map(x=>fromWikipedia(x,job.lang)).filter(Boolean)});
    }catch(error){
      if(wikiThrottle.isTransient(error))
        console.warn('Wikipedia free discovery paused by rate limit; next free round can retry:',
          String(error.retry_at||error.message).slice(0,110));
      rows.push({status:'rejected',reason:error});
    }
  }
  for(const row of rows)if(row.status==='fulfilled')result.push(...row.value);
  return result;
}
async function discover(area,{fetchImpl=fetch}={}){
  const endpoints=['https://overpass.private.coffee/api/interpreter',
    'https://overpass-api.de/api/interpreter'];
  const found=[],issues=[];
  for(const box of area.boxes){
    let success=false;
    for(const endpoint of endpoints){
      try{
        const elements=await fetchOverpass(endpoint,queryFor(box),{fetchImpl});
        found.push(...elements);success=true;break;
      }catch(e){issues.push(String(e.message||e).slice(0,120));}
    }
  }
  let candidates=found.map(fromOsm).filter(Boolean);
  if(candidates.length<12){
    const extra=await discoverWikipedia(area,{fetchImpl});
    candidates.push(...extra);
  }
  if(!candidates.length)throw Error('No candidates: OSM/Wikipedia unavailable; '+
    issues.slice(-3).join('; '));
  candidates.sort((a,b)=>b.discovery_score-a.discovery_score||
    a.name.localeCompare(b.name)||a.candidate_ref.localeCompare(b.candidate_ref));
  return candidates;
}
function priorCandidate(root,index){
  const f=path.join(root,'places',String(index+1).padStart(3,'0'),'pool.json');
  return optional(f,null)?.candidates?.[0]||null;
}
function assemblePool(root,seed,newCandidates){
  const all=[...seed.candidates];
  // Keep preexisting directory identities at their original indices, including
  // the sixth place from the previously paid rescue.
  const dir=path.join(root,'places');
  const known=fs.existsSync(dir)?fs.readdirSync(dir).filter(x=>/^\\d{3,}$/.test(x)).sort():[];
  for(const name of known){
    const i=Number(name)-1,old=priorCandidate(root,i);
    if(!old)continue;
    if(i<all.length){
      if(!duplicate(all[i],old))throw Error('Historical checkpoint does not match queue slot '+name);
    }else if(i===all.length){
      if(all.some(x=>duplicate(x,old)))throw Error('Duplicate historical checkpoint at '+name);
      all.push(old);
    }else throw Error('Missing historical checkpoint before slot '+name);
  }
  for(const p of newCandidates)if(!all.some(x=>duplicate(x,p)))all.push(p);
  return {...seed,candidates:all};
}
function publicationReady(row,currentProof=null){
  // Evidence-checked automated import readiness, NOT legal warranty,
  // human editorial signoff, or an actual published location.
  return row?.status==='ready_for_import'&&
    row?.auto_release_gate?.automatic_card_ready===true&&
    row?.auto_release_gate?.pictures?.candidates_with_proof?.length>=
      adaptiveImages.requiredForProof(row,row.auto_release_gate)&&
    (!adaptiveImages.requirementsEnabled(row)||adaptiveImages.hasProofGallery(row,row.auto_release_gate))&&
    Boolean(row?.auto_release_gate?.proof_digest)&&
    (!currentProof||(currentProof.automatic_card_ready===true&&
       currentProof.proof_digest===row.auto_release_gate.proof_digest));
}
function stateFor(root,pool,items,sourceStatus,evidence=[],goal=GOAL){
  const paid=core.heldUsd(root),remaining=core.leftUsd(root);
  const strict=pool.replacement_policy!==undefined;
  const identity=unique.uniqueReady(pool,items,evidence,strict?(row,checked)=>Boolean(checked&&publicationReady(row,checked)):publicationReady);
  const ready=identity.indices.length;
  const premium=identity.indices.filter(i=>strict?qualityPass.editorialApproved(items[i],evidence[i]):qualityPass.editorialApproved(items[i])).length;
  const draft=items.filter(x=>x.status==='draft_prepared').length;
  const galleryProgress=items.map((x,i)=>adaptiveImages.requirementsEnabled(x)?(evidence[i]?.pictures?.gallery_progress||adaptiveImages.galleryProgress(pool.candidates[i],{media_candidates:x.gallery_candidate_count||0})):null);
  const gallery=items.filter((x,i)=>galleryProgress[i]?galleryProgress[i].found_image_candidates>=galleryProgress[i].minimum_verified_images:(x.gallery_candidate_count||0)>=adaptiveImages.policy(x).minimum_verified_images).length;
  const next=items.length<pool.candidates.length?pool.candidates[items.length]:null;
  const independent=pool.strategy_based_research===true&&pool.independent_place_budget===true;
  const status=independent?(premium===pool.candidates.length&&premium>0?
    (premium===goal?'premium_goal_achieved':'eligible_partial_goal_achieved'):
    'frozen_cohort_research_in_progress'):premium>=goal?'premium_goal_achieved':
    !completionBudget.mayBeginNewCard(remaining)?
      'insufficient_budget_for_complete_new_card':
    next?'more_candidates_available':
    sourceStatus==='unavailable'?'discovery_temporarily_unavailable':
    'configured_discovery_sources_exhausted';
  const webByPlace=items.map((_,i)=>searchFirewall.load(path.join(root,'places',
    String(i+1).padStart(3,'0'))).searches||[]);
  const billedWebSearches=webByPlace.reduce((n,rows)=>n+rows.length,0);
  const usefulWebSearches=webByPlace.reduce((n,rows)=>n+
    rows.filter(x=>x.useful_source_gain===true).length,0);
  const cachedSources=sourceCache.load(root);
  return {schema:1,engine:'ROUTE-Luna-dynamic-one-place-at-a-time-v1',
    goal,model:MODEL,publication_allowed:false,
    source_efficiency:{
      billable_source_web_searches_reserved_or_past:billedWebSearches,
      source_web_searches_with_proven_original_gain:usefulWebSearches,
      source_web_searches_without_proven_gain:billedWebSearches-usefulWebSearches,
      sites_with_paid_searches:webByPlace.filter(x=>x.length>0).length,
      original_pages_cached:Object.keys(cachedSources.entries||{}).length,
      source_search_hard_limit_per_site:pool.fixed_five_deep_research?null:2,
      source_search_governed_by_budget_and_evidence:pool.fixed_five_deep_research===true,
      generic_operational_web_searches_required_for_image_led:0,
      minimum_usd_needed_before_new_paid_card:
        completionBudget.MIN_NEW_CARD_RESERVE_USD},
    cost_ceiling_eur:budgetPolicy.effectiveCapEur(root),
    ...(budgetPolicy.independentCohort(root)?{eligible_goal:budgetPolicy.independentCohort(root).count}:{}),
    costs_reserved_or_estimated_eur:Number((paid*1.2).toFixed(6)),
    remaining_budget_eur:Number((remaining*1.2).toFixed(6)),
    candidate_count:pool.candidates.length,
    counts:{attempted:independent?items.filter(x=>!x.not_started).length:items.length,ready,premium_ready:premium,
      machine_ready_pending_editorial_audit:ready-premium,
      duplicate_ready_rows:identity.duplicates.length,
      ai_drafts:draft,photo_candidate_galleries:gallery,
      ...(galleryProgress.some(Boolean)?{gallery_candidates_found:galleryProgress.reduce((n,x)=>n+(x?.found_image_candidates||0),0),
        gallery_accepted_images:galleryProgress.reduce((n,x)=>n+(x?.accepted_images||0),0),
        galleries_meeting_verified_minimum:galleryProgress.filter(x=>x?.gallery_minimum_met).length,
        galleries_meeting_individual_target:galleryProgress.filter(x=>x?.gallery_target_met).length}:{}),
      photo_rights_cleared:items.filter(x=>x.gallery_rights_verified===true).length,
      luna_visually_reviewed_photos:evidence.reduce((n,p)=>n+(p?.pictures?.inspected_by_luna||0),0),
      candidates_with_three_license_documented_luna_matched_photos:
        evidence.filter(p=>(p?.pictures?.visually_plausible_with_license_record||0)>=3).length,
      candidates_meeting_adaptive_verified_photo_minimum:
        evidence.filter((p,i)=>p?.pictures?.cover_photo&&
          (p?.pictures?.visually_plausible_with_license_record||0)>=
            adaptiveImages.requiredForProof(items[i],p)).length,
      candidates_ready_with_one_verified_photo:
        evidence.filter((p,i)=>p?.automatic_card_ready===true&&
          adaptiveImages.requiredForProof(items[i],p)===1&&
          (p?.pictures?.candidates_with_proof||[]).length===1).length,
      facts_retained_after_luna_audit:
        evidence.reduce((n,p)=>n+(p?.visitor_information?.facts_retained_by_luna_audit||0),0),
      completed_image_led:identity.indices.filter(i=>evidence[i]?.card_tier==='image_led').length,
      completed_with_source_facts:identity.indices.filter(i=>evidence[i]?.card_tier==='source_verified').length},
    repair_diagnosis_read_only:true,
    candidate_pool_exhausted_only:status==='configured_discovery_sources_exhausted',
    ...(independent?{discovery_phase:'frozen_no_replacements'}:{}),
    active_card_repair_candidates:items.filter((p,i)=>
      ['repair_premium_copy','resolve_geo_identity','free_original_source',
       'review_images','audit_existing_copy','repair_image_led_copy']
      .includes(nextSafeAction.decide(pool.candidates[i],p,evidence[i],
        {fixedFive:pool.fixed_five_deep_research===true}))).length,
    stop_reason:status,places:items.map((p,i)=>({place_ref:p.place_ref,name:p.name,status:p.status,
       proof_diagnosis:require('./lib/route-luna-proof-diagnosis.cjs').describe(evidence[i]),
      next_safe_action:nextSafeAction.decide(pool.candidates[i],p,evidence[i],
        {fixedFive:pool.fixed_five_deep_research===true}),
      next_action_does_not_authorize_paid_work:true,
      gallery_candidates:p.gallery_candidate_count||0,
      ...(galleryProgress[i]?{gallery_progress:galleryProgress[i]}:{}),facts:p.extraction?.facts?.length||0,
      blockers:p.quality_blockers||[],error:independent?(p.completion_last_error||p.quality_pass_error||p.error||p.rescue_error||null):(p.error||p.rescue_error||null),
      evidence_proof:evidence[i]||null})),
    updated_at:new Date().toISOString()};
}
async function run({poolFile,areaFile,workdir},{discoverFn=discover,
  researchFn=core.researchPlace,completionFn=completion.completePlace}={}){
  if(!process.env.OPENAI_API_KEY)throw Error('Missing OPENAI_API_KEY');
  const seed=core.loadCandidates(poolFile);
  const goal=seed.goal??GOAL;
  const fixedFive=seed.fixed_five_deep_research===true;
  const national=seed.national_proportional_cohort===true;
  const lockedCohort=fixedFive||national;
  if(national){
    const allocation=budgetPolicy.nationalAllocation(workdir,{required:true});
    if(!allocation||seed.independent_place_budget!==true||seed.candidates.length>goal)
      throw Error('Invalid national eligible cohort');
  }
  if(fixedFive&&(goal!==5||seed.candidates.length<1||seed.candidates.length>goal||
     (seed.independent_place_budget!==true&&seed.candidates.length!==5)||
     seed.discovery_mode!=='luna_led'))
    throw Error('Fixed-five research requires exactly five immutable Luna-selected places');
  if(!Number.isSafeInteger(goal)||goal<1||goal>5)
    throw Error('Individual Luna research packages must request 1..5 places');
  const campaignManifest=budgetPolicy.assertGoal(workdir,goal);
  const coordinatorMode=require('./lib/route-luna-coordinator-mode.cjs'),adaptive=coordinatorMode.replacementEnabled(campaignManifest);
  const coordinatorEnabled=coordinatorMode.assertMode(campaignManifest,seed,{execution:true}); // paid adaptive policy remains blocked
  if(coordinatorEnabled&&(!fixedFive||national||seed.continuation_v2!==true||seed.independent_place_budget!==true))throw Error('Coordinator execution requires fixed-five E1 and original shared resource policy');
  continuity.ensureFinanciallySettled(workdir);
  // Fail BEFORE any paid GPT or web invocation when a new campaign has not
  // proved real image AND source availability in its free-preflight artifact.
  paidPreflight.verify(workdir,seed,{goal});
  // The free scorer ALREADY fetched and hashed relevant source pages.
  // Import those read-only original excerpts into the shared campaign cache
  // before any paid model request. Legacy seeds without v2 simply skip this.
  const scouting=optional(path.join(workdir,'luna-free-candidate-scoring.json'),null);
  if(seed.require_free_preflight_v2&&scouting?.entries){
    const originals=seed.candidates.flatMap(p=>
      scouting.entries[p.candidate_ref]?.original_source_records||[]);
    sourceCache.ingest(workdir,originals,{origin:'free_source_preflight'});
  }
  const area=readArea(areaFile,seed);
  fs.mkdirSync(workdir,{recursive:true});
  const unlock=lock(workdir);
  const previousDeadline=process.env[timeBudget.ENV];
  const proportionalClock=fixedFive&&Boolean(timeBudget.readFixedClock(workdir));
  try{
    if(proportionalClock)timeBudget.freezeFixedClock(workdir,seed.candidates.map(p=>p.candidate_ref));
    const queueFile=path.join(workdir,'luna-dynamic-candidate-queue.json');
    const signature=hash({seed,area});
    let adaptiveState=null,adaptiveRuntime=null;
    if(adaptive){
      adaptiveRuntime=require('./lib/route-luna-adaptive-e1.cjs');adaptiveRuntime.initialize(workdir);
      adaptiveState=adaptiveRuntime.cohort(workdir);adaptiveRuntime.mirror(workdir,signature,adaptiveState);
    }
    const parked=i=>Boolean(adaptiveState&&!adaptiveRuntime.isCurrent(adaptiveState,i));
    let queue=optional(queueFile,null);
    if(queue&&queue.signature!==signature)throw Error('Candidate queue belongs to another experiment');
    let sourceStatus=lockedCohort&&seed.independent_place_budget===true?'frozen':national?'exhausted':'available';
    if(!queue){
      let additions=[];
      // A Luna-led seed already contains independently source/photo-screened
      // candidates. Do not purchase an unnecessary new web search up front.
      try{if(!lockedCohort&&seed.discovery_mode!=='luna_led')additions=await discoverFn(area);}catch(e){
        sourceStatus='unavailable';
        console.warn('Discovery failed, existing candidates remain usable:',String(e.message||e));
      }
      const p=assemblePool(workdir,seed,lockedCohort?[]:additions);
      queue={schema:1,signature,created_at:new Date().toISOString(),
        candidates:p.candidates,discovery_status:sourceStatus};
      atomic(queueFile,queue);
    }else {
      sourceStatus=queue.discovery_status;
      // Existing 10-place run predates multi-source, budget-aware expansion.
      // Permit ONE re-discovery under the new strategy, preserving old spend.
      if(!lockedCohort&&sourceStatus==='exhausted'&&queue.discovery_version!=='multi_source_v2'){
        sourceStatus='available';queue.discovery_status='available';
        queue.discovery_version='multi_source_v2';atomic(queueFile,queue);
      }
      if(!lockedCohort&&sourceStatus==='unavailable'){
        try{
          const found=await discoverFn(area);
          const next=assemblePool(workdir,{...seed,candidates:queue.candidates},found);
          queue={...queue,candidates:next.candidates,discovery_status:'available',
            refreshed_at:new Date().toISOString()};
          sourceStatus='available';atomic(queueFile,queue);
        }catch(e){console.warn('Candidate discovery still unavailable:',String(e.message||e));}
      }
    }
    let pool={...seed,candidates:queue.candidates};
    if(lockedCohort&&!adaptive&&(pool.candidates.length!==seed.candidates.length||
      pool.candidates.some((p,i)=>p.candidate_ref!==seed.candidates[i].candidate_ref)))
      throw Error('Frozen five identities changed; reject replacement pool');
    const items=[],evidence=[];
    const sharedResources=budgetPolicy.readCampaignBudget(workdir).resource_policy===budgetPolicy.RESOURCE_POLICY;
    const coordinated=sharedResources&&seed.continuation_v2===true;
    const improvements=require('./lib/route-luna-r7-improvements.cjs'),early=coordinatorEnabled&&improvements.enabled(seed);
    if(coordinated)pool={...pool,coordinated_continuation:true};
    const coordination=require('./lib/route-luna-continuation-plan.cjs');
    const chargeTrace=pool.candidates.map(()=>[]);
    const resources=require('./lib/route-luna-resource-pool.cjs');
    if(sharedResources)resources.assertNationalOwner(workdir);
    const lastResourceAttempt=new Map();
    const released=(i)=>{
      if(!sharedResources||parked(i))return false;
      if(coordinated&&(!qualityPass.editorialApproved(items[i],evidence[i])||adaptiveImages.requirementsEnabled(items[i]||{}))){
        const dir=path.join(workdir,'places',String(i+1).padStart(3,'0'));
        const pending=coordination.inspect(workdir,dir,pool.candidates[i],items[i],evidence[i],
          optional(path.join(dir,'luna-completion-state.json'),{}),core.placeLeftUsd(workdir,dir));
        if(pending.actions.length||pending.billing_blocked)return false;
      }
      // L21.5b: a place without any meaningful action left is classified
      // (exhausted vs technical vs pause vs remaining work). Only a proven
      // exhaustion writes a terminal status, validated by the same release.
      if(coordinated&&require('./lib/route-luna-site-policy.cjs').visitorProfileEnabled(seed)&&!qualityPass.editorialApproved(items[i],evidence[i])&&!items[i]?.not_started){
        const t=require('./lib/route-luna-terminal-classification.cjs').finalize(workdir,pool.candidates[i],i,items[i],evidence[i]);
        if(t.status==='terminal_released')return true;
      }
      return resources.release(workdir,pool.candidates[i],i,items[i],evidence[i]);
    };
    const independent=seed.strategy_based_research===true&&seed.independent_place_budget===true;
    let stoppedBeforeNewCardForBudget=false;
    let stoppedForTime=false;
    // Keep enough money for a meaningful first pass on each unstarted site.
    // After five first passes, unused money is a flexible shared deep pool.
    function siteAllowance(i){
      const unopened=fixedFive?pool.candidates.slice(i+1).filter((_,j)=>
        !fs.existsSync(path.join(workdir,'places',String(i+j+2).padStart(3,'0'),'place-result.json'))).length:0;
      const independent=seed.independent_place_budget===true;
      const dir=path.join(workdir,'places',String(i+1).padStart(3,'0'));
      const hold=independent?0:completionBudget.pendingReserve(core.leftUsd(workdir),unopened);
      const left=()=>Math.min(core.placeLeftUsd(workdir,dir),completionBudget.remainingAfterHold(core.leftUsd(workdir),hold));
      const charge=async(root,dir,kind,call)=>{
        const remaining=left(),previous=optional(path.join(dir,'paid-calls.json'),{entries:{}}).entries?.[call.request_sha256];
        let answer;
        if(lockedCohort&&!completionBudget.fitsOrReuse(remaining,call,dir))
          answer={status:'reserved_for_remaining_fixed_places'};
        else answer=await core.charged(root,dir,kind,call);
        if(coordinated)chargeTrace[i].push({stage:kind,request_sha256:call.request_sha256,
          reservation_usd:call.reservation_usd,available_usd:remaining,existing_receipt:Boolean(previous),status:answer.status});
        return answer;
      };
      return {left,charge,hold};
    }
    for(let i=0;i<pool.candidates.length;i++){
      if(parked(i)){items.push(read(path.join(workdir,'places',String(i+1).padStart(3,'0'),'place-result.json')));evidence.push(null);continue;}
      if(adaptiveState&&adaptiveState.view.entries[i].origin==='reserve'){
        const seeded=adaptiveRuntime.prepare(workdir,adaptiveState,adaptiveState.view.entries[i]);
        if(seeded.status==='reserve_preflight_changed_preserved'){items.push({place_ref:pool.candidates[i].candidate_ref,name:pool.candidates[i].name,status:'unstarted',not_started:true,publication_allowed:false});evidence.push(null);continue;}
      }
      if(!timeBudget.mayBeginPaid()){
        stoppedForTime=true;
        if(!independent)break;
        // Inspect saved cards without starting further paid work.
      }
      try{
      const allowance=siteAllowance(i);
      if(sharedResources)lastResourceAttempt.set(i+1,allowance.left());
      if(seed.strategy_based_research===true&&!fixedFive&&!stoppedForTime){
        const recovered=await require('./lib/route-luna-draft-staging.cjs').restoreDraft(workdir,pool.candidates[i],i);
        if(recovered.status==='same_campaign_financial_checkpoint_required')
          throw Error('FINANCIAL_STATE_UNSAFE: remote snapshot is not a replacement for the original paid ledger');
      }
      const old=optional(path.join(workdir,'places',String(i+1).padStart(3,'0'),'place-result.json'),null);
      if(old)require('./lib/route-luna-site-policy.cjs').assertVisitorRowPolicy(old,seed);
      let row;
      const existingCoordinatorWork=require('./lib/route-luna-coordinator-e1.cjs').fromCampaign(workdir,path.join(workdir,'places',String(i+1).padStart(3,'0')),pool.candidates[i]);
      if(existingCoordinatorWork){
        if(!old||old.place_ref!==pool.candidates[i].candidate_ref)throw Error('FINANCIAL_STATE_UNSAFE: open coordinator action lacks original place result');
        const sourceDir=path.join(workdir,'places',String(i+1).padStart(3,'0'));
        const media=optional(path.join(sourceDir,'media-batch-01.json'),null)?.reports?.[0]||null;
        const ctx=completion.sourceReport(sourceDir,pool.candidates[i]);
        const extra=optional(path.join(sourceDir,'luna-extra-sources.json'),{rounds:[]});
        items.push(old);
        evidence.push(proof.inspect(old,media,{site:pool.candidates[i],sources:ctx.sources,evidence:sourceAi.collectEvidence(ctx),sourceSearch:{rounds:new Set((extra.rounds||[]).filter(x=>x.search_response_id).map(x=>x.round)).size}}));
        continue; // E1 owns this card's next action; no ordinary paid work first.
      }
      if(old&&old.place_ref===pool.candidates[i].candidate_ref){
        row=old;
        if(independent&&!stoppedForTime&&allowance.left()>0.001&&
          (old.initial_research_retry_required===true||old.status==='technical_error')){
          row=await researchFn(workdir,pool,pool.candidates[i],i,{charge:allowance.charge,remaining:allowance.left});
          if(row.status!=='technical_error'){
            delete row.initial_research_retry_required;delete row.error;delete row.completion_last_error;
          }
          atomic(path.join(workdir,'places',String(i+1).padStart(3,'0'),'place-result.json'),row);
        }
      }
      else if(old)throw Error('Historical candidate checkpoint order mismatch at '+i);
      else if(independent&&(stoppedForTime||allowance.left()<=0.001)){
        items.push({place_ref:pool.candidates[i].candidate_ref,name:pool.candidates[i].name,
          status:'unstarted',publication_allowed:false,not_started:true});
        evidence.push({automatic_card_ready:false,blockers:[],proof_digest:null});
        continue;
      }else{
        // Do not begin a fresh venue when even the minimum full-card work
        // (visual review + text + independent audit) no longer fits.
        // Existing partially finished cards may still be resumed separately.
        if(seed.independent_place_budget!==true&&!completionBudget.mayBeginNewCard(allowance.left())){
          console.log(JSON.stringify({stop_reason:'insufficient_budget_for_complete_new_card',
            remaining_eur:Number((core.leftUsd(workdir)*1.2).toFixed(6)),
            next_venue:pool.candidates[i]?.name}));
          stoppedBeforeNewCardForBudget=true;
          break;
        }
        row=await researchFn(workdir,pool,pool.candidates[i],i,
          {charge:allowance.charge,remaining:allowance.left});
      }
      // New coordinator mode: establish one initial evidence dossier for EVERY
      // frozen venue before any iterative completion work. E1 owns deep work.
      if(!early&&!stoppedForTime&&!publicationReady(row)&&allowance.left()>0.001&&(!independent||row.status!=='technical_error'||seed.continuation_v2===true)){
        if(seed.continuation_v2===true&&row.status==='technical_error')row.initial_research_retry_required=true;
        try{
          row=await completionFn(workdir,pool,pool.candidates[i],i,row,{
            budget:allowance.left,charge:allowance.charge,
            makeVisualCall:core.visualCallFor(seed)});
        }catch(error){
          if(/FINANCIAL_STATE_UNSAFE|Historical candidate checkpoint|Place directory belongs to different candidate|invalid immutable|Candidate queue belongs to another experiment/iu.test(String(error.message||error)))throw error;
          continuity.ensureFinanciallySettled(workdir);
          row.completion_last_error=String(error.message||error).slice(0,240);
          row.status='completion_error_recoverable';
          atomic(path.join(workdir,'places',String(i+1).padStart(3,'0'),'place-result.json'),row);
          console.error('Preserved incomplete destination:',row.name,row.completion_last_error);
        }
      }
      continuity.ensureFinanciallySettled(workdir);
      if(independent&&row.status!=='completion_error_recoverable'&&row.status!=='technical_retryable_nonfinancial'&&row.status!=='technical_error'){
        const marker=path.join(workdir,'places',String(i+1).padStart(3,'0'),'luna-isolated-place-error.json');
        if(fs.existsSync(marker))fs.rmSync(marker,{force:true});
      }
      items.push(row);
      const mediaFile=path.join(workdir,'places',String(i+1).padStart(3,'0'),'media-batch-01.json');
      const media=optional(mediaFile,null)?.reports?.[0]||null;
      const sourceContext=completion.sourceReport(path.join(workdir,'places',String(i+1).padStart(3,'0')),pool.candidates[i]);
      const sourceDir=path.join(workdir,'places',String(i+1).padStart(3,'0'));
      const extra=optional(path.join(sourceDir,'luna-extra-sources.json'),{rounds:[]});
      const sourceSearch={rounds:new Set((extra.rounds||[])
        .filter(x=>x.search_response_id).map(x=>x.round)).size};
      evidence.push(proof.inspect(row,media,{
        evidence:sourceAi.collectEvidence(sourceContext),
        site:pool.candidates[i],sources:sourceContext.sources,sourceSearch}));
      // Also learn from an initial card that did not require Completion.
      require('./lib/route-luna-source-observations.cjs').observeProof(pool.candidates[i],evidence[i]);
      // Produce and independently audit each eligible card as soon as it is
      // evidence-ready. Do not buy names for a sixth venue while a good
      // fifth card is waiting only for its editorial audit.
      const initialGalleryWork=adaptiveImages.requirementsEnabled(row)&&completion.galleryOpportunity(workdir,sourceDir,pool.candidates[i],row,evidence[i],optional(path.join(sourceDir,'luna-completion-state.json'),{}),allowance.left());
      const initialLocalGallery=initialGalleryWork&&(initialGalleryWork.receipt||initialGalleryWork.initialFree||initialGalleryWork.free.length||initialGalleryWork.visual.length&&initialGalleryWork.gallery_allowance_usd>.001);
      if(!initialLocalGallery&&publicationReady(row,evidence[i])&&!qualityPass.editorialApproved(row)&&
         allowance.left()>(seed.independent_place_budget===true?0.001:0.006)&&timeBudget.mayBeginPaid()){
        try{
          await qualityPass.run(workdir,pool,items,evidence,{goal,
            charge:allowance.charge,remaining:allowance.left,
            allowPartial:true,onlyIndices:[i],alreadyHeldUsd:allowance.hold,
            ...(coordinated?{onRefusal:entry=>chargeTrace[i].push(entry)}:{})});
          continuity.ensureFinanciallySettled(workdir);
        }catch(error){
          if(/FINANCIAL_STATE_UNSAFE/u.test(String(error.message||error)))throw error;
          continuity.ensureFinanciallySettled(workdir);
          row.quality_pass_error=String(error.message||error).slice(0,220);
          atomic(path.join(workdir,'places',String(i+1).padStart(3,'0'),'place-result.json'),row);
        }
      }
      released(i);
      if(sharedResources)lastResourceAttempt.set(i+1,allowance.left());
      if(seed.strategy_based_research===true&&!qualityPass.editorialApproved(row,evidence[i]))
        await require('./lib/route-luna-draft-staging.cjs').saveDraft(workdir,pool.candidates[i],i,row);
      const progress=stateFor(workdir,pool,items,sourceStatus,evidence,goal);
      atomic(path.join(workdir,'luna-dynamic-progress.json'),progress);
      atomic(path.join(workdir,'route-ready-cards.json'),exporter.readyExport(pool,items,evidence,{goal}));
      console.log(JSON.stringify({place:row.name,status:row.status,
         proof_diagnosis:row.research_diagnosis||null,
        gallery:row.gallery_candidate_count||0,ready:progress.counts.ready,
        premium:progress.counts.premium_ready,
        attempted:progress.counts.attempted,budget_eur:progress.costs_reserved_or_estimated_eur,
        remaining_eur:progress.remaining_budget_eur}));
      if(!independent&&(progress.counts.premium_ready>=goal||core.leftUsd(workdir)<0.001))break;
      // Before buying another completely new site, offer the last-mile
      // budget to already evidence-rich but incomplete cards. Read the
      // per-place rescue checkpoint: this is a one-time, bounded follow-up,
      // not an uncontrolled loop or duplicate charged request.
      if(!lockedCohort&&items.length>=3&&core.leftUsd(workdir)>=0.006){
        const skip=new Set();
        for(let k=0;k<items.length;k++){
          const st=optional(path.join(workdir,'places',
            String(k+1).padStart(3,'0'),'luna-completion-state.json'),{});
          if(seed.strategy_based_research===true?!completion.rescueEligible(path.join(workdir,'places',String(k+1).padStart(3,'0')),pool.candidates[k],items[k],st,{remainingUsd:core.leftUsd(workdir)}):((st.rescue_attempts||0)>=1||st.status==='machine_evidence_ready'))
            skip.add(k);
        }
        // Save a transparent plan before any optional paid rescue. Reserve the
        // minimum for an unstarted card; a nearly-ready venue must not silently
        // consume another already budgeted venue's starting allowance.
        const repair=efficiency.rescuePlan(items,evidence,{
          skip,remainingUsd:core.leftUsd(workdir),
          unstartedCandidates:Math.max(0,pool.candidates.length-i-1)});
        atomic(path.join(workdir,'luna-rescue-priorities.json'),repair);
        const best=repair.decision==='bounded_rescue_possible'?
          priority.promisingIncomplete(items,evidence,{skip})[0]:null;
        if(best){
          const before=core.heldUsd(workdir);
          const permitted=repair.maximum_extra_rescue_usd;
          const rescueLeft=()=>Math.max(0,Math.min(core.leftUsd(workdir),
            Number((permitted-(core.heldUsd(workdir)-before)).toFixed(6))));
          const limitedCharge=async(root,dir,stage,call)=>{
            if(!completionBudget.fitsOrReuse(rescueLeft(),call,dir))
              return {status:'rescue_allowance_exhausted',
                error:'This rescue slot has no safe full-request reservation; other places remain eligible'};
            return core.charged(root,dir,stage,call);
          };
          try {
            const updated=await completionFn(workdir,pool,pool.candidates[best.i],
              best.i,items[best.i],{rescue:true,budget:rescueLeft,
                charge:limitedCharge,makeVisualCall:core.visualCallFor(seed)});
            items[best.i]=updated;
            const home=path.join(workdir,'places',String(best.i+1).padStart(3,'0'));
            const media=optional(path.join(home,'media-batch-01.json'),null)?.reports?.[0]||null;
            const sources=sourceAi.collectEvidence(completion.sourceReport(home,pool.candidates[best.i]));
            const extra=optional(path.join(home,'luna-extra-sources.json'),{rounds:[]});
            const sourceSearch={rounds:new Set((extra.rounds||[])
              .filter(x=>x.search_response_id).map(x=>x.round)).size};
            evidence[best.i]=proof.inspect(updated,media,{evidence:sources,
              site:pool.candidates[best.i],
              sources:completion.sourceReport(home,pool.candidates[best.i]).sources,
              sourceSearch});
            const current=stateFor(workdir,pool,items,sourceStatus,evidence,goal);
            atomic(path.join(workdir,'luna-dynamic-progress.json'),current);
            atomic(path.join(workdir,'route-ready-cards.json'),
              exporter.readyExport(pool,items,evidence,{goal}));
            console.log(JSON.stringify({last_mile_rescue:updated.name,
              score:best.score,ready:current.counts.ready,
              rescue_reserved_eur:Number(((core.heldUsd(workdir)-before)*1.2).toFixed(6))}));
            if(current.counts.premium_ready>=goal||core.leftUsd(workdir)<0.001)break;
          }catch(error){
            console.error('Preserved all earlier work; last-mile rescue failed:',
              String(error.message||error).slice(0,200));
          }
        }
      }
      // Discover further places ONLY when the current queue has been used,
      // never blindly stop after 5 or 10 POIs. Keep discoveries durable.
      if(!lockedCohort&&i===pool.candidates.length-1&&queue.discovery_status!=='exhausted'&&
         completionBudget.mayBeginNewCard(core.leftUsd(workdir))){
        let found;
        try{
          found=await discoverFn(area,{known:pool.candidates,
            round:(queue.expansion_rounds||0)+1});
          if(!Array.isArray(found))throw Error('Discovery must return candidate array');
          const expanded=assemblePool(workdir,pool,found);
          queue.expansion_rounds=(queue.expansion_rounds||0)+1;
          if(expanded.candidates.length>pool.candidates.length){
            queue.candidates=expanded.candidates;
            queue.last_expansion_added=expanded.candidates.length-pool.candidates.length;
            queue.discovery_status='available';
            queue.updated_at=new Date().toISOString();
            sourceStatus='available';
            atomic(queueFile,queue);
            pool={...pool,candidates:queue.candidates};
            console.log('New free candidate leads added:',queue.last_expansion_added);
          }else{
            queue.last_expansion_added=0;
            queue.discovery_version='multi_source_v2';
            queue.discovery_status='exhausted';
            sourceStatus='exhausted';
            atomic(queueFile,queue);
          }
        }catch(error){
          sourceStatus='unavailable';
          queue.discovery_status='unavailable';
          queue.last_discovery_error=String(error.message||error).slice(0,180);
          queue.updated_at=new Date().toISOString();
          atomic(queueFile,queue);
          console.warn('Temporary free discovery failure; safe to resume:',queue.last_discovery_error);
        }
      }
      }catch(error){
        if(/Historical candidate checkpoint order mismatch|Place directory belongs to different candidate|Candidate queue belongs to another experiment|invalid immutable|FINANCIAL_STATE_UNSAFE/iu
          .test(String(error?.message||error)))
          throw error; // Never reinterpret paid-slot or campaign-identity tampering.
        // Every card's incidental network/JSON/quality error is isolated.
        // A damaged financial ledger or a still-reserved provider charge is
        // NOT isolated: pause before a further paid card can start.
        continuity.ensureFinanciallySettled(workdir);
        const p=pool.candidates[i],dir=path.join(workdir,'places',
          String(i+1).padStart(3,'0'));
        continuity.isolatedPlaceFailure(workdir,p,i,error);
        const messages=[];
        const saved=continuity.safeOptionalDocument(
          path.join(dir,'place-result.json'),null,messages,{
            validate:x=>x&&x.place_ref===p.candidate_ref});
        const row=items[i]||saved||{name:p.name,place_ref:p.candidate_ref,
          publication_allowed:false,status:'technical_retryable_nonfinancial'};
        if(independent){
          row.completion_last_error=String(error?.message||error).slice(0,240);
          row.status='technical_retryable_nonfinancial';
          row.publication_allowed=false;
          // Do not overwrite an unreadable original checkpoint.
          if(!items[i]&&!saved)row.initial_research_retry_required=true;
          if(!messages.length)atomic(path.join(dir,'place-result.json'),row);
          else row.unreadable_original_checkpoint_preserved=true;
        }
        if(items.length===i)items.push(row);
        else items[i]=row;
        if(!evidence[i]||independent)evidence[i]={automatic_card_ready:false,
          blockers:['isolated_technical_error_requires_reinspection'],
          proof_digest:null};
        if(seed.strategy_based_research===true&&!row.unreadable_original_checkpoint_preserved)
          await require('./lib/route-luna-draft-staging.cjs').saveDraft(workdir,p,i,row);
        const progress=stateFor(workdir,pool,items,sourceStatus,evidence,goal);
        atomic(path.join(workdir,'luna-dynamic-progress.json'),progress);
        atomic(path.join(workdir,'route-ready-cards.json'),
          exporter.readyExport(pool,items,evidence,{goal}));
        console.warn('Independent place preserved; next place continues:',
          p.name,String(error.message||error).slice(0,200));
      }
    }
    // A near-complete existing card may use the safe remaining allowance
    // even when a wholly NEW card no longer fits. This cannot consume
    // another card's reserve because we have ALREADY declined to start it.
    if(!lockedCohort&&stoppedBeforeNewCardForBudget&&items.length>0&&
       core.leftUsd(workdir)>=0.006){
      const skip=new Set();
      for(let k=0;k<items.length;k++){
        const st=optional(path.join(workdir,'places',
          String(k+1).padStart(3,'0'),'luna-completion-state.json'),{});
        if(seed.strategy_based_research===true?!completion.rescueEligible(path.join(workdir,'places',String(k+1).padStart(3,'0')),pool.candidates[k],items[k],st,{remainingUsd:core.leftUsd(workdir)}):((st.rescue_attempts||0)>=1||st.status==='machine_evidence_ready'))
          skip.add(k);
      }
      const plan=efficiency.rescuePlan(items,evidence,{
        remainingUsd:core.leftUsd(workdir),unstartedCandidates:0,skip});
      atomic(path.join(workdir,'luna-final-small-budget-rescue.json'),plan);
      const best=plan.decision==='bounded_rescue_possible'?
        priority.promisingIncomplete(items,evidence,{skip})[0]:null;
      if(best){
        const start=core.heldUsd(workdir),allowance=plan.maximum_extra_rescue_usd;
        const rescueLeft=()=>Math.max(0,Math.min(core.leftUsd(workdir),
          Number((allowance-(core.heldUsd(workdir)-start)).toFixed(6))));
        const pay=async(root,dir,stage,call)=>{
          if(!completionBudget.fitsOrReuse(rescueLeft(),call,dir))
            return {status:'rescue_allowance_exhausted'};
          return core.charged(root,dir,stage,call);
        };
        try{
          items[best.i]=await completionFn(workdir,pool,pool.candidates[best.i],
            best.i,items[best.i],{rescue:true,budget:rescueLeft,
              charge:pay,makeVisualCall:core.visualCallFor(seed)});
          continuity.ensureFinanciallySettled(workdir);
          const dir=path.join(workdir,'places',String(best.i+1).padStart(3,'0'));
          const media=optional(path.join(dir,'media-batch-01.json'),null)?.reports?.[0];
          const ctx=completion.sourceReport(dir,pool.candidates[best.i]);
          const extra=optional(path.join(dir,'luna-extra-sources.json'),{rounds:[]});
          evidence[best.i]=proof.inspect(items[best.i],media,{
            site:pool.candidates[best.i],evidence:sourceAi.collectEvidence(ctx),
            sources:ctx.sources,sourceSearch:{rounds:new Set(
              (extra.rounds||[]).filter(x=>x.search_response_id).map(x=>x.round)).size}});
        }catch(error){
          continuity.ensureFinanciallySettled(workdir);
          continuity.isolatedPlaceFailure(workdir,pool.candidates[best.i],best.i,error);
        }
      }
    }
    // Once ALL five have had an initial chance, spend remaining funds only
    // among those SAME five. An attempted site may continue its saved
    // research without ever triggering a replacement candidate search.
    // Every paid call still uses the immutable shared EUR 1 ledger.
    if(!coordinated&&lockedCohort&&items.length===pool.candidates.length&&core.leftUsd(workdir)>0.001&&
       timeBudget.mayBeginPaid()){
      const deepSummary={schema:1,cohort_size:items.length,attempts:[],
        no_replacements:true,publication_allowed:false};
      const attemptedInputs=new Set();
      let anotherSweep;
      do{
      anotherSweep=false;
      for(let k=0;k<items.length&&timeBudget.mayBeginPaid();k++){
        if(core.leftUsd(workdir)<=0.001)break;
        if(evidence[k]?.automatic_card_ready||independent&&(items[k].not_started||seed.continuation_v2!==true&&(items[k].initial_research_retry_required||items[k].status==='technical_error')||items[k].unreadable_original_checkpoint_preserved))continue;
        const later=Array.from({length:items.length-k-1},(_,n)=>k+n+1)
          .filter(j=>!evidence[j]?.automatic_card_ready).length;
        // Reserve editorial work only for evidence-ready, unfinished cards.
        // There is no reason to hold a quality budget if no such card exists.
        const pendingQuality=items.filter((row,j)=>evidence[j]?.automatic_card_ready&&
          !qualityPass.editorialApproved(row)).length;
        const hold=seed.independent_place_budget===true?0:completionBudget.pendingReserve(core.leftUsd(workdir),later+pendingQuality,
          {ceiling:0.035});
        const deepDir=path.join(workdir,'places',String(k+1).padStart(3,'0'));
        const deepLeft=()=>Math.min(core.placeLeftUsd(workdir,deepDir),completionBudget.remainingAfterHold(core.leftUsd(workdir),hold));
        if(deepLeft()<=0.001)continue;
        let keyForSweep=null;
        if(seed.strategy_based_research===true){
          try{
          const state=optional(path.join(deepDir,'luna-completion-state.json'),{});
          if(!completion.rescueEligible(deepDir,pool.candidates[k],items[k],state,{remainingUsd:deepLeft()}))continue;
          const key=JSON.stringify([k,completion.workInputSignature(deepDir,pool.candidates[k],items[k]),state.status,...(seed.continuation_v2===true?[deepLeft()]:[])]);
          if(attemptedInputs.has(key))continue;
          attemptedInputs.add(key);keyForSweep=key;
          }catch(error){continuity.ensureFinanciallySettled(workdir);continuity.isolatedPlaceFailure(workdir,pool.candidates[k],k,error);continue;}
        }
        const pay=async(root,dir,kind,call)=>{
          if(!completionBudget.fitsOrReuse(deepLeft(),call,dir))
            return {status:'reserved_for_other_fixed_places_or_final_quality'};
          return core.charged(root,dir,kind,call);
        };
        const previous=core.heldUsd(workdir);
        try{
          items[k]=await completionFn(workdir,pool,pool.candidates[k],k,items[k],{
            rescue:true,budget:deepLeft,charge:pay,makeVisualCall:core.visualCallFor(seed)});
          continuity.ensureFinanciallySettled(workdir);
          const dir=path.join(workdir,'places',String(k+1).padStart(3,'0'));
          const media=optional(path.join(dir,'media-batch-01.json'),null)?.reports?.[0];
          const sourceContext=completion.sourceReport(dir,pool.candidates[k]);
          const extra=optional(path.join(dir,'luna-extra-sources.json'),{rounds:[]});
          evidence[k]=proof.inspect(items[k],media,{
            evidence:sourceAi.collectEvidence(sourceContext),
            site:pool.candidates[k],sources:sourceContext.sources,
            sourceSearch:{rounds:new Set((extra.rounds||[])
              .filter(x=>x.search_response_id).map(x=>x.round)).size}});
          if(seed.strategy_based_research===true){
            const after=optional(path.join(dir,'luna-completion-state.json'),{});
            const nextKey=JSON.stringify([k,completion.workInputSignature(dir,pool.candidates[k],items[k]),after.status,...(seed.continuation_v2===true?[deepLeft()]:[])]);
            anotherSweep=anotherSweep||nextKey!==keyForSweep;
            if(independent&&items[k].status!=='completion_error_recoverable'&&items[k].status!=='technical_retryable_nonfinancial'&&items[k].status!=='technical_error')fs.rmSync(path.join(dir,'luna-isolated-place-error.json'),{force:true});
          }
          if(released(k))anotherSweep=true;
          if(sharedResources)lastResourceAttempt.set(k+1,deepLeft());
          deepSummary.attempts.push({place_ref:pool.candidates[k].candidate_ref,
            ready:evidence[k].automatic_card_ready,
            additional_eur:Number(((core.heldUsd(workdir)-previous)*1.2).toFixed(6))});
          atomic(path.join(workdir,'luna-dynamic-progress.json'),
            stateFor(workdir,pool,items,sourceStatus,evidence,goal));
        }catch(error){
          if(/FINANCIAL_STATE_UNSAFE|Historical candidate checkpoint|Place directory belongs to different candidate|invalid immutable|Candidate queue belongs to another experiment/iu.test(String(error.message||error)))throw error;
          continuity.ensureFinanciallySettled(workdir);
          if(independent){
            continuity.isolatedPlaceFailure(workdir,pool.candidates[k],k,error);
            items[k].completion_last_error=String(error.message||error).slice(0,240);
            atomic(path.join(deepDir,'place-result.json'),items[k]);
          }
          deepSummary.attempts.push({place_ref:pool.candidates[k].candidate_ref,
            status:'checkpoint_preserved',error:String(error.message||error).slice(0,180)});
        }
      }
      }while(seed.strategy_based_research===true&&anotherSweep&&core.leftUsd(workdir)>0.001&&timeBudget.mayBeginPaid());
      atomic(path.join(workdir,'luna-fixed-five-deep-sweep.json'),deepSummary);
    }
    const beforeFinalQuality=sharedResources?resources.snapshot(workdir):null;
    let final=stateFor(workdir,pool,items,sourceStatus,evidence,goal);
    // PHASE TWO: the minimum five unique cards is the starting point for
    // an independently audited quality pass, not the final product verdict.
    // All costs stay in the SAME charge ledger and the proportionate research cap.
    // A card with independently verified minimum evidence should receive
    // its own quality pass; other unfinished venues must not block it.
    if(!coordinated&&final.counts.ready>0&&timeBudget.mayBeginPaid()){
      try{
        const quality=await qualityPass.run(workdir,pool,items,evidence,{goal,
          charge:core.charged,remaining:()=>core.leftUsd(workdir),
          allowPartial:true,finalFixedCohort:lockedCohort&&items.length===pool.candidates.length});
        continuity.ensureFinanciallySettled(workdir);
        final=stateFor(workdir,pool,items,sourceStatus,evidence,goal);
        final.quality_phase=quality;
        // One final bounded PREMIUM editorial repair sweep. This is not a
        // new discovery/search: the four already image-ready places have
        // precedence over new names when they failed only an audited draft.
        // Existing per-place charge fingerprints and the remaining-budget
        // reserve remain authoritative. At most one extra sweep per run.
        const retryable=items.map((row,i)=>({row,i}))
          .filter(({row,i})=>evidence[i]?.automatic_card_ready===true&&
            row?.quality_enrichment?.audit&&
            // The information-only reviewer already supplied its own ONE
            // precise, bounded source-feedback path. Do not enqueue a
            // second generic prose repair after a failed information search.
            row.quality_enrichment.audit.decision!=='needs_more_information'&&
            !qualityPass.editorialApproved(row)&&
            qualityPass.canRepairCopy(row,evidence[i]))
          .map(({i})=>i);
        const reserveForNew=lockedCohort&&items.length===pool.candidates.length?0:
          Math.max(0,goal-final.counts.ready)*completionBudget.MIN_NEW_CARD_RESERVE_USD;
        atomic(path.join(workdir,'luna-final-editorial-repair-plan.json'),{
          schema:1,eligible_indices:retryable,
          remaining_usd:core.leftUsd(workdir),
          reserve_for_unfinished_new_card_usd:reserveForNew,
          max_additional_sweep_rounds:1,
          paid_revisions_per_card_capped_at:seed.strategy_based_research===true?null:2,
          distinct_repair_diagnosis_required:seed.strategy_based_research===true,
          eligible_repair_types:retryable.map(i=>({
            place_ref:pool.candidates[i].candidate_ref,
            next_safe_action:nextSafeAction.decide(pool.candidates[i],items[i],evidence[i],
              {fixedFive:pool.fixed_five_deep_research===true})})),
          existing_paid_checkpoint_and_ledgers_reused:true,
          no_extra_discovery_or_autonomous_paid_request:true,
          publication_allowed:false});
        if(retryable.length&&core.leftUsd(workdir)>reserveForNew+(seed.independent_place_budget===true?0.001:0.008)){
          try{
            const repaired=await qualityPass.run(workdir,pool,items,evidence,{
              goal,charge:core.charged,
              remaining:()=>core.leftUsd(workdir),
              allowPartial:true,onlyIndices:retryable,finalFixedCohort:lockedCohort&&items.length===pool.candidates.length});
            continuity.ensureFinanciallySettled(workdir);
            final=stateFor(workdir,pool,items,sourceStatus,evidence,goal);
            final.second_editorial_sweep=repaired;
            final.quality_phase=quality;
          }catch(error){
            continuity.ensureFinanciallySettled(workdir);
            final.second_editorial_sweep={status:'preserved_for_resume',
              error:String(error?.message||error).slice(0,200)};
          }
        }
        if(final.counts.premium_ready>=goal)
          final.stop_reason=quality.quality_pass_done?
            'premium_goal_achieved':'premium_count_met_final_audit_check_pending';
        else if(final.counts.ready>=goal)
          final.stop_reason='machine_minimum_met_premium_quality_gap';
        else final.quality_enrichment_partial=true;
      }catch(error){
        if(/FINANCIAL_STATE_UNSAFE/u.test(String(error.message||error)))throw error;
        continuity.ensureFinanciallySettled(workdir);
        final.quality_phase={status:'quality_pass_error_preserved',
          error:String(error.message||error).slice(0,250)};
        final.stop_reason='minimum_met_quality_enrichment_failed';
      }
    }
    if(sharedResources&&!coordinated){
      // A late Premium approval may release funds after the existing deep
      // sweep. Revisit only a card with a genuinely enlarged allowance;
      // existing completion and quality modules remain the sole workers.
      for(let i=0;i<items.length;i++)released(i);
      const previous=new Map(beforeFinalQuality.cards.filter(c=>c.package_id===beforeFinalQuality.package_id).map(c=>[c.index,Math.min(c.available_usd,lastResourceAttempt.get(c.index)??c.available_usd)]));
      const attempts=[];
      let changed=true;
      while(changed&&timeBudget.mayBeginPaid()){
        changed=false;
        for(let i=0;i<items.length&&timeBudget.mayBeginPaid();i++){
          const p=pool.candidates[i],dir=path.join(workdir,'places',String(i+1).padStart(3,'0'));
          const allowance=siteAllowance(i),available=allowance.left();
          if(available<=Math.max(.001,previous.get(i+1)||0)+1e-9)continue;
          previous.set(i+1,available);
          if(publicationReady(items[i],evidence[i])&&qualityPass.editorialApproved(items[i],evidence[i]))continue;
          if(items[i]?.unreadable_original_checkpoint_preserved)continue;
          try{
            let row=items[i];
            if(row?.not_started||row?.initial_research_retry_required){
              row=await researchFn(workdir,pool,p,i,{charge:allowance.charge,remaining:allowance.left});
              items[i]=row;
            }
            const state=optional(path.join(dir,'luna-completion-state.json'),{});
            if(!publicationReady(row,evidence[i])&&completion.rescueEligible(dir,p,row,state,{remainingUsd:available}))
              items[i]=row=await completionFn(workdir,pool,p,i,row,{rescue:true,budget:allowance.left,charge:allowance.charge,makeVisualCall:core.visualCallFor(seed)});
            continuity.ensureFinanciallySettled(workdir);
            const media=optional(path.join(dir,'media-batch-01.json'),null)?.reports?.[0]||null;
            const sourceContext=completion.sourceReport(dir,p),extra=optional(path.join(dir,'luna-extra-sources.json'),{rounds:[]});
            evidence[i]=proof.inspect(row,media,{evidence:sourceAi.collectEvidence(sourceContext),site:p,sources:sourceContext.sources,
              sourceSearch:{rounds:new Set((extra.rounds||[]).filter(x=>x.search_response_id).map(x=>x.round)).size}});
            if(publicationReady(row,evidence[i])&&!qualityPass.editorialApproved(row,evidence[i]))
              await qualityPass.run(workdir,pool,items,evidence,{goal,charge:allowance.charge,remaining:allowance.left,allowPartial:true,onlyIndices:[i]});
            continuity.ensureFinanciallySettled(workdir);
            previous.set(i+1,allowance.left());
            if(released(i))changed=true;
            attempts.push({candidate_ref:p.candidate_ref,allowance_before_usd:available,allowance_after_usd:allowance.left(),publication_allowed:false});
          }catch(error){
            if(/FINANCIAL_STATE_UNSAFE|Historical candidate checkpoint|Place directory belongs to different candidate|invalid immutable|Candidate queue belongs to another experiment/iu.test(String(error.message||error)))throw error;
            continuity.ensureFinanciallySettled(workdir);continuity.isolatedPlaceFailure(workdir,p,i,error);
            attempts.push({candidate_ref:p.candidate_ref,error:String(error.message||error).slice(0,240),publication_allowed:false});
          }
        }
      }
      const phases={quality_phase:final.quality_phase,second_editorial_sweep:final.second_editorial_sweep};
      final={...stateFor(workdir,pool,items,sourceStatus,evidence,goal),...phases,
        resource_pool:resources.snapshot(workdir),resource_transfer_attempts:attempts};
    }
    if(coordinated){
      const coordinatorExecution=coordinatorEnabled?require('./lib/route-luna-coordinator-execution.cjs'):null;
      const profiled=require('./lib/route-luna-site-policy.cjs').visitorProfileEnabled(seed);
      function describeWork(i){
        if(parked(i))return {candidate_ref:pool.candidates[i].candidate_ref,remaining_usd:0,actions:[],key:'parked',reason:'parked_dossier_preserved'};
        if(adaptiveState&&items[i]?.not_started&&adaptiveState.view.entries[i].origin==='reserve'&&adaptiveRuntime.prepare(workdir,adaptiveState,adaptiveState.view.entries[i]).status==='reserve_preflight_changed_preserved')return {candidate_ref:pool.candidates[i].candidate_ref,remaining_usd:0,actions:[],key:'reserve_preflight_changed',reason:'reserve_preflight_changed_preserved'};
        const p=pool.candidates[i],row=items[i],dir=path.join(workdir,'places',String(i+1).padStart(3,'0'));
        const remaining=siteAllowance(i).left();
        try{
          const state=optional(path.join(dir,'luna-completion-state.json'),{});
          const d=coordination.inspect(workdir,dir,p,profiled&&row?.not_started?{...row,visitor_profile_policy:seed.visitor_profile_policy}:row,evidence[i],state,remaining);
          if(row?.unreadable_original_checkpoint_preserved)d.actions=[];
          let coordinatorDecision=null;
          if(coordinatorExecution&&!d.coordinator_pending&&!row?.not_started&&!row?.unreadable_original_checkpoint_preserved){
            const bound=require('./lib/route-luna-coordinator-finance.cjs').scope(workdir,i,p);
            const cd=coordinatorExecution.describe(bound,row,evidence[i]);
            coordinatorDecision={decision:cd.decision,reason:cd.reason,authorization_status:cd.authorization_status,key:cd.key};
            if(profiled&&cd.decision==='ordinary_work'&&cd.selected_action){d.next_research_action=cd.selected_action;d.preferred_channel=cd.selected_action.channel;}
            else if(profiled&&d.next_research_action&&cd.observed_action_keys?.includes(d.next_research_action.action_key)){
              d.next_research_action=null;
              // Do not fall back to the just-observed action if no other
              // typed work is selected. Preserve generic unresolved work.
              if(!d.research_potential.actions.some(a=>a.availability==='specific_gap_unresolved'))d.actions=[];
            }
            if(cd.decision==='propose_planning'&&cd.authorization_status==='fits_original_authorization')d.actions=['coordinator_plan'];
            if(cd.decision==='already_released'){d.actions=[];if(profiled)d.next_research_action=null;}
          }
          if(profiled&&d.research_potential&&!d.coordinator_pending&&!d.actions.includes('coordinator_plan')&&!d.next_research_action&&
             ['deferred_budget','billing_reconciliation','deferred_time'].includes(d.research_potential.execution_state))d.actions=[];
          return {...d,coordinator_decision:coordinatorDecision,candidate_ref:p.candidate_ref,remaining_usd:remaining,
            key:d.coordinator_pending?d.coordinator_pending.key:coordination.fingerprint(dir,p,row?.not_started?null:row,evidence[i],state,0,profiled?{coordinator:coordinatorDecision?.key||null,availability:d.research_availability_revision||null,action:d.next_research_action?.action_key||null}:coordinatorDecision?.key||{}),
            deferred_status:state.status,channel_deferrals:state.e1_channel_deferrals};
        }catch(error){
          if(/FINANCIAL_STATE_UNSAFE/u.test(String(error?.message||error)))throw error;
          continuity.ensureFinanciallySettled(workdir);
          const marker=continuity.isolatedPlaceFailure(workdir,p,i,error);
          return {candidate_ref:p.candidate_ref,remaining_usd:remaining,actions:[],key:'unreadable',error:marker.problem};
        }
      }
      const replayOnly=()=>items.some((_,i)=>!parked(i)&&['settle_plan_receipt','close_plan'].includes(require('./lib/route-luna-coordinator-e1.cjs').fromCampaign(workdir,path.join(workdir,'places',String(i+1).padStart(3,'0')),pool.candidates[i])?.phase));
      const adaptiveScouted=new Set(),adaptiveTransitions=[];
      const attempts=await coordination.sweep(items.length,{describe:describeWork,...(adaptive?{isActive:i=>!parked(i),boundary:async()=>{
        // L21.5b: idle places get no worker step; release/classify them here
        // so a proven exhaustion can reach the L20.10 exchange in this run.
        if(profiled)for(let i=0;i<items.length;i++)if(!parked(i)&&items[i]&&!items[i].not_started)released(i);
        const result=await adaptiveRuntime.boundary(workdir,{signature,items,proofs:evidence,traces:chargeTrace,scouted:adaptiveScouted,allowFreeScout:true});
        adaptiveTransitions.push(result);adaptiveState=adaptiveRuntime.cohort(workdir);pool=adaptiveState.pool;
        return result;
      }}:{}),...(early?{priority:i=>{const dir=path.join(workdir,'places',String(i+1).padStart(3,'0'));const d=describeWork(i);return profiled&&d.next_research_action?d.next_research_action.priority:d.preferred_channel?coordination.channelPriority(d.preferred_channel):improvements.priority(items[i],evidence[i],optional(path.join(dir,'luna-completion-state.json'),{}));}}:{}),mayContinue:()=>timeBudget.mayBeginPaid()||replayOnly(),
        work:async(i,before)=>{
          const p=pool.candidates[i],dir=path.join(workdir,'places',String(i+1).padStart(3,'0')),allowance=siteAllowance(i);
          const traceStart=chargeTrace[i].length;
          try{
            if(!timeBudget.mayBeginPaid()&&!['settle_plan_receipt','close_plan'].includes(before.coordinator_pending?.phase))return {status:'time_deferred',requests:[]};
            if(coordinatorExecution&&(before.coordinator_pending||before.actions.includes('coordinator_plan'))){
              const bound=require('./lib/route-luna-coordinator-finance.cjs').scope(workdir,i,p);
              const result=await coordinatorExecution.step(bound,items[i],evidence[i],{rows:items,proofs:evidence,pool});
              if(result.checked)evidence[i]=result.checked;
              const didRelease=released(i);
              atomic(path.join(workdir,'luna-dynamic-progress.json'),stateFor(workdir,pool,items,sourceStatus,evidence,goal));
              return {status:result.status,released:didRelease,local_metadata_added:result.added||0,requests:result.requests||[]};
            }
            const bound=coordinatorExecution&&!items[i]?.not_started?require('./lib/route-luna-coordinator-finance.cjs').scope(workdir,i,p):null;
            const beforeHost=bound?coordinatorExecution.currentHost(bound,items[i],evidence[i]):null;
            let row=items[i];
            if(row?.not_started||row?.initial_research_retry_required||row?.status==='technical_error'){
              if(!row?.not_started||allowance.left()>0.001||fs.existsSync(path.join(dir,'paid-calls.json'))||fs.existsSync(path.join(dir,'ai-ledger-01.json'))){
                row=await researchFn(workdir,pool,p,i,{charge:allowance.charge,remaining:allowance.left});
                if(row.status!=='technical_error'){delete row.initial_research_retry_required;delete row.error;}
                items[i]=row;
              }
            }
            if(!row||row.not_started)return {status:'no_fundable_initial_action'};
            if(!publicationReady(row,evidence[i])||before.actions.includes('optional_gallery_research')&&(!before.preferred_channel||['gallery_local','gallery_optional'].includes(before.preferred_channel))||before.receipt_work?.some(x=>['source_receipt_or_unstarted_intent','visual_receipt','photo_receipt'].includes(x)))
              items[i]=row=await completionFn(workdir,pool,p,i,row,{rescue:true,budget:allowance.left,charge:allowance.charge,makeVisualCall:core.visualCallFor(seed),preferredChannel:before.preferred_channel,galleryLocalOnly:before.preferred_channel==='gallery_local'&&!before.editorial_approved||before.preferred_channel==='receipt',receiptOnly:before.preferred_channel==='receipt'});
            continuity.ensureFinanciallySettled(workdir);
            const media=optional(path.join(dir,'media-batch-01.json'),null)?.reports?.[0]||null;
            const sourceContext=completion.sourceReport(dir,p),extra=optional(path.join(dir,'luna-extra-sources.json'),{rounds:[]});
            evidence[i]=proof.inspect(row,media,{evidence:sourceAi.collectEvidence(sourceContext),site:p,sources:sourceContext.sources,
              sourceSearch:{rounds:new Set((extra.rounds||[]).filter(x=>x.search_response_id).map(x=>x.round)).size}});
            const remainingGallery=adaptiveImages.requirementsEnabled(row)&&completion.galleryOpportunity(workdir,dir,p,row,evidence[i],optional(path.join(dir,'luna-completion-state.json'),{}),allowance.left());
            if(publicationReady(row,evidence[i])&&(!remainingGallery||adaptiveImages.requirementsEnabled(row)&&['quality','gallery_local','receipt'].includes(before.preferred_channel))&&!qualityPass.editorialApproved(row,evidence[i]))
              await qualityPass.run(workdir,pool,items,evidence,{goal,charge:allowance.charge,remaining:allowance.left,allowPartial:true,onlyIndices:[i],onRefusal:entry=>chargeTrace[i].push(entry)});
            continuity.ensureFinanciallySettled(workdir);
            if(!['technical_error','technical_retryable_nonfinancial','completion_error_recoverable'].includes(row.status))
              fs.rmSync(path.join(dir,'luna-isolated-place-error.json'),{force:true});
            if(beforeHost)coordinatorExecution.recordOrdinary(bound,beforeHost,coordinatorExecution.currentHost(bound,items[i],evidence[i]),chargeTrace[i].slice(traceStart),Boolean(row.completion_last_error||row.quality_pass_error));
            const didRelease=released(i);
            atomic(path.join(workdir,'luna-dynamic-progress.json'),stateFor(workdir,pool,items,sourceStatus,evidence,goal));
            return {status:'existing_workers_checked',released:didRelease,requests:chargeTrace[i].slice(traceStart)};
          }catch(error){
            if(/FINANCIAL_STATE_UNSAFE|Historical candidate checkpoint|Place directory belongs to different candidate|invalid immutable|Candidate queue belongs to another experiment/iu.test(String(error.message||error)))throw error;
            continuity.ensureFinanciallySettled(workdir);continuity.isolatedPlaceFailure(workdir,p,i,error);
            return {status:'technical_retryable',error:String(error.message||error).slice(0,240),requests:chargeTrace[i].slice(traceStart)};
          }
        }});
      // L21.8: final counts, export and report read the same CURRENT
      // persisted evidence as the adaptive audit (no stale in-memory proof).
      if(profiled)for(let i=0;i<items.length;i++){
        if(parked(i)||!items[i]||items[i].not_started)continue;
        const current=require('./lib/route-luna-replacement-recommendation.cjs').currentDossier(workdir,pool.candidates[i],i);
        if(current.proof)evidence[i]=current.proof;
      }
      const finalResources=profiled?resources.snapshot(workdir):null;
      const finalPremiumCount=profiled?unique.uniqueReady(pool,items,evidence,adaptive?(row,checked)=>Boolean(checked&&publicationReady(row,checked)):publicationReady).indices.filter(i=>qualityPass.editorialApproved(items[i],evidence[i])).length:0;
      const decisions=items.map((row,i)=>{
        const d=describeWork(i),ref=pool.candidates[i].candidate_ref;
        if(parked(i))return {...d,reason:'parked_dossier_preserved',refused_requests:[],publication_allowed:false};
        const refused=chargeTrace[i].filter(x=>require('./lib/route-luna-web-search-firewall.cjs').isPrechargeRefusal(x.status)&&x.status!=='time_budget_exhausted');
        const lastAttempt=attempts.filter(x=>x.candidate_ref===ref).at(-1);
        const budgetStatus=['deferred_budget','budget_unavailable','image_search_deferred_budget'].includes(d.deferred_status)||
          [row?.completion_last_status,row?.initial_fact_status,row?.quality_pass_status].some(s=>s!=='time_budget_exhausted'&&require('./lib/route-luna-web-search-firewall.cjs').isPrechargeRefusal(s))||
          qualityPass.canResumeInformationBudget(row?.quality_enrichment?.information_followup_state?.phase)&&row?.quality_enrichment?.information_followup_state?.phase!=='deferred_time';
        let reason=d.billing_blocked?'manual_reconciliation_required':d.coordinator_pending?'distinct_work_checkpoint_preserved':d.approved?'premium_complete':
          !timeBudget.mayBeginPaid()?'time_deferred':d.coordinator_decision?.decision==='deferred'?'budget_deferred':d.coordinator_decision?.decision==='propose_planning'?'distinct_work_checkpoint_preserved':d.error||d.technical_image_blocker||lastAttempt?.status==='technical_retryable'?'technical_retryable':
          budgetStatus||refused.length&&d.actions.length||d.remaining_usd<=.001&&d.actions.length?'budget_deferred':
          !d.actions.length?'no_new_permitted_action':
          'distinct_work_checkpoint_preserved';
        if(profiled){
          const p=pool.candidates[i],dir=path.join(workdir,'places',String(i+1).padStart(3,'0'));
          const state=optional(path.join(dir,'luna-completion-state.json'),{});
          // snapshot validates the existing resource release, including its
          // immutable candidate and monetary binding. A label alone is not exhaustion.
          const resourceCard=finalResources.cards.find(x=>x.package_id===finalResources.package_id&&x.index===i+1&&x.candidate_ref===ref);
          const certified=resourceCard?.released==='terminal_incomplete';
          const certificate=resourceCard?.released?optional(path.join(dir,resources.FILE),null):null;
          // Re-inspect released dossiers using the hypothetical allocation,
          // not the zero new-charge allowance or the cleared scheduling list.
          let diagnostic=d;
          if(resourceCard?.released&&!d.error){
            try{diagnostic=coordination.inspect(workdir,dir,p,row,evidence[i],state,resourceCard.available_usd);}
            catch(error){if(/FINANCIAL_STATE_UNSAFE/u.test(String(error?.message||error)))throw error;
              continuity.ensureFinanciallySettled(workdir);diagnostic={...d,error:'Released dossier inspection unavailable'};}
          }
          const potential=coordination.researchPotential(p,row,evidence[i],diagnostic,state,{remainingUsd:resourceCard?.released?resourceCard.available_usd:d.remaining_usd,
            timeExpired:!timeBudget.mayBeginPaid(),coordinatorDecision:d.coordinator_decision,
            terminalEvidence:certified&&certificate?{...certificate,validated_resource_release:true}:null,unreadable:Boolean(diagnostic.error||lastAttempt?.status==='technical_retryable')});
          d.research_potential=potential;
          try{d.state_assessment=require('./lib/route-luna-terminal-classification.cjs').assess(workdir,p,i,row,evidence[i],{potential,terminalEvidence:certified&&certificate?certificate:null});}
          catch(error){if(/FINANCIAL_STATE_UNSAFE/u.test(String(error?.message||error)))throw error;d.state_assessment={policy:'LUNA_TERMINAL_CLASSIFICATION_V1',category:'undetermined',blockers:['assessment_unavailable'],publication_allowed:false};}
          d.resource_status=resources.resourceDiagnosis(resourceCard,certificate,potential,evidence[i]);
          // The current potential already validates the exact certificate
          // signature; resource status separately explains a stale release.
          // This is a private advisory contract only. The frozen cohort,
          // resource release and scheduler are not changed by L20.2g.
          d.replacement_recommendation=require('./lib/route-luna-replacement-recommendation.cjs').fromCampaign(workdir,p,i,row,evidence[i],potential,{goal,premiumCount:finalPremiumCount});
          const execution=potential.execution_state;
          reason=execution==='billing_reconciliation'?'manual_reconciliation_required':potential.pending_checkpoint?'distinct_work_checkpoint_preserved':
            potential.editorial_approved?'premium_complete':execution==='deferred_time'?'time_deferred':execution==='deferred_budget'?'budget_deferred':
            execution==='technical_retryable'?'technical_retryable':potential.exhaustion_established?'no_new_permitted_action':
            execution==='specific_unresolved_gap'?'specific_unresolved_gap':'distinct_work_checkpoint_preserved';
        }
        return {...d,reason,refused_requests:refused,publication_allowed:false};
      });
      atomic(path.join(workdir,'luna-coordinated-continuation.json'),{schema:1,attempts,decisions,
        no_replacements:!adaptive,...(adaptive?{adaptive_transitions:adaptiveTransitions,registry_head_sha256:adaptiveState.view.head_sha256}:{}),publication_allowed:false});
      final={...stateFor(workdir,pool,items,sourceStatus,evidence,goal),
        resource_pool:resources.snapshot(workdir),coordinated_continuation:{attempts,decisions,...(adaptive?{adaptive_transitions:adaptiveTransitions,registry_head_sha256:adaptiveState.view.head_sha256}:{})}};
    }
    if(stoppedForTime||!timeBudget.mayBeginPaid()){
      final.stop_reason='five_place_time_budget_exhausted_research_saved';
      final.time_limit_reached_preserved=true;
    }
    if(seed.strategy_based_research===true&&seed.independent_place_budget===true){
      final.private_draft_storage=[];
      const ready=unique.uniqueReady(pool,items,evidence,adaptive?(row,checked)=>Boolean(checked&&publicationReady(row,checked)):publicationReady).indices;
      const approved=new Set(ready.filter(i=>qualityPass.editorialApproved(items[i],evidence[i])));
      const outcomes=[];
      for(let i=0;i<pool.candidates.length;i++){
        const p=pool.candidates[i],row=items[i]?.not_started?null:items[i],dir=path.join(workdir,'places',String(i+1).padStart(3,'0'));
        if(parked(i)){outcomes.push({place_ref:p.candidate_ref,outcome:'parked_dossier_preserved',publication_allowed:false});continue;}
        let state={},signature=null,canContinue=false,isolatedError=null,readError=null;
        const remainingUsd=core.placeLeftUsd(workdir,dir);
        try{
          state=optional(path.join(dir,'luna-completion-state.json'),{});
          isolatedError=optional(path.join(dir,'luna-isolated-place-error.json'),null)?.problem||null;
          if(row&&!approved.has(i)){
            signature=completion.workInputSignature(dir,p,row);
            canContinue=completion.rescueEligible(dir,p,row,state,{remainingUsd});
          }
        }catch(error){continuity.ensureFinanciallySettled(workdir);readError=String(error.message||error).slice(0,240);}
        const globalQualityError=final.quality_phase?.status==='quality_pass_error_preserved'?final.quality_phase.error:null;
        const outcome=cohortOutcome.describe(p,row,evidence[i],state,{approved:approved.has(i),remainingUsd,
          timeExpired:stoppedForTime||!timeBudget.mayBeginPaid(),canContinue,signature,isolatedError,readError,globalQualityError,
          coordinatedDecision:final.coordinated_continuation?.decisions[i]});
        outcomes.push(outcome);
        if(row&&!row.unreadable_original_checkpoint_preserved){
          row.research_outcome=outcome;row.publication_allowed=false;
          atomic(path.join(dir,'place-result.json'),row);
          if(!approved.has(i)){
            const staged=await require('./lib/route-luna-draft-staging.cjs').saveDraft(workdir,p,i,row);
            final.private_draft_storage.push({place_ref:p.candidate_ref,...staged});
          }
        }
      }
      Object.assign(final,cohortOutcome.summarize(adaptive?outcomes.filter((_,i)=>!parked(i)):outcomes,goal,require('./lib/route-luna-site-policy.cjs').visitorProfileEnabled(seed)?{premiumApprovedCount:approved.size}:{}));
      final.counts.premium_ready=approved.size;
      final.counts.machine_ready_pending_editorial_audit=final.counts.ready-approved.size;
      final.cohort_outcomes=outcomes;
      final.places=final.places.map(x=>({...x,research_outcome:outcomes.find(y=>y.place_ref===x.place_ref)}));
      final.candidate_pool_exhausted_only=false;
      // L30.4: concrete stop reason for new (open-evidence) campaigns.
      if(require('./lib/route-luna-coordinator-mode.cjs').openEvidence(require('./lib/route-luna-budget-policy.cjs').readCampaignBudget(workdir))){
        try{final.stop_diagnosis=require('./lib/route-luna-stop-diagnosis.cjs').diagnose(workdir,final);}
        catch(error){if(/FINANCIAL_STATE_UNSAFE/u.test(String(error?.message)))throw error;final.stop_diagnosis={policy:'LUNA_L30_STOP_DIAGNOSIS_V1',primary_reason:'diagnosis_unavailable',error:String(error?.message||error).slice(0,160)};}
      }
    }else if(seed.strategy_based_research===true){
      final.private_draft_storage=[];
      final.resume_actions=[];
      for(let i=0;i<pool.candidates.length;i++){
        const row=items[i],dir=path.join(workdir,'places',String(i+1).padStart(3,'0'));
        const state=optional(path.join(dir,'luna-completion-state.json'),{});
        if(!row||row.status==='completion_error_recoverable'||row.status==='technical_retryable_nonfinancial'||state.status==='deferred_time'){
          let signature=null;
          try{if(row)signature=completion.workInputSignature(dir,pool.candidates[i],row);}
          catch(error){continuity.ensureFinanciallySettled(workdir);continuity.isolatedPlaceFailure(workdir,pool.candidates[i],i,error);}
          final.resume_actions.push({place_ref:pool.candidates[i].candidate_ref,
            reason:!row?'unstarted':state.status==='deferred_time'?'time_deferred':'technical_retryable',
            evidence_signature:signature,
            error:row?.completion_last_error||row?.error||null});
        }
      }
      for(let i=0;i<items.length;i++)if(!qualityPass.editorialApproved(items[i],evidence[i])){
        const staged=await require('./lib/route-luna-draft-staging.cjs').saveDraft(workdir,pool.candidates[i],i,items[i]);
        final.private_draft_storage.push({place_ref:items[i].place_ref,...staged});
      }
    }
    if(seed.independent_place_budget===true&&seed.strategy_based_research!==true){
      final.eligible_goal=pool.candidates.length;final.requested_goal=goal;
      if(!stoppedForTime&&timeBudget.mayBeginPaid()&&final.counts.premium_ready>=pool.candidates.length)
        final.stop_reason=pool.candidates.length===goal?'premium_goal_achieved':'eligible_partial_goal_achieved';
    }
    if(fixedFive&&timeBudget.readFixedClock(workdir))final.time_budget=timeBudget.fixedReport(workdir);
    atomic(path.join(workdir,'luna-dynamic-progress.json'),final);
    atomic(path.join(workdir,'route-ready-cards.json'),exporter.readyExport(pool,items,evidence,{goal}));
    // Only after all rescue/Premium sweeps and durable result/draft saves.
    // A paused, technical, budget-deferred or unsettled place stays intact.
    if(seed.strategy_based_research===true){
      const journal=require('./lib/route-luna-place-search-memory.cjs');
      const terminal=new Set(['image_strategies_exhausted','coordinator_scope_exhausted_without_gain','image_rescue_not_justified_or_exhausted',
        'source_strategies_exhausted_after_no_new_relevant_evidence','source_strategies_exhausted_or_no_specific_gap']);
      final.search_memory_cleanup=[];
      for(let i=0;i<items.length;i++){
        if(parked(i))continue;
        const row=items[i],p=pool.candidates[i],dir=path.join(workdir,'places',String(i+1).padStart(3,'0'));
        try{
          const state=optional(path.join(dir,'luna-completion-state.json'),{});
          if(final.resume_actions?.some(x=>x.place_ref===p.candidate_ref))continue;
          const approved=final.cohort_outcomes?final.cohort_outcomes[i]?.outcome==='premium_complete':
            evidence[i]?.automatic_card_ready===true&&qualityPass.editorialApproved(row,evidence[i]);
          if(!approved&&(final.cohort_outcomes?final.cohort_outcomes[i]?.outcome!=='terminal_incomplete':!terminal.has(state.status)))continue;
          const staged=final.private_draft_storage?.find(x=>x.place_ref===p.candidate_ref);
          const outbox=optional(path.join(dir,'luna-draft-staging-outbox.json'),null);
          const saved=staged?.status==='stored_private_staging'&&outbox?.status==='stored_private_staging'||
            outbox?.status==='pending_private_staging'&&outbox.payload?.candidate_ref===p.candidate_ref;
          if(!approved&&!saved)continue;
          if(require('./lib/route-luna-coordinator-e1.cjs').fromCampaign(workdir,dir,p))continue;
           final.search_memory_cleanup.push({place_ref:p.candidate_ref,...journal.terminalCleanup(workdir,p,i)});
        }catch(error){
          final.search_memory_cleanup.push({place_ref:p.candidate_ref,status:'cleanup_deferred_evidence_preserved',
            error:String(error.message||error).slice(0,160)});
        }
      }
      atomic(path.join(workdir,'luna-dynamic-progress.json'),final);
    }
    if(adaptive){
      final.adaptive_campaign_audit=require('./lib/route-luna-adaptive-report.cjs').write(workdir);
      final.evidence_consistency=require('./lib/route-luna-evidence-consistency.cjs').compare(final,final.adaptive_campaign_audit);
      atomic(path.join(workdir,'luna-dynamic-progress.json'),final);
    }
    return final;
  }catch(error){
    // An unsettled provider receipt is a financial pause, never a failed
    // attraction. Preserve the original exception; only local reporting.
    if(adaptive&&fs.existsSync(path.join(workdir,require('./lib/route-luna-replacement-transaction.cjs').FILE))){
      try{require('./lib/route-luna-adaptive-report.cjs').write(workdir);}catch(reportError){console.warn('Adaptive audit unavailable:',String(reportError.message||reportError).slice(0,180));}
    }
    throw error;
  }finally{
    if(proportionalClock){if(previousDeadline===undefined)delete process.env[timeBudget.ENV];else process.env[timeBudget.ENV]=previousDeadline;}
    unlock();
  }
}
async function main(argv){
  function arg(k){const i=argv.indexOf(k);if(i<0||!argv[i+1])throw Error('Missing '+k);return path.resolve(argv[i+1]);}
  const result=await run({poolFile:arg('--pool'),areaFile:arg('--area'),workdir:arg('--workdir')});
  console.log(JSON.stringify({final:result.stop_reason,counts:result.counts,
    spent_or_reserved_eur:result.costs_reserved_or_estimated_eur,
    remaining_eur:result.remaining_budget_eur}));
}
module.exports={run,main,discover,discoverWikipedia,fromWikipedia,readArea,fromOsm,assemblePool,
  publicationReady,stateFor,duplicate,queryFor};
if(require.main===module)main(process.argv.slice(2)).catch(e=>{
  console.error(e);process.exitCode=1;
});

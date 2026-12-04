'use strict';
// ROUTE. Independent offline editorial phase. No network, Supabase or publishing.
const crypto=require('node:crypto');
const {normalizeName,meters}=require('./route-discovery-engine.cjs');
const {matches,envelope}=require('./route-th-provinces.cjs');
const {checkedLinks}=require('./route-venue-links.cjs');

const STATES=['discovered','screened','research_in_progress','source_verified',
  'media_verified','editorial_approved','rejected'];
const FACT_KINDS=new Set(['identity','experience','access','opening_hours','event_date',
  'seasonality','safety','transport','visit_duration','price','booking','accessibility']);
const ALLOWED_LICENSES=new Set(['CC0-1.0','PDM-1.0','CC-BY-4.0','CC-BY-SA-4.0']);
const ACCESS_MODES=new Set(['gate','trailhead','dock','parking','public_access']);
const SCOPE_ID=/^[a-z0-9][a-z0-9-]{1,63}$/;
const dateMs=x=>{const n=Date.parse(x||'');return Number.isFinite(n)?n:null;};
const sha=x=>crypto.createHash('sha256').update(x).digest('hex');
function validDate(x,now=Date.now(),maxAgeDays=365){
  const n=dateMs(x);return n!==null&&n<=now&&n>=now-maxAgeDays*86400000;
}
function https(x){
  try{
    const u=new URL(String(x||''));
    return u.protocol==='https:'&&u.hostname.includes('.')&&!u.username&&!u.password&&
      (!u.port||u.port==='443')&&u.href.length<=2000;
  }catch{return false;}
}
function coords(lat,lon){
  return typeof lat==='number'&&typeof lon==='number'&&
    Number.isFinite(lat)&&Number.isFinite(lon)&&Math.abs(lat)<=85&&Math.abs(lon)<=180;
}
function areaSpec(a){
  if(!a||a.schema!==1||!SCOPE_ID.test(a.area_id||'')||
      !/^[A-Z]{2}$/.test(a.country_code||''))
    throw Error('Gebiet benötigt schema=1, stabile area_id und country_code.');
  const regions=a.province_ids;
  const geometry=a.geometry;
  if((!Array.isArray(regions)||regions.length===0)&&!geometry)
    throw Error('Gebiet braucht explizite province_ids oder GeoJSON-Geometrie.');
  if(regions&&(regions.length<1||regions.length>77||
      regions.some(x=>!/^TH-\d{2}$/.test(x))))
    throw Error('Ungültige province_ids (nur explizite GeoThai-TH-IDs unterstützt).');
  if(regions&&a.country_code!=='TH')throw Error('Provinz-IDs nur für Thailand.');
  if(geometry){
    if(!['Polygon','MultiPolygon'].includes(geometry.type)||!Array.isArray(geometry.coordinates))
      throw Error('Gebietsgeometrie muss GeoJSON Polygon/MultiPolygon sein.');
    envelope(geometry.coordinates);
  }
  const target=a.candidate_pool_target??100,editorial=a.editorial_target??30;
  if(!Number.isInteger(target)||target<1||target>1000||
    !Number.isInteger(editorial)||editorial<1||editorial>target)
    throw Error('Ungültige Zielgrößen; Ziel ist ein Richtwert, keine Quote.');
  return {schema:1,area_id:a.area_id,country_code:a.country_code,
    province_ids:regions?[...new Set(regions)].sort():null,geometry:geometry||null,
    candidate_pool_target:target,editorial_target:editorial};
}
function inArea(p,a){
  if(p.country_code!==a.country_code||!coords(p.latitude,p.longitude))return false;
  if(a.province_ids&&!a.province_ids.includes(p.region_id))return false;
  if(a.geometry&&!matches([p.longitude,p.latitude],a.geometry))return false;
  return true;
}
function candidateKey(p){
  const ids=[p.external_id,...(p.external_ids||[])].filter(x=>typeof x==='string'&&x.trim());
  return ids[0]||null;
}
function summaryCandidate(p,origin){
  const ref=candidateKey(p);
  if(!ref||!p.name||!coords(p.latitude,p.longitude))return null;
  return {candidate_ref:ref,external_ids:[...new Set([ref,...(p.external_ids||[])])],
    country_code:p.country_code,name:p.name,original_name:p.original_name||null,
    aliases:Array.isArray(p.aliases)?[...new Set(p.aliases)].slice(0,12):[],
    region:p.region||null,region_id:p.region_id||null,city:p.city||null,
    latitude:p.latitude,longitude:p.longitude,
    display_centroid:{latitude:p.latitude,longitude:p.longitude,
      source:'discovery_geometry_not_visitor_access'},
    visitor_access_point:null,experience:p.experience||null,kind:p.kind||null,
    selection_score:Number.isFinite(p.selection_score)?p.selection_score:null,
    location_approximate:Boolean(p.location_approximate),
    source_url:p.source_url||null,source_tags:p.source_tags||{},
    lead_source_urls:Array.isArray(p.lead_source_urls)?p.lead_source_urls.slice(0,8):[],
    wikidata_id:p.wikidata_id||p.wikidata||null,
    schedule_type:p.schedule_type||null,access_hint:p.access_hint||null,
    visit_assessment:p.visit_assessment||null,
    provenance:[origin],publication_allowed:false};
}
function names(p){
  return new Set([p.name,p.original_name,...(p.aliases||[])]
    .map(x=>normalizeName(String(x||''))).filter(x=>x.length>=4));
}
function nearbyNamed(a,b,radius=170){
  const na=names(a),nb=names(b);
  if(![...na].some(n=>nb.has(n)))return false;
  return meters({latitude:a.latitude,longitude:a.longitude},
    {latitude:b.latitude,longitude:b.longitude})<=radius;
}
function duplicateReport(candidate,existing){
  const matched=[];
  for(const e of existing||[]){
    if(!e||!coords(Number(e.latitude),Number(e.longitude))||!e.name)continue;
    const ref=e.external_id||e.id||null;
    const external=[e.external_id,...(e.external_ids||[])].filter(Boolean);
    const exact=external.some(id=>candidate.external_ids.includes(id));
    if(exact||nearbyNamed(candidate,{...e,latitude:Number(e.latitude),
      longitude:Number(e.longitude)}))matched.push({ref,reason:exact?
        'external_id_match':'same_name_nearby',name:e.name});
  }
  return matched;
}
function buildPool(area,reports,{existing=[],previous=null,existingChecked=false}={}){
  const a=areaSpec(area);
  if(previous&&(previous.area_id!==a.area_id||previous.country_code!==a.country_code||
    previous.area_fingerprint!==sha(JSON.stringify(a))))
    throw Error('Gebietsgrenzen/Definition gegenüber dem vorhandenen Pool verändert.');
  const byId=new Map((previous?.candidates||[]).map(p=>[p.candidate_ref,p]));
  const sources=new Map((previous?.source_runs||[]).map(x=>[x.sha256,x]));
  for(const item of reports){
    const doc=item.data;
    if(!doc||doc.country_code!==a.country_code)
      throw Error('Run-Land passt nicht zum Gebiet: '+item.file);
    const digest=item.sha256||sha(JSON.stringify(doc));
    sources.set(digest,{sha256:digest,file:item.file});
    const proposals=[...(doc.selected||[]).map(p=>({p,rank:0})),
      ...(doc.candidates||[]).map(p=>({p,rank:1})),
      ...(doc.deferred||[]).map(p=>({p,rank:2}))];
    for(const {p,rank} of proposals){
      if(!inArea(p,a))continue;
      const incoming=summaryCandidate(p,digest);
      if(!incoming)continue;
      incoming.discovery_priority=rank;
      const old=byId.get(incoming.candidate_ref);
      if(old){
        // Discovery updates never rewrite identity, location, previous judgments.
        if(!nearbyNamed(old,incoming,500)&&
          meters({latitude:old.latitude,longitude:old.longitude},
            {latitude:incoming.latitude,longitude:incoming.longitude})>500)
          throw Error('Extern-ID widerspricht gespeichertem Ort: '+incoming.candidate_ref);
        byId.set(old.candidate_ref,{...old,
          provenance:[...new Set([...(old.provenance||[]),digest])],
          discovery_priority:Math.min(old.discovery_priority??2,rank)});
      }else byId.set(incoming.candidate_ref,incoming);
    }
  }
  const candidates=[...byId.values()].sort((x,y)=>
    (x.discovery_priority??2)-(y.discovery_priority??2)||
    (y.selection_score??-999)-(x.selection_score??-999)||
    x.candidate_ref.localeCompare(y.candidate_ref));
  for(const p of candidates)p.existing_matches=duplicateReport(p,existing);
  const possible=[];
  for(let i=0;i<candidates.length;i++){
    for(let j=i+1;j<candidates.length;j++){
      if(nearbyNamed(candidates[i],candidates[j]))possible.push([
        candidates[i].candidate_ref,candidates[j].candidate_ref]);
    }
  }
  return {schema:1,engine:'ROUTE Area Research Pool v1',
    area_id:a.area_id,country_code:a.country_code,area_fingerprint:sha(JSON.stringify(a)),
    area:a,source_runs:[...sources.values()],existing_checked:Boolean(existingChecked),
    existing_snapshot_count:existing.length,candidates,possible_duplicates:possible,
    publication_allowed:false,paid_api_usd:0,
    notice:'Unverified discovery hypotheses. No visited website, image rights, entrance or publication verified.'};
}
function evaluate(candidate,dossier,{now=Date.now(),existingChecked=false,hasPoolDuplicate=false}={}){
  const blockers=[];
  if(!candidate)throw Error('Unbekannte Kandidaten-ID.');
  if(!dossier)return {state:'discovered',blockers:[
    'screening_missing',
    ...(!existingChecked?['existing_catalog_comparison_missing']:[]),
    ...((candidate.existing_matches||[]).length?['possible_existing_catalog_duplicate']:[]),
    ...(hasPoolDuplicate?['possible_intra_pool_duplicate']:[])
  ],publication_allowed:false};
  if(dossier.candidate_ref!==candidate.candidate_ref)throw Error('Dossier-Identität stimmt nicht.');
  const screen=dossier.screening||{};
  if(screen.decision==='reject'){
    if(typeof screen.reason!=='string'||screen.reason.trim().length<12||
       !screen.reviewer||!validDate(screen.checked_at,now,3650)||
       !(screen.evidence_urls||[]).some(https))
      throw Error('Ablehnung erfordert Reviewer, Begründung, Datum und Beleg.');
    return {state:'rejected',blockers:[],reason:screen.reason,
      publication_allowed:false};
  }
  if(screen.decision!=='keep'||!screen.reviewer||
     !validDate(screen.checked_at,now,3650)||
     String(screen.reason||'').trim().length<12){
    blockers.push('screening_unreviewed');
    return {state:'discovered',blockers,publication_allowed:false};
  }
  let state='screened';
  if(!existingChecked)blockers.push('existing_catalog_comparison_missing');
  if((candidate.existing_matches||[]).length)blockers.push('possible_existing_catalog_duplicate');
  if(hasPoolDuplicate)blockers.push('possible_intra_pool_duplicate');
  const sources=(dossier.sources||[]).filter(s=>https(s.url)&&s.publisher&&
    String(s.locator||'').length>=3&&String(s.findings||'').length>=10&&
    validDate(s.checked_at,now,365)&&s.original_page_read===true);
  const publishers=new Set(sources.map(s=>normalizeName(s.publisher)).filter(Boolean));
  const hostnames=new Set(sources.map(s=>new URL(s.url).hostname.toLowerCase()
    .replace(/^www./,'')));
  const primary=sources.some(s=>['official','government','tourism_authority']
    .includes(s.source_kind));
  // A reviewed stable programme page can replace a dated occurrence ONLY
  // for a venue listing. Actual one-off events still require their own date.
  const venueLinks=checkedLinks(dossier,sources,{now});
  const variableSchedule=['event_dependent','program_dependent','session_dependent']
    .includes(candidate.schedule_type);
  const venueWithProgramme=variableSchedule&&candidate.kind!=='event'&&
    venueLinks.some(l=>l.kind==='schedule');
  const venueWithTicketLink=variableSchedule&&candidate.kind!=='event'&&
    venueLinks.some(l=>l.kind==='tickets');
  if(sources.length||(dossier.facts||[]).length)state='research_in_progress';
  if(publishers.size<2||hostnames.size<2)
    blockers.push('two_checked_independent_publishers_missing');
  if(!primary)blockers.push('authoritative_original_source_missing');
  const validFacts=new Set();
  for(const fact of dossier.facts||[]){
    if(!FACT_KINDS.has(fact.kind)||!['verified','not_applicable'].includes(fact.status)||
      String(fact.value||'').trim().length<2||
      !validDate(fact.checked_at,now,
        ['opening_hours','event_date','price','booking','access','seasonality']
          .includes(fact.kind)?90:365)||
      (dateMs(fact.next_check_at)||0)<=now)continue;
    if(fact.status==='not_applicable'&&
      (['identity','experience','access','visit_duration','event_date'].includes(fact.kind)||
       String(fact.value).trim().length<12))continue;
    const links=(fact.source_urls||[]).filter(https);
    if(!links.some(u=>sources.some(s=>s.url===u)))continue;
    validFacts.add(fact.kind);
  }
  for(const kind of ['identity','experience','access','seasonality','visit_duration']){
    if(!validFacts.has(kind))blockers.push('fact_'+kind+'_not_verified');
  }
  if(!validFacts.has('opening_hours')&&!validFacts.has('event_date')&&
     !venueWithProgramme)
    blockers.push('opening_hours_or_event_date_not_verified');
  if(candidate.schedule_type==='event_dependent'&&!validFacts.has('event_date')&&
     !venueWithProgramme)
    blockers.push('event_requires_its_own_verified_date');
  if(['session_dependent','program_dependent'].includes(candidate.schedule_type)&&
     !validFacts.has('event_date')&&!validFacts.has('booking')&&
     !venueWithProgramme)
    blockers.push('programme_or_session_booking_not_verified');
  if((candidate.kind==='event'||candidate.source_tags?.fee==='yes'||
      candidate.access_hint==='ticket_required')&&
     !validFacts.has('price')&&!validFacts.has('booking')&&
     !venueWithTicketLink)
    blockers.push('ticketed_experience_price_or_booking_unverified');
  // Visitor access is a separate, source-linked route target, never the area centroid.
  const access=dossier.visitor_access_point||null;
  const accessDistance=access&&coords(access.latitude,access.longitude)?
    meters({latitude:candidate.latitude,longitude:candidate.longitude},
      {latitude:access.latitude,longitude:access.longitude}):null;
  if(!access||!coords(access.latitude,access.longitude)||
     !ACCESS_MODES.has(access.mode)||!access.reviewer||
     typeof access.evidence_details!=='string'||
     access.evidence_details.trim().length<20||
     !validDate(access.checked_at,now,365)||
     !(access.source_urls||[]).some(url=>sources.some(s=>s.url===url))||
     (accessDistance!==null&&accessDistance>25000&&
       String(access.remoteness_reason||'').trim().length<20))
    blockers.push('verified_visitor_access_point_missing');
  const sourceComplete=!blockers.some(x=>x.startsWith('fact_')||
    ['two_checked_independent_publishers_missing',
      'authoritative_original_source_missing',
      'opening_hours_or_event_date_not_verified',
      'event_requires_its_own_verified_date',
      'programme_or_session_booking_not_verified',
      'ticketed_experience_price_or_booking_unverified',
      'verified_visitor_access_point_missing'].includes(x));
  if(sourceComplete)state='source_verified';
  const media=dossier.media||[];
  const approvedMedia=media.filter(m=>https(m.file_page_url)&&https(m.license_url)&&
    ALLOWED_LICENSES.has(m.license)&&
    ({'CC0-1.0':'https://creativecommons.org/publicdomain/zero/1.0/',
      'PDM-1.0':'https://creativecommons.org/publicdomain/mark/1.0/',
      'CC-BY-4.0':'https://creativecommons.org/licenses/by/4.0/',
      'CC-BY-SA-4.0':'https://creativecommons.org/licenses/by-sa/4.0/'
    })[m.license]===m.license_url&&
    m.author&&m.attribution&&m.reviewer&&
    m.depiction_verified===true&&m.rights_verified===true&&
    validDate(m.checked_at,now,365));
  const uniqueMedia=new Set(approvedMedia.map(m=>m.file_page_url));
  if(uniqueMedia.size<3)blockers.push('three_file_level_rights_checked_photos_missing');
  if(sourceComplete&&uniqueMedia.size>=3)state='media_verified';
  const review=dossier.reviews||[];
  const fact=review.find(r=>r.role==='fact_checker'&&r.verdict==='approve'&&
    r.reviewer_id&&r.run_id&&validDate(r.reviewed_at,now,90));
  const skeptic=review.find(r=>r.role==='skeptic'&&r.verdict==='approve'&&
    r.reviewer_id&&r.run_id&&validDate(r.reviewed_at,now,90)&&
    r.run_id!==fact?.run_id&&r.reviewer_id!==fact?.reviewer_id);
  if(!fact||!skeptic)blockers.push('independent_fact_checker_and_skeptic_missing');
  const ed=dossier.editorial||{};
  if(ed.decision==='reject'&&ed.reviewer&&
      String(ed.reason||'').trim().length>=12&&validDate(ed.reviewed_at,now,365))
    return {state:'rejected',reason:ed.reason,blockers:[],publication_allowed:false};
  if(ed.decision!=='approve'||!ed.reviewer||
     String(ed.reason||'').trim().length<30||
     !validDate(ed.reviewed_at,now,90))
    blockers.push('explicit_editorial_signoff_missing');
  if(blockers.length===0)state='editorial_approved';
  return {state,blockers,checked_publishers:publishers.size,
    approved_media:uniqueMedia.size,verified_facts:[...validFacts],
    publication_allowed:false};
}
function queue(pool,dossiers={},options={}){
  const collidingIds=new Set((pool.possible_duplicates||[]).flat());
  const reviews=pool.candidates.map(p=>({...p,review:evaluate(p,dossiers[p.candidate_ref],
    {existingChecked:pool.existing_checked,...options,
      hasPoolDuplicate:collidingIds.has(p.candidate_ref)})}));
  const ongoing=reviews.filter(p=>p.review.state!=='rejected'&&
    p.review.state!=='editorial_approved');
  const eligible=ongoing.filter(p=>
    !(p.existing_matches||[]).length &&
    !collidingIds.has(p.candidate_ref));
  const batch=eligible.slice(0,pool.area.candidate_pool_target);
  return {schema:1,area_id:pool.area_id,
    counts:{discovered:reviews.length,rejected:reviews.filter(p=>p.review.state==='rejected').length,
      editorial_approved:reviews.filter(p=>p.review.state==='editorial_approved').length,
      active_research_queue:batch.length,
      blocked_possible_duplicates:ongoing.length-eligible.length,
      missing_to_pool_target:Math.max(0,pool.area.candidate_pool_target-batch.length),
      editorial_target:pool.area.editorial_target},
    active_candidate_refs:batch.map(p=>p.candidate_ref),
    states:Object.fromEntries(reviews.map(p=>[p.candidate_ref,p.review])),
    publication_allowed:false,
    note:'Pool targets are aspirations. No category, paid-activity or publication quota.'};
}
module.exports={STATES,areaSpec,inArea,candidateKey,buildPool,evaluate,queue,
  validDate,https,coords,duplicateReport,nearbyNamed,sha};

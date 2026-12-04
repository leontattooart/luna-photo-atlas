'use strict';
// Private server-only Supabase editorial staging adapter.
// Never import from the React Native app. No writes to editorial places or published data.
function environment() {
  const base=String(process.env.ROUTE_EDITORIAL_SUPABASE_URL || '').replace(/\/+$/,'');
  const key=String(process.env.ROUTE_EDITORIAL_SERVICE_ROLE_KEY || '');
  if (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(base) || !key) {
    throw Error('Supabase-Staging benötigt geheime Server-Variablen ROUTE_EDITORIAL_SUPABASE_URL und ROUTE_EDITORIAL_SERVICE_ROLE_KEY.');
  }
  return {base,key};
}
async function request(config, table, {query='',method='GET',body=null,prefer=null,timeoutMs=30000}={}) {
  const url=config.base+'/rest/v1/'+table+(query?'?'+query:'');
  const headers={apikey:config.key,Accept:'application/json'};
  // Modern sb_secret keys are API keys, not JWT bearer tokens.
  if(!config.key.startsWith('sb_secret_'))headers.Authorization='Bearer '+config.key;
  if(body!==null) headers['Content-Type']='application/json';
  if(prefer) headers.Prefer=prefer;
  const response=await fetch(url,{method,headers,
    ...(body!==null?{body:JSON.stringify(body)}:{}),
    signal:AbortSignal.timeout(timeoutMs)});
  if(!response.ok) {
    // Do not accidentally log API keys, tokens, URLs containing secrets or response bodies.
    throw Error('Supabase staging '+table+' HTTP '+response.status+
      (response.status===404?' (Schema noch nicht installiert?)':''));
  }
  if(response.status===204) return null;
  const data=await response.text();
  return data?JSON.parse(data):null;
}
async function readCountry(config,table,fields,countryCode) {
  const out=[];
  for(let offset=0;offset<200000;offset+=1000) {
    const query='select='+encodeURIComponent(fields)+'&country_code=eq.'+encodeURIComponent(countryCode)+
      '&limit=1000&offset='+offset+'&order=created_at.asc';
    const items=await request(config,table,{query});
    if(!Array.isArray(items)) throw Error('Unerwartete Supabase-Leseliste für '+table);
    out.push(...items);
    if(items.length<1000)return out;
  }
  throw Error('Mehr als 200.000 Datensätze pro Land: Paging erweitern.');
}
function stageRow(candidate) {
  if(!candidate || !/^[A-Z]{2}$/.test(String(candidate.country_code||'')) ||
    !/^[a-z]+:[^\s]+$/.test(String(candidate.external_id||'')) ||
    !Number.isFinite(Number(candidate.latitude)) ||
    !Number.isFinite(Number(candidate.longitude))) {
    throw Error('Ungültige Kandidaten-ID oder Koordinaten. Staging abgebrochen.');
  }
  const allowedKinds=new Set(['sight','temple','museum','nature','beach','viewpoint',
    'neighborhood','food_drink','nightlife','activity','event','other']);
  const exp=candidate.experience||{};
  return {
    country_code:candidate.country_code,
    external_id:candidate.external_id,
    name:String(candidate.name||'').trim().slice(0,160),
    city:String(candidate.city||'Unbekannt').slice(0,120),
    region:candidate.region?String(candidate.region).slice(0,120):null,
    kind:allowedKinds.has(candidate.kind)?candidate.kind:'other',
    latitude:Number(candidate.latitude),
    longitude:Number(candidate.longitude),
    source_url:candidate.source_url||null,
    source_tags:candidate.source_tags||{},
    wikidata_id:candidate.wikidata||null,
    main_category:exp.main||'other_sights',
    subcategory:exp.sub||'sight',
    experience_type:exp.experience_type||null,
    access_hint:candidate.access_hint||'unknown',
    schedule_type:candidate.schedule_type||'none_or_venue_hours',
    candidate_status:'reserved',
  };
}
async function reserveCandidates(config,candidates,{batchSize=100}={}) {
  if(!Array.isArray(candidates))throw Error('Kandidaten müssen eine Liste sein.');
  if(!Number.isInteger(batchSize)||batchSize<1||batchSize>250)throw Error('Ungültige Batch-Größe.');
  const rows=candidates.map(stageRow);
  // No overwrite: ignored duplicate keys remain untouched, including review status.
  for(let i=0;i<rows.length;i+=batchSize){
    await request(config,'route_discovery_candidates',{
      method:'POST',
      query:'on_conflict=country_code%2Cexternal_id',
      body:rows.slice(i,i+batchSize),
      prefer:'resolution=ignore-duplicates,return=minimal',
    });
  }
  return {attempted:rows.length};
}

// Draft event occurrences are separate from venue POIs and never published here.
async function reserveEvents(config,events,{batchSize=100}={}){
  if(!Array.isArray(events))throw Error('Terminliste muss ein Array sein.');
  if(!Number.isInteger(batchSize)||batchSize<1||batchSize>250)throw Error('Ungültige Batch-Größe.');
  const rows=events.map(e=>({
    country_code:e.country_code,venue_external_id:e.venue_external_id,
    event_external_id:e.event_external_id,title:e.title,event_type:e.event_type,
    starts_at:e.starts_at,ends_at:e.ends_at,timezone:e.timezone,
    official_source_url:e.official_source_url,booking_url:e.booking_url,
    reported_price:e.reported_price,source_checked_at:e.source_checked_at,
    schedule_verification:'unverified',price_verification:'unverified',
    booking_verification:'unverified',editorial_status:'draft',
  }));
  for(let i=0;i<rows.length;i+=batchSize) {
    await request(config,'route_discovery_event_occurrences',{
      method:'POST',query:'on_conflict=country_code%2Cvenue_external_id%2Cevent_external_id',
      body:rows.slice(i,i+batchSize),
      prefer:'resolution=ignore-duplicates,return=minimal',
    });
  }
  return {attempted:rows.length};
}

module.exports={environment,request,readCountry,stageRow,reserveCandidates,reserveEvents};
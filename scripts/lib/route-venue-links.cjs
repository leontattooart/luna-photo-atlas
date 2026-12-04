'use strict';
// Reusable official schedule / ticket link checks for ROUTE's editorial stage.
// Never promote site hints to official links. Human-reviewed provenance required.
const {cleanUrl}=require('./route-source-research.cjs');
const KINDS=new Set(['schedule','tickets']);
const ROLES=new Set(['venue_operator','event_organizer','authorized_ticket_partner']);
const SCHEDULE=/\b(events?|programme?|programs?|schedule|calendar|showtimes?|performances?|fixtures?|matches?|fight nights?|spielplan|veranstaltungen?|termine|aufführungen?)\b|ตาราง|รอบการแสดง|การแข่งขัน|公演|日程/iu;
const TICKETS=/\b(tickets?|admission|booking|reservations?|buy|box.office|karten|buchung|eintritt)\b|จอง|บัตร|ตั๋ว|予約|チケット/iu;
const BAD=/\/(?:checkout|cart|payment|login|signup|register|profile|account)(?:\/|$)|\.(?:pdf|jpe?g|png|zip|webp)(?:$|[?#])/iu;
const SINGLE_EVENT=/\/(?:events?|shows?|performances?|matches|fights)\/(?:[^/?#]*[-_])?(?:20\d{2}|\d{2,})(?:[-_/?#]|$)|\/(?:events?|shows?|fights)\/[^/?#]*\d{2,}[^/?#]*\/?$/iu;
const TWO_WEEKS=14*86400000, MONTH=30*86400000;
function eligibleUrl(u){
  const value=cleanUrl(u);if(!value)return null;
  return BAD.test(new URL(value).pathname)?null:value;
}
function linkKind(url,label=''){
  const s=String(label||'')+' '+new URL(url).pathname;
  if(SINGLE_EVENT.test(new URL(url).pathname))return null; // Individual dated/fight entries are not stable calendars.
  // Prefer ticket categorization for dedicated booking pages, but links can
  // appear in both lists only after individual human review.
  if(TICKETS.test(s))return 'tickets';
  if(SCHEDULE.test(s))return 'schedule';
  return null;
}
function suggestions(report,cache={schema:1,items:{}}){
  const seen=new Set(),items=[];
  for(const source of report.sources||[]){
    const sourceUrl=eligibleUrl(source.source_url);
    if(!sourceUrl)continue;
    for(const raw of [
      {url:sourceUrl,anchor:source.title||'',origin:'fetched_page'},
      ...(cache?.items?.[sourceUrl]?.links||[])
    ]){
      const url=eligibleUrl(raw.url);
      if(!url||new URL(url).origin!==new URL(sourceUrl).origin||seen.has(url))continue;
      const kind=linkKind(url,raw.anchor||'');
      if(!kind)continue;
      seen.add(url);items.push({url,kind,
        suggested_from:sourceUrl,anchor:String(raw.anchor||'').slice(0,160),
        publisher_verified:false,operator_authorization_verified:false,
        editorially_approved:false,publication_allowed:false});
      if(items.length>=15)break;
    }
    if(items.length>=15)break;
  }
  return items;
}
function checkedLinks(dossier,sources,{now=Date.now()}={}){
  const reviews=Array.isArray(dossier?.venue_links)?dossier.venue_links:[];
  if(reviews.length>12)return [];
  const validated=[];
  const approvedSources=(sources||[]).filter(s=>
    s.original_page_read===true&&
    ['official','government','tourism_authority'].includes(s.source_kind)&&
    eligibleUrl(s.url)&&s.publisher&&s.locator&&s.findings);
  const used=new Set();
  for(const link of reviews){
    if(!link||!KINDS.has(link.kind)||!ROLES.has(link.provider_role))continue;
    const url=eligibleUrl(link.url),proof=eligibleUrl(link.authorization_source_url);
    if(!url||!proof||link.kind==='schedule'&&
       (link.provider_role==='authorized_ticket_partner'||
        SINGLE_EVENT.test(new URL(url).pathname)))continue;
    const verifiedSource=approvedSources.find(s=>s.url===proof);
    if(!verifiedSource||!link.reviewer_id||
       String(link.reviewer_id).trim().length<3||
       String(link.provider_name||'').trim().length<3||
       String(link.evidence_details||'').trim().length<25||
       link.review_status!=='verified_official_or_authorized')continue;
    const date=Date.parse(link.checked_at||'');
    const lifetime=link.kind==='tickets'?TWO_WEEKS:MONTH;
    if(!Number.isFinite(date)||date>now||now-date>lifetime||
       !Number.isFinite(Date.parse(verifiedSource.checked_at||''))||
       Date.parse(verifiedSource.checked_at)>now||
       now-Date.parse(verifiedSource.checked_at)>90*86400000)continue;
    // A third-party ticket host requires a human attestation on an official
    // operator source; matching hostnames alone never prove authorization.
    const key=link.kind+'\0'+url;
    if(used.has(key))continue;
    used.add(key);
    validated.push({kind:link.kind,url,provider_name:link.provider_name,
      provider_role:link.provider_role,authorization_source_url:proof,
      reviewed_at:link.checked_at,reviewer_id:link.reviewer_id,
      verification:'human_reviewed_at_time_of_check'});
  }
  return validated;
}
function appPreview(dossier,sources,opts){
  const links=checkedLinks(dossier,sources,opts);
  const schedule=links.find(x=>x.kind==='schedule');
  const tickets=links.find(x=>x.kind==='tickets');
  return {official_schedule_url:schedule?.url||null,
    official_ticket_url:tickets?.url||null,
    schedule_reviewed_at:schedule?.reviewed_at||null,
    ticket_reviewed_at:tickets?.reviewed_at||null,
    label:'Aktuelle Termine & Tickets',
    prices_and_dates_in_app_verified:false,
    app_publication_allowed:false,
    note:'Nur redaktionell bestätigte Links als Importvorschlag. App-Publikation benötigt weitere Dossierfreigaben.'};
}

function buildBatch(sourceBatch,cache,pool,{now=Date.now()}={}){
  if(!sourceBatch||sourceBatch.schema!==1||
     sourceBatch.publication_allowed!==false||
     !Array.isArray(sourceBatch.reports)||!pool||pool.schema!==1||
     pool.area_id!==sourceBatch.area_id)
    throw Error('Unstimmiger Gebiets-Quellenbericht für Link-Vorschläge.');
  const candidates=new Set((pool.candidates||[]).map(c=>c.candidate_ref));
  const reports=sourceBatch.reports.map(report=>{
    if(!candidates.has(report.place_ref))
      throw Error('Unbekannte candidate_ref im Linkbericht.');
    const offered=suggestions(report,cache);
    return {place_ref:report.place_ref,name:report.name,
      proposed_links:offered,
      official_schedule_url:null,official_ticket_url:null,
      checked_official_links:0,
      tasks:offered.length?['review_link_operator_identity_and_authorization',
        'select_stable_schedule_and_ticket_pages']:
        ['find_official_programme_or_operator_ticket_page'],
      publication_allowed:false};
  });
  return {schema:1,area_id:sourceBatch.area_id,
    batch_number:sourceBatch.batch_number,
    generated_at:new Date(now).toISOString(),
    counts:{places:reports.length,link_suggestions:
      reports.reduce((n,r)=>n+r.proposed_links.length,0),
      verified_official_links:0},
    reports,publication_allowed:false,cost_usd_paid_providers:0,
    note:'Weblinks sind ungeprüfte Anhaltspunkte; redaktionell geprüfte autorisierte Links gehören erst danach in dossier.venue_links.'};
}
module.exports={eligibleUrl,linkKind,suggestions,checkedLinks,appPreview,buildBatch};

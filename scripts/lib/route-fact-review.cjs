'use strict';
// ROUTE. Fact analyzer v1: rule-based CANDIDATE extraction from short, previously
// fetched, hashed source excerpts. No site trust, AI, network, Supabase,
// canonical facts or publishing. Ambiguity remains unresolved.
const crypto=require('node:crypto');
const {cleanUrl}=require('./route-source-research.cjs');
const REQUIRED=['identity','experience','access','seasonality','visit_duration','opening_hours'];
const REVIEW_FIELDS=['identity','experience','access','seasonality','visit_duration',
  'opening_hours','event_date','price','booking','dress_code','minimum_spend',
  'performance_schedule','restrictions'];
const DYNAMIC=new Set(['opening_hours','price','booking','event_date',
  'minimum_spend','performance_schedule','dress_code']);
const CLOCK=/(\d{1,2})(?:(?:[:.])(\d{2}))?\s*(am|pm)?/.source;
// Thai official visitor pages often write 07.00 น. – 19.00 น.; an
// explicit Thai time suffix is not a new value or an inferred translation.
const TIME_RANGE=new RegExp('(?<!\\d)'+CLOCK+'(?:\\s*น\\.)?\\s*(?:[-–—]|to|until|bis|ถึง)\\s*'+CLOCK+'(?:\\s*น\\.)?(?!\\d)','iu');
const HOUR_CONTEXT=/(?:\b(?:open(?:ing)? (?:hours?|times?|daily)|hours of operation|visiting hours|öffnungszeiten|geöffnet|öffnen)\b|開館時間|営業時間|เวลาเปิด|วันและเวลาทำการ|เวลาทำการ|เปิดให้บริการ|เปิดทุกวัน|giờ mở cửa)/iu;
const TIME_EXCEPT=/\b(last (?:entry|admission)|ticket (?:office|desk|sales)|box office|restaurant hours|café hours|cafe hours)\b/iu;
const DAY_MARK=/\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|wed|thu|fri|sat|sun|weekend|weekday|daily|every day|public holidays?|holiday|summer|winter|seasonal|montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag|wochenende|täglich|ทุกวัน)\b/iu;
const PRICE_RE=/(?:\bTHB\s*|฿\s*)(\d{1,5}(?:,\d{3})*(?:\.\d{1,2})?)\b|\b(\d{1,5}(?:,\d{3})*(?:\.\d{1,2})?)\s*(?:THB|baht)\b|(\d{1,5}(?:,\d{3})*(?:\.\d{1,2})?)\s*บาท/iu;
const FREE_RE=/\b(?:free (?:admission|entry|entrance|tickets?)|admission (?:is )?free|no admission fee|eintritt frei|freier eintritt)\b/iu;
const BOOK_NO=/\b(?:no (?:advance )?(?:booking|reservation) (?:is )?required|(?:booking|reservation) (?:is )?not required|walk[- ]ins? (?:are )?(?:welcome|accepted))\b/iu;
const BOOK_YES=/\b(?:(?:advance )?(?:booking|reservation) (?:is )?(?:required|mandatory|necessary)|(?:must|need to) (?:book|reserve)|booking in advance (?:is )?required|(?:mandatory|required|necessary) (?:advance )?(?:booking|reservation))\b/iu;
const AUDIENCES=[
  ['adult',/\b(adults?|erwachsene)\b/iu],
  ['child',/(?:\b(children|child|kids?|kinder)\b|เด็ก)/iu],
  ['student',/\b(students?|studierende)\b/iu],
  ['foreign',/(?:\b(foreigners?|non[- ]?thai|international visitors?)\b|ชาวต่างชาติ)/iu],
  ['local',/(?:\b(thai nationals?|thai residents?|locals?|residents?)\b|ชาวไทย)/iu],
  ['member',/\b(members?|mitglieder)\b/iu],
];
const EVENT_CONTEXT=/\b(?:event|concert|show|performance|muay thai|fight|match|tournament|veranstaltung|aufführung)\b/iu;
function hash(s){return crypto.createHash('sha256').update(s).digest('hex');}
function digestEvidence(e){return hash(e.source_url+'\0'+e.field+'\0'+e.snippet).slice(0,20);}
function norm(s){return String(s||'').replace(/\s+/gu,' ').trim();}
function clockValue(h,m,ampm){
  const hours=Number(h),minutes=m===undefined?0:Number(m);
  if(hours>23||minutes>59||minutes<0||
     (!m&&!ampm)||ampm&&hours>12||hours<0)return null;
  let hh=hours;
  if(ampm)hh=(hours%12)+(ampm.toLowerCase()==='pm'?12:0);
  return String(hh).padStart(2,'0')+':'+String(minutes).padStart(2,'0');
}
function hourScope(s){
  const line=String(s||'');
  // An exception or season overrides a generic 'daily' label.
  if(/\b(?:except|excluding|closed (?:on|every|during)|public holidays?|holiday|seasonal|summer|winter|rainy season|dry season)\b/iu.test(line)||
     /(?:ยกเว้น|วันหยุด|ฤดูฝน)/iu.test(line))
    return 'qualified_days_or_season';
  if(/\b(?:mon(?:day)?\s*[-–]\s*fri(?:day)?|monday to friday|weekdays?|montag.{0,12}freitag)\b/iu.test(line))
    return 'weekday';
  if(/\b(?:sat(?:urday)?\s*[-–]\s*sun(?:day)?|weekends?|wochenende)\b/iu.test(line))
    return 'weekend';
  if(/\b(?:daily|every day|täglich)\b/iu.test(line)||/ทุกวัน/iu.test(line))
    return 'daily';
  if(DAY_MARK.test(line))return 'qualified_days_or_season';
  return 'unspecified';
}
function moneyValue(snippet,{minimum=false}={}){
  const matches=[...snippet.matchAll(new RegExp(PRICE_RE.source,'giu'))];
  if(matches.length!==1){
    if(!minimum&&matches.length===0&&FREE_RE.test(snippet))
      return {normalized:'THB:0',value:0,currency:'THB',
        scope:'general',qualifier:'exact_unspecified'};
    return null;
  }
  const amount=Number((matches[0][1]||matches[0][2]||matches[0][3]).replace(/,/g,''));
  if(!Number.isFinite(amount)||amount>1000000)return null;
  const groups=AUDIENCES.filter(([,regex])=>regex.test(snippet)).map(([name])=>name);
  if(groups.length>1)return null;
  return {normalized:'THB:'+amount.toFixed(2),value:amount,currency:'THB',
    scope:groups[0]||'general',
    qualifier:/\b(?:from|starting at|ab|at least)\b/iu.test(snippet)?
      'from':'exact_unspecified'};
}
function parseSnippet(e){
  const s=norm(e.snippet);
  if(s.length<8||s.length>230)return null;
  switch(e.field){
    case 'opening_hours':{
      const isSchema=e.source_representation==='schema_org_jsonld_unverified'&&
        /^openingHours(?:Specification)?:/iu.test(s);
      if((!HOUR_CONTEXT.test(s)&&!isSchema)||TIME_EXCEPT.test(s))return null;
      // Multiple different ranges on one page line may refer to seasons,
      // ticket offices or visitor groups. Never silently choose the first.
      const ranges=[...s.matchAll(new RegExp(TIME_RANGE.source,'giu'))];
      if(ranges.length!==1)return null;
      const m=ranges[0];
      const from=clockValue(m[1],m[2],m[3]),to=clockValue(m[4],m[5],m[6]);
      if(!from||!to||from===to)return null;
      let scope=hourScope(s);
      if(isSchema){
        const days=['Monday','Tuesday','Wednesday','Thursday','Friday',
          'Saturday','Sunday'];
        const found=days.filter(d=>new RegExp('\\b'+d+'\\b','i').test(s));
        const constrained=/\b(?:valid|except|seasonal|holiday)\b/iu.test(s);
        // Full-week explicit schema hours may be shown provisionally.
        // Unknown day scope stays unknown but the planning range can still
        // be displayed with "weekdays not confirmed".
        scope=!found.length||found.length===7?'general':
          'qualified_days_or_season';
        if(constrained)scope='qualified_days_or_season';
      }
      return {normalized:from+'-'+to,value:from+'–'+to,
        scope,qualifier:scope==='qualified_days_or_season'?'qualifiers_must_be_checked':'as_written',
        extraction_rule:isSchema?'schema_org_visitor_hours_v3_unverified':'explicit_hours_range_v1'};
    }
    case 'admission_price':
    case 'price':{
      const p=moneyValue(s);
      return p?{...p,extraction_rule:'single_explicit_thb_or_free_v1'}:null;
    }
    case 'minimum_spend':{
      if(!/\b(?:minimum spend|minimum charge|minimum order|mindestverzehr)\b/iu.test(s))
        return null;
      const p=moneyValue(s,{minimum:true});
      return p?{...p,extraction_rule:'explicit_minimum_spend_thb_v1'}:null;
    }
    case 'booking':{
      // Strip explicit negations first: 'no advance booking required' must
      // never also be interpreted as a positive booking requirement.
      const no=BOOK_NO.test(s);
      const positiveText=s.replace(new RegExp(BOOK_NO.source,'giu'),' ');
      const yes=BOOK_YES.test(positiveText);
      if(yes===no)return null;
      return {normalized:yes?'required':'not_required',value:yes?
        'Buchung laut Quellenausschnitt erforderlich':'Buchung laut Quellenausschnitt nicht erforderlich',
        scope:'general',qualifier:'as_written',extraction_rule:'explicit_booking_rule_v1'};
    }
    case 'visit_duration':{
      if(!/\b(?:visit duration|allow|plan to spend|average visit|besuchsdauer|zeit einplanen)\b/iu.test(s))
        return null;
      const m=s.match(/\b(\d{1,3})(?:\s*[-–]\s*(\d{1,3}))?\s*(hours?|hrs?|minutes?|mins?|stunden?|minuten?)\b/iu);
      if(!m)return null;
      const scale=/^(?:h|stund)/iu.test(m[3])?60:1;
      const a=Number(m[1])*scale,b=Number(m[2]||m[1])*scale;
      if(a<10||b<a||b>1440)return null;
      return {normalized:a+'-'+b+'min',value:a===b?a+' min':a+'–'+b+' min',
        scope:'typical_visit',qualifier:'estimate_not_guaranteed',
        extraction_rule:'explicit_visit_duration_v1'};
    }
    case 'event_date':{
      if(!EVENT_CONTEXT.test(s))return null;
      const all=[...s.matchAll(/\b(20\d{2})-(\d{2})-(\d{2})\b/gu)];
      if(all.length!==1)return null;
      const date=all[0][0];
      if(new Date(date+'T00:00:00Z').toISOString().slice(0,10)!==date)return null;
      return {normalized:date,value:date,scope:'event_occurrence',
        qualifier:'event_identity_and_timezone_unchecked',
        extraction_rule:'explicit_iso_event_date_v1'};
    }
    default:return null; // Qualitative hints still available for a human.
  }
}
function freshness(field,checkedAt,now){
  const t=Date.parse(checkedAt||'');
  const ttl=field==='event_date'||field==='performance_schedule'||field==='booking'
    ?86400000:DYNAMIC.has(field)?14*86400000:90*86400000;
  return {age_days:Number.isFinite(t)?Math.round((now-t)/86400000*10)/10:null,
    refresh_after:new Date((Number.isFinite(t)?t:0)+ttl).toISOString(),
    stale:!Number.isFinite(t)||t>now+300000||now-t>ttl};
}
function sourceEvidence(record,placeRef){
  if(!record||record.place_ref!==placeRef||
     !cleanUrl(record.source_url)||!/^[a-f0-9]{64}$/i.test(record.page_sha256||'')||
     !Number.isFinite(Date.parse(record.checked_at||''))||
     !Array.isArray(record.evidence))return [];
  return record.evidence.filter(e=>e&&e.source_url===record.source_url&&
    typeof e.snippet==='string'&&typeof e.field==='string'&&
    e.snippet.length<=(e.field==='editorial_context'?450:230)&&e.id===digestEvidence(e)&&
    e.checked_at===record.checked_at&&e.verification_status==='unverified');
}
function claimsFor(report,{now=Date.now()}={}){
  const out=[],hints=[],seen=new Set();
  for(const record of report.sources||[]){
    for(const e of sourceEvidence(record,report.place_ref)){
      if(seen.has(e.id))continue;seen.add(e.id);
      const field=e.field==='admission_price'?'price':e.field;
      const parsed=parseSnippet(e);
      const f=freshness(field,e.checked_at,now);
      const base={field,evidence_id:e.id,source_url:e.source_url,
        source_page_sha256:record.page_sha256,
        source_checked_at:e.checked_at,excerpt:e.snippet,
        publisher_verified:false,source_independence_verified:false,
        verification_status:'unverified',publication_allowed:false};
      if(!parsed){
        hints.push({...base,reason:'meaning_or_scope_not_safely_machine_parsed',
          freshness:f});continue;
      }
      const id=hash(e.id+'\0'+field+'\0'+parsed.normalized+'\0'+parsed.scope).slice(0,24);
      out.push({...base,id,...parsed,freshness:f,
        requires_manual_confirmation:true});
    }
  }
  return {claims:out,hints};
}
function compareClaims(claims){
  const conflicts=[],seen=new Set();
  for(let i=0;i<claims.length;i++)for(let j=i+1;j<claims.length;j++){
    const a=claims[i],b=claims[j];
    if(a.field!==b.field||a.scope!==b.scope||
       a.qualifier!==b.qualifier||a.normalized===b.normalized||
       a.evidence_id===b.evidence_id)continue;
    if(a.qualifier==='qualifiers_must_be_checked')continue;
    const key=[a.id,b.id].sort().join('|');if(seen.has(key))continue;seen.add(key);
    const sameHost=new URL(a.source_url).hostname.toLowerCase()===
      new URL(b.source_url).hostname.toLowerCase();
    conflicts.push({field:a.field,scope:a.scope,claim_ids:[a.id,b.id],
      source_urls:[a.source_url,b.source_url],
      kind:sameHost?'same_host_possible_disagreement':'different_host_possible_disagreement',
      status:'potential_conflict_needs_human_review',
      resolution:null,publication_allowed:false});
  }
  return conflicts;
}
function analyzePlace(report,{now=Date.now(),scheduleType=null,requiredFields=null}={}){
  if(!report||typeof report.place_ref!=='string'||
    !Array.isArray(report.sources))throw Error('Ungültiger Quellenbericht für Faktenprüfung.');
  const {claims,hints}=claimsFor(report,{now});
  const conflicts=compareClaims(claims);
  const conflicting=new Set(conflicts.flatMap(c=>c.claim_ids));
  const actionable=claims.map(c=>({...c,
    review_status:conflicting.has(c.id)?'potential_conflict':
      c.field==='event_date'&&Date.parse(c.normalized+'T23:59:59Z')<now?
        'past_event_date_needs_new_occurrence':
      c.freshness.stale?'stale_needs_refresh':'unverified_candidate'}));
  const fields=Array.isArray(requiredFields)?requiredFields.filter(x=>
    REVIEW_FIELDS.includes(x)):[...REQUIRED];
  if(!fields.includes('price'))fields.push('price');
  if(!fields.includes('booking'))fields.push('booking');
  if(scheduleType==='event_dependent'&&!fields.includes('event_date'))fields.push('event_date');
  const byField={};
  for(const field of [...new Set(fields)]){
    const proposals=actionable.filter(c=>c.field===field);
    const relatedHints=hints.filter(h=>h.field===field);
    const contradict=conflicts.some(c=>c.field===field);
    const stale=proposals.some(c=>c.freshness.stale);
    const expired=proposals.some(c=>c.review_status==='past_event_date_needs_new_occurrence');
    byField[field]={
      state:contradict?'potential_conflict':expired?'past_event_date_needs_new_occurrence':stale?'stale_needs_refresh':
        proposals.length?'candidate_unverified':
        relatedHints.length?'text_found_manual_interpretation':'missing',
      proposal_count:proposals.length,hint_count:relatedHints.length,
      needs_refresh:stale,expired_event_date:expired,
      verified:false};
  }
  // Multiple pages on the same site do not count as multiple publishers.
  const hostnames=new Set((report.sources||[]).map(s=>{
    try{return new URL(s.source_url).hostname.toLowerCase().replace(/^www\./,'');}
    catch{return null;}
  }).filter(Boolean));
  const followups=[...new Set([
    ...Object.entries(byField).filter(([,v])=>v.state==='missing')
      .map(([k])=>'find_original_source_for:'+k),
    ...Object.entries(byField).filter(([,v])=>v.state==='text_found_manual_interpretation')
      .map(([k])=>'interpret_source_text_for:'+k),
    ...Object.entries(byField).filter(([,v])=>v.needs_refresh)
      .map(([k])=>'refresh_original_source_for:'+k),
    ...Object.entries(byField).filter(([,v])=>v.expired_event_date)
      .map(([k])=>'find_future_event_occurrence_for:'+k),
    ...conflicts.map(c=>'resolve_potential_disagreement:'+c.field+':'+c.scope),
    ...(hostnames.size<2?['find_second_independent_publisher']:[]),
    'verify_publisher_identity_and_original_pages',
    'confirm_real_visitor_access_point',
    'check_three_images_and_file_licenses',
    'independent_editorial_fact_check',
  ])];
  return {schema:1,place_ref:report.place_ref,
    engine:'ROUTE conservative evidence comparison v1',
    status:'unverified_suggestions_only',
    analyzed_at:new Date(now).toISOString(),
    source_pages:report.sources.length,
    independently_verified_publishers:0,
    verified_facts:0,verified_visitor_entrances:0,approved_images:0,
    fields:byField,proposals:actionable,unparsed_hints:hints,
    potential_conflicts:conflicts,followup_tasks:followups,
    dossier_approved:false,publication_allowed:false,
    limitations:[
      'Two source hosts do not prove independent publishers.',
      'Parsed values are provisional matches in source excerpts, not confirmed visitor facts.',
      'Missing snippets do not mean entry is free or a destination is closed.',
      'Different visitor categories, weekdays and seasonal offers are not automatically conflicting.',
      'No verified dossier fact, visitor entrance or photo right is produced.',
    ]};
}
function analyzeBatch(sourceBatch,{now=Date.now(),pool=null}={}){
  if(!sourceBatch||sourceBatch.schema!==1||
     !Number.isInteger(sourceBatch.batch_number)||
     !Array.isArray(sourceBatch.reports)||sourceBatch.publication_allowed!==false)
    throw Error('Ungültiger Originalquellen-Chargenbericht.');
  const map=pool&&new Map((pool.candidates||[]).map(p=>[p.candidate_ref,p]));
  if(pool&&(pool.area_id!==sourceBatch.area_id||
    sourceBatch.reports.some(r=>!map.has(r.place_ref))))
    throw Error('Quellenbericht passt nicht zum Gebietspool.');
  const places=sourceBatch.reports.map(r=>{
    const p=map?.get(r.place_ref);
    return analyzePlace(r,{now,scheduleType:p?.schedule_type||null});
  });
  return {schema:1,area_id:sourceBatch.area_id,batch_number:sourceBatch.batch_number,
    analyzed_at:new Date(now).toISOString(),source_batch_status:sourceBatch.status,
    counts:{places:places.length,candidate_facts:places.reduce((n,p)=>n+p.proposals.length,0),
      unparsed_evidence_hints:places.reduce((n,p)=>n+p.unparsed_hints.length,0),
      possible_conflicts:places.reduce((n,p)=>n+p.potential_conflicts.length,0),
      verified_facts:0,places_with_conflicts:places.filter(p=>p.potential_conflicts.length).length},
    places,cost_usd_paid_providers:0,publication_allowed:false,
    warning:'Nur regelbasiert erkannte, unbelegte Faktenvorschläge und mögliche Konflikte; kein automatischer Import als verifizierte Fakten.'};
}
module.exports={REQUIRED,REVIEW_FIELDS,DYNAMIC,digestEvidence,norm,clockValue,
  hourScope,moneyValue,parseSnippet,freshness,sourceEvidence,claimsFor,
  compareClaims,analyzePlace,analyzeBatch};

'use strict';
// Field-level conflict handling: retain grounded useful facts and omit only
// disputed individual claims. NEVER authorize publication, rights, or safety.
// Price guidance uses TWO independently audited, CURRENT, venue-matched and
// operationally eligible sources; discovery search snippets cannot qualify.
const priceKinds=new Set(['price','admission_price']);
function category(text){
  const t=String(text||'');
  if(/\b(?:wrong (?:place|venue|identity|museum|location)|misidentified|same name different place|map pin|wrong coordinates|wrong province|different attraction|permanently closed|closed permanently|temporarily closed|currently closed|closed for renovation|not (?:a )?real (?:place|venue)|unsafe (?:route|entrance)|no public access|dangerous access|geograph(?:y|ic)|province|location mismatch|venue identity|wrong site)\b|falscher ort|ortsverwechslung|falsche koordinaten|falsche provinz|ort nicht existent|dauerhaft geschlossen|nicht besuchbar|geograf|lage falsch|zugang gefährlich|geschlossen für besucher/iu.test(t))
    return 'place_identity_or_safety';
  if(/\b(?:prices?|admission|fees?|ticket cost|ticket prices?|charges?|costs?|eur|euro|baht|thb)\b|preis|eintritt|gebühr|€|฿/iu.test(t))
    return 'price';
  if(/\b(?:opening|closing|open hours|schedule|weekday|weekend|daily|time range)\b|öffnungs|schließzeit|uhrzeit|wochentag|saisonzeiten/iu.test(t))
    return 'opening_hours';
  if(/\b(?:booking|reservation|advance tickets?)\b|reservier|buchung|voranmeld/iu.test(t))
    return 'booking';
  if(/\b(?:entry restriction|entrance requirement|access rules?)\b|einlassregel|zugangsregel/iu.test(t))
    return 'access';
  if(/\b(?:date|year|history|construction|founder|artist|architecture|collection)\b|geschichte|baujahr|gründung|entstehung|künstler/iu.test(t))
    return 'background';
  return 'other';
}
function currencyAmount(f){
  const s=String(f?.value||'').trim().replace(/\u00a0/g,' ');
  // One explicit amount and one currency; no inferred FX conversions,
  // ranges, group ticket bundles or combined values.
  const m=s.match(/^(?:(€|EUR|THB|฿|baht)\s*)?(\d{1,6}(?:[.,]\d{1,2})?)\s*(€|EUR|THB|฿|baht)?$/iu);
  if(!m||(m[1]&&m[3]))return null;
  const unit=(m[1]||m[3]||'').toUpperCase();
  const currency=['€','EUR'].includes(unit)?'EUR':
    ['THB','฿','BAHT'].includes(unit)?'THB':null;
  const amount=Number(m[2].replace(',','.'));
  if(!currency||!Number.isFinite(amount)||amount<=0||amount>1000000)return null;
  const scope=String(f.scope||'').trim().toLowerCase();
  // Explicitly ambiguous visitor groups / package names do not qualify.
  if(!['general','adult','adults','foreign_adult','foreign','child',
      'children','student','local'].includes(scope))return null;
  return {amount,currency,scope:scope==='adults'?'adult':scope==='children'?'child':scope};
}
function priceRanges(facts){
  const groups=new Map();
  for(const f of facts||[]){
    if(!priceKinds.has(f.kind))continue;
    const parsed=currencyAmount(f);
    if(!parsed)continue;
    const key=parsed.currency+':'+parsed.scope;
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key).push({...parsed,fact:f});
  }
  const order=['general','adult','foreign_adult','foreign','child','student','local'];
  const candidates=[];
  for(const [key,items] of groups){
    const unique=[...new Map(items.map(x=>[x.fact.source_url,x])).values()];
    if(unique.length<2)continue;
    const values=[...new Set(unique.map(x=>x.amount))].sort((a,b)=>a-b);
    if(values.length<2)continue;
    const hosts=new Set(unique.map(x=>{try{return new URL(x.fact.source_url).hostname.replace(/^www\./u,'').toLowerCase();}catch{return null;}}).filter(Boolean));
    if(hosts.size<2)continue;
    const currency=unique[0].currency,scope=unique[0].scope;
    const low=values[0],high=values[values.length-1];
    // A very large discrepancy may mean different ticket classes/packages.
    // Do not turn this into a misleading general visitor-price range.
    if(high/low>4)continue;
    const step=currency==='EUR'?(low>=10?10:1):
      currency==='THB'?(low>=100?100:10):1;
    const displayLow=Math.max(0,Math.floor(low/step)*step);
    const displayHigh=Math.ceil(high/step)*step;
    const fmt=n=>new Intl.NumberFormat('de-DE',{maximumFractionDigits:2}).format(n);
    const unit=currency==='EUR'?'€':'THB';
    candidates.push({kind:'price_range',value:'ca. '+fmt(displayLow)+'–'+fmt(displayHigh)+' '+unit,
      currency,scope,reported_min:low,reported_max:high,
      observed_amounts:values,approximate:true,
      not_a_guaranteed_admission_price:true,
      different_sources_or_offers_may_apply:true,
      source_proofs:unique.map(x=>({source_url:x.fact.source_url,
        page_sha256:x.fact.page_sha256,checked_at:x.fact.checked_at,
        supporting_quote:x.fact.supporting_quote,fact_id:x.fact.fact_id}))});
  }
  candidates.sort((a,b)=>order.indexOf(a.scope)-order.indexOf(b.scope));
  return candidates;
}
// A visitor should arrive no earlier than the latest stated opening and
// leave no later than the earliest stated closing. Compare ONLY already
// evidence-checked facts referring to the same day/season/visitor schedule.
// No inferred overnight hours, holidays, last admission or guaranteed access.
// A broad price orientation may span visitor groups, but only after a
// same-scope disagreement established a usable range. Never call it an
// adult/general price, and retain the original group-specific evidence.
function visitorPriceOverview(range,facts){
  if(!range)return null;
  const parsed=(facts||[]).filter(f=>priceKinds.has(f.kind)&&f.review_status!=='skeptic_rejected')
    .map(f=>({f,p:currencyAmount(f)})).filter(x=>x.p?.currency===range.currency);
  const extra=parsed.filter(x=>x.p.scope!==range.scope);
  if(!extra.length)return range;
  const amounts=[...new Set([...range.observed_amounts,...extra.map(x=>x.p.amount)])].sort((a,b)=>a-b);
  const low=amounts[0],high=amounts[amounts.length-1];
  if(high/low>4)return range;
  const fmt=n=>new Intl.NumberFormat('de-DE',{maximumFractionDigits:2}).format(n);
  return {...range,scope:'mixed_visitor_groups',
    value:'ca. '+fmt(low)+'–'+fmt(high)+' '+(range.currency==='EUR'?'€':'THB'),
    reported_min:low,reported_max:high,observed_amounts:amounts,
    covered_scopes:[...new Set([range.scope,...extra.map(x=>x.p.scope)])],
    source_proofs:[...range.source_proofs,...extra.map(({f,p})=>({source_url:f.source_url,
      page_sha256:f.page_sha256,checked_at:f.checked_at,supporting_quote:f.supporting_quote,
      fact_id:f.fact_id,scope:p.scope}))]};
}
function openingWindow(facts){
  const original=(facts||[]).filter(f=>f.kind==='opening_hours'&&
    f.review_status!=='skeptic_rejected');
  const scopes=new Map();
  for(const f of original){
    const scope=String(f.scope||'').trim().toLowerCase()
      .replace(/\s+/gu,'_');
    // 'general' does not prove 'daily': NEVER merge those schedules.
    const permitted=new Set(['daily','general','weekday','weekend',
      'monday','tuesday','wednesday','thursday','friday','saturday','sunday']);
    if(!permitted.has(scope))continue;
    if(!scopes.has(scope))scopes.set(scope,[]);
    const value=String(f.value||'').trim();
    // A value must describe exactly one visitor-time range; qualifiers like
    // season/last entry remain ineligible even when they include valid times.
    const m=value.match(/^(?:mo(?:ntag)?\s*[-–]\s*so(?:nntag)?\s+)?(\d{1,2})(?::(\d{2}))?\s*[-–—]\s*(\d{1,2})(?::(\d{2}))?\s*(?:uhr)?$/iu);
    let parsed=null;
    if(m){
      const sh=Number(m[1]),sm=Number(m[2]||0),
        eh=Number(m[3]),em=Number(m[4]||0);
      if(sh<24&&eh<24&&sm<60&&em<60&&sh*60+sm<eh*60+em)
        parsed={start:sh*60+sm,end:eh*60+em};
    }
    // Explicit Mon-Sun text cannot silently become weekday-only.
    if(/^mo(?:ntag)?\s*[-–]\s*so(?:nntag)?\s+/iu.test(value)&&
       !['daily','general'].includes(scope))parsed=null;
    scopes.get(scope).push({fact:f,parsed});
  }
  // For one usable schedule, two different fetched source pages are needed.
  const candidates=[],unresolved=[];
  for(const [scope,items] of scopes){
    const distinct=[...new Map(items.map(x=>[x.fact.source_url,x])).values()];
    if(distinct.length<2)continue;
    const times=new Set(distinct.map(x=>x.parsed?
      x.parsed.start+'-'+x.parsed.end:'unparseable'));
    if(times.size<2)continue;
    if(distinct.some(x=>!x.parsed)){
      unresolved.push({scope,reason:'ambiguous_or_qualified_time_range'});
      continue;
    }
    const start=Math.max(...distinct.map(x=>x.parsed.start));
    const end=Math.min(...distinct.map(x=>x.parsed.end));
    if(start>=end){
      unresolved.push({scope,reason:'no_common_open_window'});
      continue;
    }
    const format=n=>String(Math.floor(n/60)).padStart(2,'0')+':'+
      String(n%60).padStart(2,'0');
    candidates.push({kind:'opening_hours_overlap',
      value:format(start)+'–'+format(end)+' Uhr',scope,
      starts_at:format(start),ends_at:format(end),
      overlapping_minutes:end-start,conservative:true,
      different_original_hours:true,not_guaranteed_open:true,
      source_proofs:distinct.map(x=>({source_url:x.fact.source_url,
        page_sha256:x.fact.page_sha256,checked_at:x.fact.checked_at,
        supporting_quote:x.fact.supporting_quote,fact_id:x.fact.fact_id,
        original_value:x.fact.value}))});
  }
  // Never silently select just weekdays while conflicting weekend schedule
  // is also present; the editorial display handles only one scope.
  const guidance=candidates.length===1&&unresolved.length===0?
    candidates[0]:null;
  return {guidance,disagreement:candidates.length>0||unresolved.length>0,
    unresolved,source_hour_claims:original.length,
    publication_allowed:false};
}
function unsafeSentence(text,topics){
  if(topics.has('price')&&/(?:\b(?:eur|euro|thb|baht|ticketpreis|eintrittspreis|eintritt|preise?|gebühren?)\b|[€฿])/iu.test(text)&&/\d|(?:frei|kostenlos|gratis)/iu.test(text))return true;
  if(topics.has('opening_hours')&&/(?:\d{1,2}[:.]\d{2}\s*(?:uhr)?|\d{1,2}\s*uhr|\d{1,2}\s*[-–—]\s*\d{1,2}\s*uhr|täglich geöffnet|öffnungszeiten|öffnen um|schließen um|schließt um)/iu.test(text))return true;
  if(topics.has('booking')&&/\b(?:booking|reservation|book ahead|reservation required)\b|buchung|reservierung|voranmeldung/iu.test(text))return true;
  if(topics.has('access')&&/\b(?:accessible|access rules|admission requires)\b|zugangsregel|einlassbedingung/iu.test(text))return true;
  // Historical disagreements are contextual input to the existing editor,
  // not a reason to delete every dated sentence in unrelated history.
  return false;
}
function scrub(text,topics){
  if(typeof text!=='string'||topics.size===0)return text;
  return text.split(/(?<=[.!?])\s+/u)
    .filter(part=>!unsafeSentence(part,topics)).join(' ').trim();
}
function scrubCopy(copy,topics){
  if(!copy||typeof copy!=='object')return copy;
  const out={...copy};
  for(const k of ['summary_de','description_de','tip_de','highlight_de',
    'background_de','practical_de'])
    if(typeof out[k]==='string')out[k]=scrub(out[k],topics);
  return out;
}
// A structured local repair request, not a replacement for the independent
// editorial audit. Legacy scrub is only the last conservative export guard.
function repairPlan(copy,proof){
  if(!copy||typeof copy!=='object')return null;
  const c=proof?.conflict_resolution||{};
  const topics=new Set(c.unresolved_fields||[]);
  const affected=Object.keys(copy).filter(k=>typeof copy[k]==='string'&&
    scrub(copy[k],topics)!==copy[k]);
  if(!affected.length)return null;
  return {affected_sections:affected,
    unresolved_fields:[...topics].sort(),field_conflicts:c.field_conflicts||[],
    conservative_price_guidance:proof?.visitor_information?.price_guidance||null,
    conservative_opening_guidance:proof?.visitor_information?.opening_hours_guidance||null,
    affected_original_sections:Object.fromEntries(affected.map(k=>[k,copy[k]])),
    instruction:'Rewrite only the affected sections. Preserve unrelated specific information within those sections. Omit disputed operational claims from free prose; structured conservative guidance remains in its separate fields. Keep every unaffected section verbatim. Do not invent replacement details or seek extra sources for a noncritical conflict.'};
}
function applyRepair(prior,proposed,plan){
  if(!plan||!prior||!proposed)return proposed;
  return Object.fromEntries(Object.keys(prior).map(k=>[k,
    plan.affected_sections.includes(k)?proposed[k]:prior[k]]));
}
// Old paid audits may lack a choice. In that case the existing writer
// considers the available concrete alternatives; no fresh audit or search.
function editorialChoices(classified,audit,facts){
  const byId=new Map(facts.filter(f=>['identity','experience'].includes(f.kind))
    .map(f=>[f.fact_id,f]));
  return classified.flatMap((c,i)=>{
    if(!['background','other'].includes(c.topic))return [];
    const d=audit?.structured_conflicts?.[i];
    const choice=d?.description===c.text&&d.topic===c.topic?d.editorial_resolution:null;
    const ids=Array.isArray(choice?.fact_ids)?[...new Set(choice.fact_ids)]:[];
    const valid=ids.length>=2&&ids.every(id=>byId.has(id))&&
      ['prefer_supported','report_alternatives','different_contexts'].includes(choice?.mode)&&
      (choice.mode==='prefer_supported'?ids.includes(choice.preferred_fact_id):!choice.preferred_fact_id);
    // Evidence may change since the audit. Never reinstate a lost claim.
    if(!valid)return [{topic:c.topic,description:c.text,mode:'writer_choose_from_current_evidence',
      fact_ids:[],preferred_fact_id:null,additional_research_required:false}];
    return [{topic:c.topic,description:c.text,mode:choice.mode,fact_ids:ids,
      preferred_fact_id:choice.preferred_fact_id||null,rationale:choice.rationale||'',
      alternatives:ids.map(id=>{const f=byId.get(id);return {fact_id:id,kind:f.kind,value:f.value,
        scope:f.scope,source_url:f.source_url};}),additional_research_required:false}];
  });
}
function resolve({audit=null,facts=[],copy=null}={}){
  const messages=Array.isArray(audit?.contradictions)?
    audit.contradictions.filter(x=>typeof x==='string'):[];
  // Fresh audits supply structured semantic categories. Only archived legacy
  // audits need the old text classifier to keep safe resume compatibility.
  const typed=audit?.structured_conflicts;
  const classified=Array.isArray(typed)&&typed.length===messages.length&&
    typed.every((x,i)=>x.description===messages[i]&&
      ['place_identity_or_safety','price','opening_hours','booking','access','background','other'].includes(x.topic))?
    typed.map(x=>({text:x.description,topic:x.topic})):
    messages.map(text=>({text,topic:category(text)}));
  const critical=classified.some(x=>x.topic==='place_identity_or_safety');
  const topics=new Set(classified.map(x=>x.topic).filter(x=>x!=='place_identity_or_safety'));
  // Detect two contradictory exact prices independently of whether the
  // skeptic happened to mention that difference in its freeform prose.
  const usableFacts=(facts||[]).filter(f=>f.review_status!=='skeptic_rejected');
  const ranges=priceRanges(usableFacts);
  if(ranges.length)topics.add('price');
  const scopedPriceGuidance=ranges.find(x=>x.scope==='general')||
    ranges.find(x=>x.scope==='adult')||ranges[0]||null;
  const priceGuidance=visitorPriceOverview(scopedPriceGuidance,usableFacts);
  const hours=openingWindow(usableFacts);
  if(hours.disagreement)topics.add('opening_hours');
  const safeFacts=usableFacts.filter(f=>{
    if(f.review_status==='skeptic_rejected')return false;
    if(priceKinds.has(f.kind)&&ranges.some(range=>currencyAmount(f)?.scope===range.scope&&
       currencyAmount(f)?.currency===range.currency))return false;
    if(topics.has('price')&&!priceGuidance&&priceKinds.has(f.kind))return false;
    if(topics.has('opening_hours')&&f.kind==='opening_hours')return false;
    if(topics.has('booking')&&f.kind==='booking')return false;
    if(topics.has('access')&&f.kind==='access')return false;
    // The independent skeptic already rejected specifically unsupported
    // facts. Preserve remaining historical/descriptive claims and the
    // conflict context; the editor may express their common grounded core.
    return true;
  });
  const editorial=editorialChoices(classified,audit,safeFacts);
  return {facts:safeFacts,price_guidance:priceGuidance,
    editorial_choices:editorial,
    opening_hours_guidance:hours.guidance,
    opening_hours_unresolved:hours.unresolved,
    cleaned_copy:scrubCopy(copy,topics),critical,
    field_conflicts:classified.map(x=>({topic:x.topic,description:x.text})),
    unresolved_fields:[...topics].filter(t=>t!=='background'&&t!=='other'),
    excluded_fact_count:(facts||[]).length-safeFacts.length,
    other_facts_preserved:true,publication_allowed:false};
}
module.exports={category,currencyAmount,priceRanges,visitorPriceOverview,openingWindow,scrubCopy,repairPlan,applyRepair,resolve};

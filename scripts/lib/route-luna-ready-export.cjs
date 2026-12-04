'use strict';
// An actual importable deliverable, not a KPI about research attempts.
// No Supabase writes or automatic publication are performed.
const crypto=require('node:crypto');
const {inspect}=require('./route-luna-evidence-proof.cjs');
const unique=require('./route-luna-unique-ready.cjs');
const quality=require('./route-luna-quality-pass.cjs');
const adaptiveImages=require('./route-luna-adaptive-images.cjs');
const geography=require('./route-luna-geographic-reconciliation.cjs');
const conflicts=require('./route-luna-conflict-policy.cjs');
// L22 (new campaigns): presentation rules for the card, derived only from
// already accepted evidence; nothing new is asserted.
const NO_HOURS_DE='Keine bestätigten Öffnungszeiten';
const ARRIVAL=/(?:haltestelle|bus(?:linie)?\b|bahn|zug\b|schiff|fähre|kursschiff|seelinie|anleger|anlegestelle|landesteg|steg\b|parkpl|parken|parkhaus|zufahrt|anfahrt|anreise|zu fuss|zu fuß|fussweg|fußweg|uferweg|wanderweg|eingang|unterführung|station)/iu;
const ENTRY=/(?:saisonkarte|ticket|eintritt|kasse|drehkreuz|elektronisch|chip|karteninhaber|barrierefrei|wc\b|toilette|zahlung|bargeld)/iu;
function sentences(t){return String(t||'').split(/(?<=[.!?])\s+/u).map(x=>x.trim()).filter(Boolean);}
function overlap(a,b){
  const w=x=>new Set(String(x).toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu,' ').split(' ').filter(v=>v.length>=4));
  const A=w(a),B=w(b);if(!A.size)return 1;let n=0;for(const v of A)if(B.has(v))n++;return n/A.size;
}
// L23: visit duration as an honest guide value. A sourced duration wins;
// otherwise a conservative range for the place type, marked as estimate.
const DURATION_BY_TYPE=[
  [/(?:museum|gallery|galerie|exhibition|ausstellung)/iu,60,120],[/(?:castle|schloss|palace|burg|fortress)/iu,60,120],
  [/(?:zoo|aquarium|tierpark|freizeitpark|amusement)/iu,120,240],[/(?:beach|strandbad|lido|pool|bath|therme|swim)/iu,120,240],
  [/(?:boat|schiff|cruise|ferry)/iu,60,120],[/(?:nature_reserve|reserve|trail|forest|wald|wander)/iu,60,180],
  [/(?:park|garden|garten)/iu,45,90],[/(?:viewpoint|aussicht|tower|turm)/iu,15,45],[/(?:church|kirche|temple|chapel|kloster|monastery)/iu,20,45]];
function durationLabel(min,max){
  const f=m=>m%60===0?String(m/60):String(m/60).replace('.',',');
  return max<=60?`ca. ${min}–${max} Min.`:min>=60?`ca. ${f(min)}–${f(max)} Std.`:`ca. ${min} Min.–${f(max)} Std.`;
}
function durationEstimate(place,facts){
  const sourced=facts.find(f=>f.kind==='visit_duration');
  if(sourced)return {label_de:sourced.value,basis:'source',source_url:sourced.source_url||null};
  const sub=String(place?.experience?.sub||'');
  const hit=DURATION_BY_TYPE.find(([re])=>re.test(sub));
  return hit?{min_minutes:hit[1],max_minutes:hit[2],label_de:durationLabel(hit[1],hit[2]),basis:'place_type_estimate',is_estimate:true}:null;
}
// L24.7 (new campaigns): the visit duration follows the ACTUAL visit options.
// (1) a sourced duration of the general visit; (2) a sourced duration of a
// named visit option ("Führung: ca. 1,5 Std."), labelled with that option;
// (3) otherwise an estimate from the evidenced options (guided tour, trail
// length), capped by a short daily opening window; (4) otherwise the type
// range (extended). Every non-sourced value is explicitly an estimate.
// A self-guided "Rundgang"/"Besichtigung" is the general visit, not an option.
const OPTION=/(führung|tour|rundfahrt|schifffahrt|bootsfahrt|fahrt|workshop|kurs|vorführung|wanderung|guided)/iu;
const OPTION_LABEL={führung:'Führung',tour:'Tour',rundgang:'Rundgang',rundfahrt:'Rundfahrt',schifffahrt:'Schifffahrt',bootsfahrt:'Bootsfahrt',fahrt:'Fahrt',workshop:'Workshop',kurs:'Kurs',vorführung:'Vorführung',besichtigung:'Besichtigung',wanderung:'Wanderung',guided:'Führung'};
const GUIDED=/(?:führung|guided)/iu;
const num=x=>Number(String(x).replace(',','.'));
function minutesOf(text){
  const t=String(text||'');let m;
  if((m=t.match(/(\d+(?:[.,]\d+)?)\s*(?:-|–|bis)\s*(\d+(?:[.,]\d+)?)\s*(minuten|min\.?|stunden|std\.?|h)(?![\p{L}])/iu))){const k=/^(?:min)/iu.test(m[3])?1:60;return [num(m[1])*k,num(m[2])*k];}
  if((m=t.match(/(\d+(?:[.,]\d+)?)\s*(minuten|min\.?|stunden|std\.?)(?![\p{L}])/iu))){const v=num(m[1])*(/^min/iu.test(m[2])?1:60);return [v,v];}
  if((m=t.match(/\b(\d{1,2})[:.](\d{2})\s*(?:uhr)?\s*(?:-|–|bis)\s*(\d{1,2})[:.](\d{2})/iu))){const v=(+m[3]*60+ +m[4])-(+m[1]*60+ +m[2]);return v>0&&v<=600?[v,v]:null;}
  return null;
}
function labelFor(min,max){
  if(min!==max)return durationLabel(min,max);
  const f=m=>m%60===0?String(m/60):String(Math.round(m/6)/10).replace('.',',');
  return min<60?`ca. ${min} Min.`:`ca. ${f(min)} Std.`;
}
function openingWindowMinutes(facts){
  const spans=facts.filter(f=>f.kind==='opening_hours').flatMap(f=>[...String(f.value).matchAll(/\b(\d{1,2})(?:[:.](\d{2}))?\s*(?:uhr)?\s*(?:-|–|bis)\s*(\d{1,2})(?:[:.](\d{2}))?\s*uhr/giu)]
    .map(m=>(+m[3]*60+ +(m[4]||0))-(+m[1]*60+ +(m[2]||0)))).filter(v=>v>0&&v<=1440);
  return spans.length?Math.max(...spans):null;
}
// Specific activity types first, so "water_park" is not read as a garden.
const DURATION_BY_TYPE_L24=[[/(?:water_park|rental|verleih|sup\b|kayak|kanu)/iu,60,180],[/(?:outdoor_activity|kletter|climb|adventure)/iu,120,180],
  ...DURATION_BY_TYPE,[/(?:heritage|historic|denkmal|monument|hofanlage|farm|ruin|archaeolog)/iu,45,90],[/(?:coast|ufer|promenade|seepark|lake)/iu,45,90]];
function durationEstimateL24(place,facts){
  const dur=facts.filter(f=>f.kind==='visit_duration').map(f=>({f,min:minutesOf(f.value),option:(OPTION.exec(String(f.scope||'')+' '+f.value)||[])[1]}));
  const general=dur.find(x=>!x.option);
  if(general)return {...(general.min?{min_minutes:general.min[0],max_minutes:general.min[1],label_de:labelFor(...general.min)}:{label_de:general.f.value}),basis:'source',source_url:general.f.source_url||null};
  const sourcedOption=dur.find(x=>x.min)||facts.filter(f=>['performance_schedule','booking','admission_price','experience'].includes(f.kind)&&GUIDED.test(String(f.scope||'')+' '+f.value))
    .map(f=>({f,min:minutesOf(f.value),option:(OPTION.exec(String(f.scope||'')+' '+f.value)||[])[1]})).find(x=>x.min&&x.option);
  if(sourcedOption){
    const name=OPTION_LABEL[String(sourcedOption.option).toLowerCase()]||'Angebot';
    return {min_minutes:sourcedOption.min[0],max_minutes:sourcedOption.min[1],label_de:name+': '+labelFor(...sourcedOption.min),basis:'source',
      scope:'visit_option',visit_option:name,source_url:sourcedOption.f.source_url||null};
  }
  const window=openingWindowMinutes(facts);
  const cap=([lo,hi])=>window&&window<hi?[Math.min(lo,window),window]:[lo,hi];
  const guided=facts.some(f=>GUIDED.test(String(f.scope||'')+' '+f.value));
  if(guided){const [lo,hi]=cap([60,90]);return {min_minutes:lo,max_minutes:hi,label_de:labelFor(lo,hi),basis:'visit_options_estimate',is_estimate:true,visit_options:['guided_tour'],...(window&&window<90?{capped_by_opening_window:true}:{})};}
  const sub=String(place?.experience?.sub||'');
  const hit=DURATION_BY_TYPE_L24.find(([re])=>re.test(sub));
  if(!hit)return null;
  const [lo,hi]=cap([hit[1],hit[2]]);
  return {min_minutes:lo,max_minutes:hi,label_de:labelFor(lo,hi),basis:'place_type_estimate',is_estimate:true,...(window&&window<hit[2]?{capped_by_opening_window:true}:{})};
}
// L23: cost level only from evidence; exact prices get their own section.
const FREE=/(?:kostenlos|kostenfrei|gebührenfrei|eintritt\s+frei|freier\s+eintritt|frei\s+zugänglich|free\s+(?:admission|entry|of\s+charge))/iu;
const PAID=/(?:\d+(?:[.,]\d{1,2})?\s*(?:€|eur|chf|fr\.|euro|franken)|(?:€|chf)\s*\d)/iu;
function costInfo(facts,price){
  const priced=facts.filter(f=>['admission_price','price'].includes(f.kind)&&PAID.test(f.value));
  const tickets=facts.some(f=>f.kind==='booking'&&/(?:ticket|fahrkarte|eintrittskarte)/iu.test(f.value));
  const free=facts.some(f=>['access','admission_price','price','booking'].includes(f.kind)&&FREE.test(f.value));
  const level=priced.length||price||tickets?'paid':free?'free':null;
  return {level,prices:[...(price?.value?[price.value]:[]),...priced.map(f=>f.value)].filter((v,i,a)=>a.indexOf(v)===i)};
}
function syncCompleteness(visit){
  const c=visit.completeness,shown=k=>Boolean(visit[k]&&typeof visit[k]==='object'&&typeof visit[k].value==='string'&&visit[k].value.trim()&&visit[k].source_url);
  const changed=Object.keys(c.field_status).filter(k=>c.field_status[k]==='unknown'&&shown(k));
  if(!changed.length)return;
  for(const k of changed)c.field_status[k]='source_evidence_not_officially_confirmed';
  if(Array.isArray(c.unknown_fields))c.unknown_fields=c.unknown_fields.filter(k=>!changed.includes(k));
  if(Array.isArray(c.relevant_unconfirmed_fields)){
    c.relevant_unconfirmed_fields=c.relevant_unconfirmed_fields.filter(k=>!changed.includes(k));
    const labels={access:'Zugang',opening_hours:'Öffnungszeiten',admission:'Eintrittspreise',booking:'Reservierung',visit_duration:'Besuchsdauer',restrictions:'Einschränkungen'};
    const missing=c.relevant_unconfirmed_fields.filter(k=>labels[k]);
    c.practical_notice_de=missing.length?missing.map(k=>labels[k]).join(', ')+': nicht eindeutig verifiziert. Vor dem Besuch bei der offiziellen Stelle prüfen.':null;
  }
  c.source_evidence_fields=changed;
}
function applyCardRules(card,proof,place=null,{resilient=false}={}){
  const c=card.content,others=[c.summary,c.description,c.highlight,c.visitor_tip].filter(Boolean).join(' ');
  // "Vor dem Besuch" only with information not already shown elsewhere.
  const kept=sentences(c.before_visit).filter(x=>overlap(x,others)<0.6);
  if(kept.length)c.before_visit=kept.join(' ');else delete c.before_visit;
  if(!card.visit.opening_hours)c.hours_display_de=NO_HOURS_DE;
  // "So findest du den Ort" only for genuine arrival help, never entry rules.
  const arrival=(card.evidence.source_facts||[]).filter(f=>f.kind==='access'&&ARRIVAL.test(f.value)&&!ENTRY.test(f.value)).map(f=>f.value);
  if(arrival.length)c.arrival_note_de=[...new Set(arrival)].slice(0,3).join(' ');
  if(proof.official_website?.url)card.links={official_website:proof.official_website.url,official_website_basis:proof.official_website.basis};
  const facts=card.evidence.source_facts||[];
  const duration=resilient?durationEstimateL24(place,facts):durationEstimate(place,facts);
  if(duration)card.visit.duration_estimate=duration;
  const cost=costInfo(facts,proof.visitor_information?.price_guidance||null);
  if(cost.level)card.visit.cost_level=cost.level;
  if(cost.prices.length){
    c.prices_de=cost.prices.join(' • ');
    // Prices are shown once, in their own section, not again under "Vor dem Besuch".
    if(c.before_visit){const kept=sentences(c.before_visit).filter(x=>!cost.prices.some(v=>overlap(x,v)>=0.6)&&!/^(?:preisorientierung|eintritt)/iu.test(x));if(kept.length)c.before_visit=kept.join(' ');else delete c.before_visit;}
  }
  const best=String(c.enriched_sections?.best_time_de||'').trim();
  if(best&&overlap(best,[others,c.before_visit||''].join(' '))<0.6)c.best_time_de=best;
  card.card_content_rules='LUNA_CARD_CONTENT_RULES_V1';
}
function readyCard(place,row,proof){
  if(!proof?.automatic_card_ready||
     row?.status!=='ready_for_import'||
     row?.auto_release_gate?.proof_digest!==proof.proof_digest||
     !Array.isArray(proof.pictures?.candidates_with_proof)||
     proof.pictures.candidates_with_proof.length<
       adaptiveImages.requiredForProof(row,proof)||
     !proof.pictures.cover_photo)return null;
  if(place.gallery_requirements&&!adaptiveImages.hasProofGallery(row,proof,place)||adaptiveImages.requirementsEnabled(row)&&!place.gallery_requirements)return null;
  if(!Number.isFinite(place.latitude)||!Number.isFinite(place.longitude))return null;
  const sections=conflicts.scrubCopy(row?.quality_enrichment?.sections,
    new Set(proof.conflict_resolution?.unresolved_fields||[]));
  const premium=quality.editorialApproved(row,proof)&&quality.safeSections(sections)&&
    JSON.stringify(sections)===JSON.stringify(row?.quality_enrichment?.sections);
  const certified=geography.validReview(row.geographic_reconciliation,place)?
    row.geographic_reconciliation:null;
  const summary=proof.visitor_safe_copy||row.extraction?.proposed_copy;
  if(!summary?.summary_de||!summary?.description_de||
     typeof summary?.tip_de!=='string')return null;
  const ordered=[proof.pictures.cover_photo,...proof.pictures.candidates_with_proof
    .filter(x=>x.id!==proof.pictures.cover_photo.id)];
  const factList=proof.visitor_information.accepted_fact_proofs;
  if(!factList?.length&&!proof.visitor_information?.price_guidance&&
     !proof.visitor_information?.opening_hours_guidance&&
     proof.card_tier!=='image_led')return null;
  function entry(kinds){
    const matched=[...new Map(factList.filter(x=>kinds.includes(x.kind))
      .map(x=>[JSON.stringify([x.kind,x.value,x.scope]),x])).values()];
    if(matched.length<=1)return matched[0]||null;
    // Preserve all accepted seasonal/group-specific clauses in the display.
    // The full original provenance remains separately in evidence.source_facts.
    return {kind:matched[0].kind,scope:'multiple_verified_scopes',
      value:matched.map(x=>x.value).join(' • '),
      ...(matched.every(x=>x.source_url===matched[0].source_url)?{source_url:matched[0].source_url}:{}),
      components:matched};
  }
  const price=proof.visitor_information?.price_guidance||null;
  const hours=proof.visitor_information?.opening_hours_guidance||null;
  const hoursScopeLabels={daily:'täglich',general:'',weekday:'werktags',
    weekend:'am Wochenende',monday:'montags',tuesday:'dienstags',
    wednesday:'mittwochs',thursday:'donnerstags',friday:'freitags',
    saturday:'samstags',sunday:'sonntags'};
  const hoursLabel=hours?('Vorsichtiges Besuchszeitfenster'+
    (hoursScopeLabels[hours.scope]?' '+hoursScopeLabels[hours.scope]:'')+
    ': '+hours.value+' (gemeinsamer Bereich abweichender Öffnungszeiten; '+
    'vor Besuch prüfen).'):null;
  const priceLabel=price?('Preisorientierung '+(
    price.scope==='general'?'':price.scope==='adult'?'für Erwachsene ':
    price.scope==='child'?'für Kinder ':price.scope==='student'?'für Studierende ':
    price.scope==='mixed_visitor_groups'?'je nach Besuchergruppe ':
    'für die angegebene Besuchergruppe ')+price.value+
    ' (unterschiedliche Angaben; vor Besuch prüfen).'):null;
  const card={schema:1,card_state:proof.card_tier==='image_led'?
    'image_led_evidence_checked_ready_for_import':'evidence_checked_ready_for_import',
    content_profile:proof.card_tier==='image_led'?
      proof.image_led_eligibility?.profile||'image_led':'source_verified',
    editorial_review_status:premium?
      'independently_audited':'machine_evidence_only',
    human_review_required:true,
    title:place.name,original_name:place.original_name||place.name,
    place_ref:place.candidate_ref,
    ...(place.primary_category&&place.experience?{
      category:{primary:place.primary_category,
        main:place.experience.main,sub:place.experience.sub,
        classification_source:'luna_proposal_requires_editorial_review',
        human_confirmed:false}}:{}),
    geography:{country_code:place.country_code,latitude:place.latitude,
      longitude:place.longitude,region:certified?
        certified.corrected_region:place.region||null,
      city:certified?certified.corrected_city:place.city||null,
      // The original research package and the observed administrative
      // province are independent reporting dimensions. Neither changes
      // immutable candidate IDs, payments or the human-unverified map pin.
      research_package_region:place.region||null,
      verified_geographic_region:certified?certified.corrected_region:null,
      verified_geographic_region_evidence_version:certified?certified.schema:null,
      verified_geographic_region_status:certified?
        'named_primary_source_address_checked':'not_separately_verified',
      map_pin_human_verification_status:'pending',
      independent_premium_quality_audit_status:premium?'passed':'not_passed',
      ...(certified?{
        provenance:'fetched_primary_source_geographic_correction',
        original_candidate_region:place.region,
        original_candidate_city:place.city||null,
        original_paid_candidate_unchanged:true,
        map_pin_human_verification_required:true,
        province_primary_sources:certified.original_pages.map(x=>({
          url:x.url,page_sha256:x.page_sha256,checked_at:x.checked_at}))
      }: {})},
    content:{locale:'de',
      summary:premium?
        sections.summary_de:summary.summary_de,
      description:premium&&
        sections.background_de?
        sections.background_de:summary.description_de,
      visitor_tip:premium?
        sections.tip_de:summary.tip_de,
      ...(premium?
        {enriched_sections:sections,
         highlight:sections.highlight_de,
         before_visit:[sections.practical_de,priceLabel,hoursLabel].filter(Boolean).join(' ')}: {})},
    images:ordered.slice(0,5).map((image,i)=>({
      cover:i===0,view:image.view,
      // L26.5/L27: the named visible distinctive feature of the cover (new campaigns only).
      ...(i===0&&typeof image.cover_distinctive_feature==='string'?{cover_distinctive_feature:image.cover_distinctive_feature}:{}),
      file_page:image.source_url,asset_url:image.asset_url,preview_url:image.preview_url,
      license:image.license,license_url:image.license_url,
      author:image.author,attribution:image.attribution,
      file_sha1:image.image_sha1,checked_at:image.checked_at,
      // L28.1: Flickr via Openverse keeps its licence record (evidence at acquisition).
      ...(['openverse_flickr','pixabay'].includes(image.provider)&&image.license_record?{provider:image.provider,license_record:image.license_record}:{}),
      rights_basis:image.provider==='openverse_flickr'?'Openverse index record of the Flickr photo licence (stored at acquisition) and Luna visual assessment':
        image.provider==='pixabay'?'Pixabay Content License (API record stored at acquisition), shown only from our mirrored copy, and Luna visual assessment':
        image.license_source==='human_checked_original_file_and_license'?
        'Human-checked original publisher file-level license and Luna visual assessment':
        'Commons original file metadata and Luna visual assessment',
      license_conditions_must_be_preserved:true})),
    visit:{access:entry(['access']),
      opening_hours:hours?{kind:'opening_hours_overlap',value:hours.value,
        scope:hours.scope,starts_at:hours.starts_at,ends_at:hours.ends_at,
        conservative:true,not_guaranteed_open:true,
        note:'Gemeinsames Zeitfenster unterschiedlicher Quellen; vor Besuch prüfen'}:
        entry(['opening_hours']),
      admission:price?{kind:'price_range',value:price.value,
        scope:price.scope,currency:price.currency,approximate:true,
        ...(price.covered_scopes?{covered_scopes:price.covered_scopes}:{}),
        not_a_guaranteed_admission_price:true}:
        entry(['admission_price','price']),
      booking:entry(['booking']),visit_duration:entry(['visit_duration']),
      dress_code:entry(['dress_code']),restrictions:entry(['restrictions']),
      minimum_spend:entry(['minimum_spend']),performance_schedule:entry(['performance_schedule']),
      event_date:entry(['event_date']),
      status:proof.card_tier==='image_led'?'unknown_not_asserted':'source_evidence_only',
      unknown_fields_are_not_zero_or_free:true,
      neither_free_access_nor_unrestricted_hours_implied:true},
    image_led_info_status:proof.card_tier==='image_led'?
      'No current operating information established; no free or unrestricted access implied':null,
    evidence:{photo_requirement:adaptiveImages.exportRequirement(row,proof),
      source_facts:factList,
      price_range_original_proofs:price?.source_proofs||[],
      opening_hours_original_proofs:hours?.source_proofs||[],
      field_conflict_review:proof.conflict_resolution||null,
      image_led_independent_luna_audit:proof.card_tier==='image_led'?row.image_led_audit:null,
      original_pages_checked:proof.visitor_information.original_pages_fetched,
      machine_gate_version:proof.machine_release_policy,
      proof_digest:proof.proof_digest,
      legal_warranty:false,human_editorial_signoff:false},
    published:false,publication_allowed:false};
  const improvements=require('./route-luna-r7-improvements.cjs');
  if(improvements.enabled(row)){
    // Do not export seasonal or multi-stop experiences as permanent POIs.
    if(improvements.special(place))return null;
    card.visit.completeness=improvements.visitorCompleteness(card.visit,require('./route-luna-site-policy.cjs').visitorProfileEnabled(row)?proof:null,{requireAssessment:require('./route-luna-site-policy.cjs').visitorProfileEnabled(row)});
    // L30.5 (open-evidence campaigns): a field the card SHOWS from a cited
    // source is not "unknown"; it is marked as source evidence that no
    // official/operator page confirmed (the strict official assessment stays).
    if(row?.open_policy!==undefined&&card.visit.completeness?.field_status)syncCompleteness(card.visit);
    if(card.visit.completeness.practical_notice_de&&proof.card_content_rules!==true)card.content.before_visit=[card.content.before_visit,card.visit.completeness.practical_notice_de].filter(Boolean).join(' ');
  }
  if(proof.card_content_rules===true)applyCardRules(card,proof,place,{resilient:row?.resilience_policy!==undefined});
  if(place.gallery_requirements&&!adaptiveImages.validExportRequirement(card))return null;
  return card;
}
function readyExport(pool,rows,proofs,{goal=5}={}){
  const cards=[],duplicates=[];
  const provisional=[];
  for(let i=0;i<rows.length;i++){
    const p=pool.candidates[i];
    if(p&&rows[i]&&!rows[i].not_started)require('./route-luna-site-policy.cjs').assertVisitorRowPolicy(rows[i],pool);
    const card=p?readyCard(p,rows[i],proofs[i]):null;
    if(!card)continue;
    const original=provisional.find(x=>unique.samePlace(p,pool.candidates[x.index]));
    if(original){duplicates.push({place_ref:card.place_ref,
      canonical_ref:original.card.place_ref});continue;}
    provisional.push({index:i,card});cards.push(card);
  }
  const digest=crypto.createHash('sha256').update(JSON.stringify(cards)).digest('hex');
  return {schema:1,engine:'route-luna-evidence-ready-cards-v1',
    goal,ready_count:cards.length,excluded_duplicate_refs:duplicates,
    source_verified_count:cards.filter(x=>x.content_profile==='source_verified').length,
    image_led_count:cards.filter(x=>x.card_state.startsWith('image_led_')).length,
    // Machine evidence alone is insufficient for a high-quality card order.
    machine_ready_to_import:cards.length>=goal,
    ready_to_import:cards.filter(x=>x.editorial_review_status===
      'independently_audited').length>=goal,
    premium_ready_count:cards.filter(x=>x.editorial_review_status===
      'independently_audited').length,
    editorial_review_still_required:cards.some(x=>x.editorial_review_status!==
      'independently_audited'),
    human_and_legal_signoff_required:true,
    publication_performed:false,
    legal_notice:'Original Commons license conditions, attribution and third-party rights remain binding. Automatic checks cannot offer legal warranties.',
    export_sha256:digest,cards};
}
module.exports={syncCompleteness,durationEstimate,durationEstimateL24,minutesOf,costInfo,applyCardRules,NO_HOURS_DE,readyCard,readyExport};

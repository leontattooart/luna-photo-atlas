'use strict';
// PHASE TWO only: the five UNIQUE evidence-ready cards already exist.
// Quality is a separately audited outcome; reaching a minimum is not completion.
// No network on import. No automatic publication and no untracked cost.
const fs=require('node:fs'),path=require('node:path');
const {atomic,read}=require('../route-area-review.cjs');
const editor=require('./route-editorial-ai.cjs');
const ai=require('./route-area-ai.cjs');
const unique=require('./route-luna-unique-ready.cjs');
const sourceAi=require('./route-area-ai.cjs');
const completion=require('./route-luna-complete-place.cjs');
const proof=require('./route-luna-evidence-proof.cjs');
const searchFirewall=require('./route-luna-web-search-firewall.cjs');
const sitePolicy=require('./route-luna-site-policy.cjs');
const sourceCache=require('./route-luna-source-cache.cjs');
const continuity=require('./route-luna-safe-continuation.cjs');
const excerpts=require('./route-luna-source-excerpts.cjs');
const information=require('./route-luna-information-plan.cjs');
const knowledge=require('./route-luna-knowledge-base.cjs');
const scheduling=require('./route-luna-completion-budget.cjs');
const contextPacket=require('./route-luna-context-packet.cjs');
const conflicts=require('./route-luna-conflict-policy.cjs');
const MODEL='gpt-6-luna';
const REQUIRED=['summary_de','highlight_de','background_de','practical_de','tip_de'];
const copySchema={type:'object',additionalProperties:false,properties:
  Object.fromEntries(REQUIRED.map(k=>[k,{type:'string'}])),required:REQUIRED};
// L23 (new campaigns): optional grounded "best time to visit" section.
const CARD_FIELDS=[...REQUIRED,'best_time_de'];
const cardCopySchema={type:'object',additionalProperties:false,properties:
  Object.fromEntries(CARD_FIELDS.map(k=>[k,{type:'string'}])),required:CARD_FIELDS};
const copySchemaFor=checked=>checked?.card_content_rules===true?cardCopySchema:copySchema;
const auditSchema={type:'object',additionalProperties:false,properties:{
  decision:{type:'string',enum:['approve','needs_more_information','needs_rewrite']},
  sufficient_information:{type:'boolean'},
  distinct_sections:{type:'boolean'},
  consumer_useful:{type:'boolean'},
  repeated_information:{type:'array',items:{type:'string'}},
  missing_topics:{type:'array',items:{type:'object',additionalProperties:false,
    properties:{topic:{type:'string',enum:['distinctive_place_context',
      'history_or_nature_context','visitor_experience']},
      question:{type:'string'},why_useful_for_visitor:{type:'string'},
      purpose:{type:'string',enum:['new_visitor_information','resolve_noncritical_dispute']}},
    required:['topic','question','why_useful_for_visitor','purpose']}},
  notes:{type:'string'}
},required:['decision','sufficient_information','distinct_sections',
  'consumer_useful','repeated_information','missing_topics','notes']};
const sourceCoverageSchema={type:'object',additionalProperties:false,
  properties:{answers_question:{type:'boolean'},
    supporting_item_ids:{type:'array',items:{type:'string'}},
    reason:{type:'string'}},
  required:['answers_question','supporting_item_ids','reason']};
// A cheap semantic *question-answerability* step, NOT a factual approval.
// Its result only chooses whether to use already saved source text or pay
// for ONE new web search; the independent Premium auditor still has veto.
function semanticCoverageCall(place,feedback,candidates,sections={}){
  return makeCall('route_luna_original_context_semantic_coverage',sourceCoverageSchema,
    'Prüfe als unabhängiger Recherche-Assistent: Beantworten die wörtlich aus der ORIGINALSEITE entnommenen und mit URL/ID versehenen Passagen tatsächlich die KONKRETE offene Frage? Prüfe Bedeutung, nicht gemeinsame Schlüsselwörter. Beantworte mit false, wenn die Passagen bloß allgemein, thematisch benachbart, aus einem anderen Ort oder bereits in den vorhandenen Kartentexten verwendet sind. Bei true nenne mindestens eine exakte vorhandene Beleg-ID aus supporting_item_ids. Nur Beleg-IDs aus der Eingabe verwenden. Keine neuen Fakten, keine Quellen erfinden, keine aktuellen Öffnungszeiten/Preise/Zugänge aus ungeprüften Texten übernehmen. Das Ergebnis ist NUR eine Suchentscheidung, keine Fakten- oder Veröffentlichungsfreigabe. JSON.',
    {place:{name:place.name,city:place.city,country_code:place.country_code},
      missing_information_question:feedback.question,
      existing_card_sections:sections,
      original_page_passages:candidates.map(x=>({
        id:x.id,text:x.text,source_url:x.source_url,
        evidence_status:x.evidence_status,...(x.context_region?{context_region:x.context_region}:{})}))},700);
}
function makeCall(name,schema,instructions,data,tokens=1200){
  const payload={model:MODEL,store:false,reasoning:{effort:'low'},
    max_output_tokens:tokens,instructions,
    input:[{role:'user',content:JSON.stringify(data)}],
    text:{format:{type:'json_schema',name,strict:true,schema}}};
  return {payload,request_sha256:ai.hash(JSON.stringify({
    prompt_version:'luna-five-quality-pass-1',payload})),
    reservation_usd:editor.expectedTextRequestUsd(payload)};
}
function photos(p){return (p?.pictures?.candidates_with_proof||[]).slice(0,5)
  .map(x=>({view:x.view,scene:x.model_explanation,file_title:x.file_title}));}
function facts(p){return (p?.visitor_information?.accepted_fact_proofs||[])
  .map(x=>({fact_id:x.fact_id,kind:x.kind,value:x.value,scope:x.scope,
    source_url:x.source_url,checked_at:x.checked_at}));}
const publisherProvenance=require('./route-luna-source-provenance.cjs');
function sourceLeads(root,dir,place){
  // Reuse already-fetched named pages. One source is enough to guide a
  // cautious descriptive claim; never upgrade it to a precise live fact.
  const records=completion.sourceReport(dir,place).sources||[];
  return excerpts.forPlace(records,place,{maxPages:3}).map(x=>({
    ...x,publisher_role:publisherProvenance.classify(x.source_url,place,
      records.find(r=>r.source_url===x.source_url)||null),
    publisher_claims_must_be_independently_checked:true
  }));
}
function revisionDiagnoses(audit={}){
  // General revision guidance, not an interpretation of reviewer wording.
  // The complete original audit and draft are already sent to the same editor.
  const tags=['do_not_infer_more_precise_time_or_fee_than_accepted_fact',
    'remove_generic_visitor_advice_without_local_value',
    'avoid_unsourced_comparisons','keep_geography_for_independent_skeptic_review'];
  if((audit.repeated_information||[]).length)
    tags.push('replace_repeated_information_with_different_supported_observation');
  return tags;
}
// A repeated critique under unchanged proof is not a new repair strategy.
// Distinct diagnostics or changed original evidence can open another repair.
function repairKey(row,checked){
  const q=row.quality_enrichment||{};
  const normalize=x=>String(x||'').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();
  const critique=q.conflict_repair?{conflict_repair:q.conflict_repair}:q.audit?{decision:q.audit.decision,notes:normalize(q.audit.notes),
    repeated:(q.audit.repeated_information||[]).map(normalize).sort(),
    topics:(q.audit.missing_topics||[]).map(x=>normalize(x.question)).sort()}:{format:'invalid_sections'};
  return ai.hash(JSON.stringify({critique,proof:editorialEvidenceDigest(checked),
    ...(q.evidence_change?.revision_identity?{changed_editorial_identity:q.evidence_change.revision_identity}:{}),
    context:(row.knowledge_base?.knowledge_items||[]).map(x=>x.id).sort()}));
}
function canRepairCopy(row,checked){
  const q=row?.quality_enrichment||{};
  if(!row?.strategy_based_research)return (q.revisions||0)<2||Boolean(q.evidence_change);
  if(q.repair_pending)return true;
  return !(q.repair_keys||[]).includes(repairKey(row,checked));
}
function existingPaidCopy(dir,kind){
  // Existing paid response is authoritative after a crash. The new revised
  // prompt fingerprint must not cause a duplicate provider request.
  const file=path.join(dir,'paid-calls.json');
  if(!fs.existsSync(file))return null;
  const ledger=read(file);
  const matches=Object.entries(ledger?.entries||{}).filter(([,x])=>x?.kind===kind);
  if(!matches.length)return null;
  if(matches.length!==1)throw Error('FINANCIAL_STATE_UNSAFE duplicate copy stage');
  const [request_sha256,entry]=matches[0];
  if(entry.status==='settled'&&entry.response?.output)
    return {status:'settled',output:entry.response.output,request_sha256,reused_historic_charge:true};
  if(entry.status==='settled_unusable')
    return {status:'unusable_paid',request_sha256,error:'Previously settled unusable copy response'};
  return {status:'reserved_unknown',error:'Historic paid copy unresolved; manual settlement required'};
}
async function paidFeedbackStage(root,dir,stage,build,schema,pay,enabled){
  const old=existingPaidCopy(dir,stage);
  if(!old)return pay(root,dir,stage,build());
  if(!enabled||!['settled','unusable_paid'].includes(old.status))return old;
  const recovery=require('./route-luna-unusable-recovery.cjs');
  if(old.status==='settled'&&recovery.matchesSchema(old.output,schema))return old;
  const repaired=recovery.priorCorrection(dir,stage,old.request_sha256);
  if(repaired)return repaired.status==='settled'&&!recovery.matchesSchema(repaired.output,schema)?
    {status:'unusable_paid',error:'Accounted D7 correction remains structurally unusable'}:repaired;
  return recovery.recover(root,dir,stage,build(),pay.d7Raw||pay,{previous:old});
}
function copyCall(place,row,checked,sourceHints=[],{budgetUsd}={}){
  const build=maxBytes=>makeCall('route_distinct_five_section_card',copySchemaFor(checked),
    'Du bist Reisejournalist und erstellst eine hochwertige Ortskarte auf Grundlage realer Fotos und unabhängig geprüfter Fakten. Das JSON hat fünf mögliche Inhaltsfelder, aber nur Einstieg und Besonderheit müssen befüllt sein. Alle anderen dürfen leer bleiben, wenn keine zusätzliche nützliche und belegte Aussage verfügbar ist. Qualitätsgrundregel: Jeder befüllte Bereich bringt eine neue Information; kein Fotobefund und keine Besucherhandlung darf wiederholt werden. Wähle vor dem Schreiben unterschiedliche belegte Aussagen aus; wenn ein Bereich nicht belegt ist, die verfügbaren Fakten nicht aufblasen und keinen Vergleich mit anderen Orten erfinden. Schreibe natürlich, spezifisch, weder KI-Floskeln noch angebliche persönliche Beobachtungen. summary_de: ein kurzer einladender Einstieg, 1 bis 2 Sätze. highlight_de: genau die einzigartige Besonderheit, NICHT den Einstieg in anderen Worten wiederholen. background_de: ein interessanter historischer/kultureller Hintergrund, wenn accepted_source_facts ODER ein benannter original_page_hint ihn plausibel stützen; dann vorsichtig, faktengetreu und OHNE sichtbare Quellenzuordnung formulieren, sonst leerer String. practical_de: nur konkrete belegte und hilfreiche Vorbereitung, sonst leerer String. tip_de: ein individuell hilfreicher, anderer Tipp aus den Fotos oder akzeptierten Fakten, sonst leerer String. Keine Wiederholung zwischen diesen Bereichen. Keine präzisen aktuellen Uhrzeiten, Preise, Zugänge oder Sicherheitsbehauptungen ohne passende akzeptierte Fakten. Plausible, weniger kritische Hintergrund- oder Erlebnisdetails dürfen nur bei guter Orts- und Quellenzuordnung in die Karte; Quellenangaben, Domains, URLs, Fußnoten, Referenznummern und Floskeln wie laut Betreiber oder laut Quelle gehören NICHT in sichtbare Besuchstexte. Wenn eine Behauptung ohne sichtbare Quellenzuordnung irreführend wäre, verwende bei unwesentlichen, konkret belegten Konflikten eine kurze natürliche Unsicherheitskennzeichnung oder nenne die konkreten Alternativen; bei riskanten unbelegten Aussagen lasse sie weg. Fehlende Werte nicht als technisch klingende Unsicherheitswarnungen verkaufen. KEINE Behauptung über ein angebliches Besucher-Eingangstor aus POI-Koordinaten. Die Bilder sind real geprüft; berichte nicht, als wärst du selbst dort gewesen. Eine namentlich passende Reiseseite ist KEIN verifizierter Betreiber und keine verlässliche Quelle für aktuelle Besucherzeiten oder Eintritt. Prüfe publisher_role; auch behauptete Betreiber-URLs sind nur vorläufig. Quellen sind interne Datensätze für die unabhängige Prüfung, niemals Teil des sichtbaren Kartentextes. Bei Streit über einzelne Angaben die übrigen belegten Inhalte ausdrücklich erhalten. Bei widersprüchlichen historischen Jahreszahlen oder anderen unwesentlichen Details konkrete belegte Angaben BEVORZUGEN, nicht pauschal streichen oder verallgemeinern. Nutze disputed_facts_resolution.editorial_choices: prefer_supported = die ausgewählte konkrete Angabe verwenden, bei verbleibender Unsicherheit kurz natürlich kennzeichnen (z. B. vermutlich 1925); report_alternatives = bei echtem Gleichstand beide konkreten Angaben nennen (z. B. Die Eröffnung wird auf 1925 oder 1940 datiert); different_contexts = Ereignisse und Zeitpunkte korrekt auseinanderhalten. Bei älteren Audits ohne Auswahl entscheide anhand vorhandener Belege selbst. Unstrittige Angaben aus allen Quellen behalten. Keine erfundene Zahl, keine willkürliche Wahl, kein Ersatz durch schwammige Zeiträume, keine Zusatzrecherche allein wegen unwesentlicher Widersprüche. Der frühere Entwurf ist kein Beleg und darf die ausgewählte Angabe nicht überschreiben. Eine gekennzeichnete Preisspanne für unterschiedliche Besuchergruppen darf nicht als Preis für Erwachsene ausgegeben werden. Verwende strittige genaue Preise oder Öffnungszeiten nicht. Ist conservative_admission_range vorhanden, darfst du sie als ungefähre Preisspanne für die ausgewiesene Besuchergruppe in practical_de nennen und musst sie als Orientierung, nicht als Garantie formulieren. Ist conservative_opening_window vorhanden, darfst du nur diese konservative Überschneidung der belegten Öffnungszeiten als Besuchsorientierung nennen, niemals die unterschiedlichen Originalzeiten als Gewissheit oder eine Öffnungsgarantie. In Besuchertexten keine Quellen und keine technischen Prüfanmerkungen. Gebe nur JSON zurück.',
    {place:place.name,local_name:place.original_name,city:place.city,
      experience_category_hint_unverified:place.primary_category||null,
      experience_subcategory_hint_unverified:place.experience?.sub||null,
      // Preliminary prose is a lead, not a mandatory rewrite target. For
      // a revision the exact rejected premium draft below is sufficient.
      original_machine_ready_copy:row.quality_enrichment?.sections?null:row.extraction?.proposed_copy||null,
      targeted_information_feedback:row.quality_enrichment?.research_feedback||null,
      changed_evidence_revision:row.quality_enrichment?.evidence_change||null,
      ...(row.strategy_based_research===true?{structured_operational_conflict_repair:row.quality_enrichment?.conflict_repair||null,
        separate_structured_operations_from_prose:(checked?.conflict_resolution?.unresolved_fields||[]).length>0,
        operational_conflict_instruction:'When a visitor field has unresolved conflict, preserve any safe guidance in separate structured fields only. Do not repeat disputed operational details or price/time ranges in prose. Follow the structured repair plan and preserve all unaffected sections verbatim.'}:{}),
       section_role_contract:{
        summary_de:'Einführung und Bedeutung des Orts, keine praktischen Tipps',
        highlight_de:'Eine konkrete einzigartige sichtbar belegte Besonderheit',
        background_de:'Nur andersartige ausdrücklich belegte Geschichte/Kultur oder leer',
        practical_de:'Optionale belegte Besuchsvorbereitung oder leer',
        tip_de:checked?.card_content_rules===true?'Immer befüllt: praktischer, zeitloser Rat zum Ortstyp ohne neue Fakten':'Optionaler ortsspezifischer Tipp mit eigenem Informationswert oder leer',
        ...(checked?.card_content_rules===true?{best_time_de:'Beste Besuchszeit NUR wenn die Fakten oder Originalpassagen konkrete Hinweise geben (Saison, Tageszeit, Licht, Andrang, Wetter); zeitlos formulieren (z. B. "jedes Jahr von Juni bis August"), keine Jahreszahlen; sonst leer'}:{}),
        rules:'Keine unbelegten Vergleiche, keine bloß wiederholten Fotomotive; kein Erfinden fehlender Quellen'},
      ...(require('./route-luna-r7-improvements.cjs').enabled(row)?{practical_quality_instruction:'Nutze konkrete belegte Angaben zu Anreise, Zugang, Reservierung, Besuchsdauer und sinnvoller Vorbereitung im praktischen Abschnitt, soweit nicht bereits strukturiert enthalten. Ein individueller Tipp braucht einen eigenen Beleg; Unbekanntes bleibt ausdrücklich unbekannt, niemals erfinden.'}:{}),
      source_quality_policy:'Nur Originalseiten und belegte Bilddetails, Änderungen von Zeiten/Preisen niemals vermuten',
      ...(checked?.card_content_rules===true?{card_content_rules:CARD_RULES_DE}:{}),
      previous_entire_five_section_draft:row.quality_enrichment?.sections&&
         (row.quality_enrichment.audit||
          !safeSections(row.quality_enrichment.sections))?
         row.quality_enrichment.sections:null,
       previous_quality_rejection:row.quality_enrichment?.audit&&
        row.quality_enrichment.approved!==true?{
          exact_unmodified_original_audit:row.quality_enrichment.audit,
           targeted_repair_causes:revisionDiagnoses(row.quality_enrichment.audit),
           instruction:'Repair specific criticized statements against the unchanged photos and original sources, preserve grounded text, do not invent extra precision, replace overlaps instead of paraphrasing.',
          repair_instruction:'Use the complete audit above; replace overlaps rather than paraphrasing.'
        }:null,
      previous_format_rejection:row.quality_enrichment?.sections&&
        !safeSections(row.quality_enrichment.sections)?{
          draft_field:'previous_entire_five_section_draft',
          reasons:'Previously generated sections had missing core content, incorrect types or repeated information',
          instruction:'Keep a meaningful introduction and unique highlight; leave other fields empty when no additional grounded useful information exists. Do not invent or pad with generic advice.'
        }:null,
      verified_photos:photos(checked),
      accepted_source_facts:facts(checked),
      disputed_facts_resolution:checked?.conflict_resolution||null,
      conservative_admission_range:checked?.visitor_information?.price_guidance||null,
      conservative_opening_window:checked?.visitor_information?.opening_hours_guidance||null,
      original_page_hints:contextPacket.packet(row.knowledge_base,sourceHints,{maxBytes})},1450);
  // Start economically, including the exact prior draft/audit and any
  // specifically requested supporting passages. Extra allowance is not
  // evidence of an information gap. The independent premium reviewer can
  // request a concrete follow-up using the full locally retained bank.
  const normal=build(24000);
  if(!row.strategy_based_research||!Number.isFinite(budgetUsd)||normal.reservation_usd<=budgetUsd+1e-9||row.knowledge_base?.focus_for_revision?.length)return normal;
  // All accepted facts, exact prior draft/audit, images and conflict guidance
  // remain unchanged. Only optional original background context gets smaller.
  let lo=0,hi=23999,best=null;
  while(lo<=hi){const mid=Math.floor((lo+hi)/2),candidate=build(mid);
    if(candidate.reservation_usd<=budgetUsd+1e-9){best=candidate;lo=mid+1;}else hi=mid-1;}
  return best||normal;
}
// L22 (new campaigns): card content rules for the writer, the reviewer and a
// deterministic check. Historical campaigns are unchanged (proof flag).
const CARD_RULES_DE={
  zeitlos:'Keine Jahreszahlen, Kalenderdaten oder Ankündigungen, die in der Gegenwart oder Zukunft liegen und bald veralten. Wiederkehrendes allgemein formulieren (z. B. "jedes Jahr ab Mai"); einmalige Ankündigungen weglassen. Historische Jahreszahlen im Hintergrund sind erlaubt.',
  tipp:'tip_de immer befüllen: ein praktischer, zeitloser Rat, der zum Ortstyp passt (z. B. festes Schuhwerk und Wasser im Naturschutzgebiet, Sonnenschutz im Strandbad). Er darf KEINE neuen Fakten über den Ort behaupten (keine Zeiten, Preise, Angebote, Ausstattung).',
  vor_dem_besuch:'practical_de nur mit Informationen, die nicht schon in einem anderen Abschnitt oder in Öffnungszeiten/Preisen stehen; sonst leer. Keine Platzhalter wie "nicht verifiziert".',
};
function cardRuleIssues(sections,checked,now=Date.now()){
  if(checked?.card_content_rules!==true||!sections)return [];
  const year=new Date(now).getUTCFullYear(),issues=[];
  for(const k of CARD_FIELDS){
    const years=(String(sections[k]||'').match(/\b(?:19|20)\d{2}\b/gu)||[]).map(Number).filter(y=>y>=year);
    if(years.length)issues.push(k+': zeitgebundene Jahresangabe '+[...new Set(years)].join(', ')+' – allgemein formulieren oder weglassen');
  }
  if(!String(sections.tip_de||'').trim())issues.push('tip_de: leer – praktischen, zeitlosen Rat zum Ortstyp ohne neue Fakten ergänzen');
  return issues;
}
function cardRulesAudit(audit,sections,checked){
  const issues=cardRuleIssues(sections,checked);
  if(!issues.length||!audit||typeof audit!=='object')return audit;
  return {...audit,decision:'needs_rewrite',card_rule_issues:issues,
    notes:[audit.notes,'Kartenregeln: '+issues.join('; ')].filter(Boolean).join(' ')};
}
function auditCall(place,checked,copy,_sourceHints=[]){
  // This is NOT another fact skeptic, origin verifier or licensing stage.
  // It receives no URLs, citation handles or raw documents.
  return makeCall('route_premium_information_value_review',auditSchema,
    'Du bist ausschließlich Premium-Redakteur für Informationsgehalt und Lesernutzen. Entscheide möglichst im ERSTEN Durchgang approve, wenn der Text mehrere unterschiedliche, konkrete, ortsspezifische und hilfreiche Informationen vermittelt. Verlange weder Quellenverzeichnisse noch Belege noch weitere Faktenprüfung; diese Prüfungen sind vorher unabhängig abgeschlossen. Prüfe KEINE Fotos, Urheberrechte, Öffnungszeiten, Eintrittspreise, URLs oder Behauptungen auf ihren Wahrheitsgehalt. Kontrolliere Informationsdichte statt Wortzahl, individuelle Besonderheiten statt allgemeiner Floskeln, verschiedene inhaltliche Aspekte und keine Wiederholung. Fehlende optionale Felder allein sind kein Fehler. Ein nachvollziehbar konkret formulierter historischer Widerspruch ist KEIN fehlender Informationswert. Verlange niemals weitere Nachforschung, nur um zwischen zwei belegten Jahreszahlen oder anderen harmlosen Details zu entscheiden. Wenn tatsächlicher neuer inhaltlicher Mehrwert fehlt, gib needs_more_information und eine EINZIGE präzise, beantwortbare Frage in missing_topics zurück: topic distinctive_place_context, history_or_nature_context oder visitor_experience, purpose new_visitor_information. Eine ausschließlich auf die Entscheidung eines vorhandenen unwesentlichen Widerspruchs bezogene Frage ist als purpose resolve_noncritical_dispute zu kennzeichnen und begründet keinen Rechercheauftrag. Was fehlt, und welcher Besuchernutzen entsteht? Wenn genügend Informationen existieren aber Dopplungen, gib needs_rewrite; niemals deshalb die Recherche wiederholen. Wenn gut, approve mit leerer missing_topics-Liste. Antworte ausschließlich mit JSON.',
    {place:place.name,review_purpose:'reader_information_volume_uniqueness_and_nonredundancy_only',
      factual_evidence_was_checked_upstream:true,
      no_source_review_requested:true,
      source_documents:[],photo_licenses_not_reviewed_here:true,
      noncritical_disagreements_are_not_missing_information:true,
      ...(checked?.card_content_rules===true?{card_content_rules:{...CARD_RULES_DE,
        tipp_pruefung:'Ein allgemeiner praktischer Rat im Tipp ist erwünscht und kein Mangel, solange er keine neuen Fakten über den Ort behauptet.'}}:{}),
      sections:copy},650);
}

function nearDuplicate(a,b){
  const norm=s=>String(s||'').normalize('NFKC').replace(/\s+/gu,' ').trim();
  return norm(a)===norm(b);
}
function safeSections(data){
  if(!data||REQUIRED.some(k=>typeof data[k]!=='string'))return false;
  // A travel card is judged by useful, distinct and grounded information,
  // not by fixed character counts. Optional sections may be empty rather
  // than padded with generic advice or invented visitor facts.
  if(!data.summary_de.trim()||!data.highlight_de.trim())return false;
  const roles=REQUIRED.filter(k=>data[k].trim().length>0);
  // Sources are verified internally, never printed as links or footnotes in
  // the consumer's descriptive fields. Image credits live in media metadata.
  const visibleCitation=/(?:https?:\/\/|www\.|\[(?:\d{1,3}|quelle\s*\d*)\]|\(\s*(?:quelle|source)\s*:)/iu;
  if(roles.some(k=>visibleCitation.test(data[k])))return false;
  for(let i=0;i<roles.length;i++)for(let j=i+1;j<roles.length;j++)
    if(nearDuplicate(data[roles[i]],data[roles[j]]))return false;
  return true;
}
// Already independently audited image-led text can be used verbatim.
// It must still pass the separate Premium informational-quality review.
// No generated factual sentence is inserted by this adapter.
function reuseImageLedCopy(row,checked){
  if(checked?.card_tier!=='image_led'||row?.image_led_copy_approved!==true||
    !row.image_led_audit||!Array.isArray(row.image_led_audit.unsupported_factual_claims)||
    row.image_led_audit.unsupported_factual_claims.length)return null;
  const c=checked.visitor_safe_copy;
  if(!c||!require('./route-luna-image-led-copy.cjs').safeCopy(c))return null;
  const sections={summary_de:c.summary_de,highlight_de:c.description_de,
    background_de:'',practical_de:'',tip_de:c.tip_de};
  return safeSections(sections)?sections:null;
}
function needsOpeningHours(place){
  // Unmanaged natural viewpoints/trails have no venue opening timetable;
  // parks, operated waterfalls and other managed venues still do.
  return !place||sitePolicy.classify(place).type!=='nature';
}
function qualityGaps(row,checked,place=null){
  const fieldTypes=new Set(facts(checked).map(f=>f.kind));
  const source=checked?.visitor_information?.current_authoritative_fact_count||0;
  const visitor=sitePolicy.fieldAssessmentFromProof(checked);
  const hours=visitor?.fields.opening_hours;
  return {opening_hours:hours?['essential','useful'].includes(hours.relevance)&&['unknown','conflict_unresolved'].includes(hours.evidence_state):needsOpeningHours(place)&&!fieldTypes.has('opening_hours'),
    access:visitor?visitor.fields.access.evidence_state!=='verified':!fieldTypes.has('access'),
    independent_facts:source<2,
    structured_copy:!editorialApproved(row)};
}
function acceptable(v,sections){
  if(!safeSections(sections)||v?.distinct_sections!==true||
     v?.consumer_useful!==true||
     !Array.isArray(v.repeated_information)||
     v.repeated_information.length>0)return false;
  if(typeof v?.decision==='string')
    return v.decision==='approve'&&v.sufficient_information===true&&
      Array.isArray(v.missing_topics)&&v.missing_topics.length===0;
  // Existing fully settled old-format audits are reusable during migration,
  // but every NEW model request uses the information-only schema above.
  return v?.supported===true&&Array.isArray(v.unsupported_claims)&&
    v.unsupported_claims.length===0;
}
// Only an explicitly classified, known low-risk disagreement qualifies
// for this editorial-only treatment. No text/keyword heuristic and no
// override of substantive reader-value, format or independent safety checks.
function normalizeEditorialAudit(audit,checked){
  if(audit?.decision!=='needs_more_information'||!Array.isArray(audit.missing_topics)||
    !audit.missing_topics.length||!checked?.conflict_resolution?.editorial_choices?.length||
    checked.conflict_resolution.critical_identity_or_safety_conflict)return audit;
  const actionable=audit.missing_topics.filter(x=>x?.purpose!=='resolve_noncritical_dispute');
  if(actionable.length===audit.missing_topics.length)return audit;
  const retained={...audit,missing_topics:actionable,
    original_information_review:{decision:audit.decision,sufficient_information:audit.sufficient_information,
      missing_topics:audit.missing_topics}};
  if(actionable.length)return retained;
  const useful=audit.consumer_useful===true&&audit.distinct_sections===true&&
    Array.isArray(audit.repeated_information)&&audit.repeated_information.length===0;
  return {...retained,decision:useful?'approve':'needs_rewrite',
    sufficient_information:useful||audit.sufficient_information===true};
}
function researchFeedback(audit,site,row={}){
  if(audit?.decision!=='needs_more_information'||
     !Array.isArray(audit.missing_topics))return null;
  const item=audit.missing_topics.find(x=>
    ['distinctive_place_context','history_or_nature_context',
      'visitor_experience'].includes(x?.topic)&&x.purpose!=='resolve_noncritical_dispute'&&
    typeof x.question==='string'&&x.question.trim().length>=12);
  if(!item)return null;
  return {schema:1,place_ref:site.candidate_ref,
    topic:item.topic,question:item.question.trim().slice(0,340),
    why_useful_for_visitor:String(item.why_useful_for_visitor||'').slice(0,280),
    research_need:['distinctive_place_context'],
    already_known_claims:(row.knowledge_base?.accepted_facts||[])
      .map(x=>({kind:x.kind,value:x.value})).slice(0,10),
    first_reuse_existing_knowledge:true,
    avoid_same_known_or_failed_urls:true,
    new_candidate_discovery_allowed:false,
    ...(row.strategy_based_research===true?{source_search_policy:'distinct_question_specific_strategies_within_budget'}:
      {maximum_extra_source_searches:1}),
    never_recheck_fact_licenses_or_create_citations_in_premium_review:true};
}
// One source question / one new content draft / one information-only audit.
 // This state machine is resumable: a crash after a paid reservation never
 // starts the same charged action with an untracked new prompt.
// Only explicit pre-request refusals may resume automatically. A provider
// error or unsettled charge is never inferred to be free.
const LEGACY_BUDGET_PHASES={
  unresolved_no_budget_for_exact_question:'diagnose',
  unresolved_no_budget_for_semantic_source_check:'semantic_pending',
  unresolved_no_budget_for_rewrite:'draft_pending',
  unresolved_no_budget_for_final_review:'review_pending',
  unresolved_semantic_check_quality_allowance_exhausted:'semantic_pending',
  unresolved_rewrite_quality_allowance_exhausted:'draft_pending',
  unresolved_review_quality_allowance_exhausted:'review_pending',
  unresolved_semantic_check_budget_exhausted:'semantic_pending',
  unresolved_rewrite_budget_exhausted:'draft_pending',
  unresolved_review_budget_exhausted:'review_pending'
};
function canResumeInformationBudget(phase){
  return phase==='deferred_budget'||phase==='deferred_time'||Boolean(LEGACY_BUDGET_PHASES[phase]);
}
// Legacy dossiers keep their original one-query contract. In new strategy
// dossiers, a genuinely settled question-specific search can be followed by
// an unused angle. A genuinely new original found before the web search
// can also justify that first unused angle once it fails semantic review.
// A free/no-op result, unknown charge or exhausted firewall cannot repeat.
function nextFeedbackStrategy(dir,row,feedback,state){
  if(row.strategy_based_research!==true)return null;
  const ledger=searchFirewall.load(dir);
  const next=searchFirewall.nextStrategy(ledger,feedback.research_need,feedback.question);
  if(!next)return null;
  const freeProgress=state.free_source_progress&&state.free_source_progress!==state.last_retry_free_progress;
  // Reusing a cached original cannot consume an unused paid search angle.
  const freeOnlyCompleted=row.image_research_v2===true&&row.coordinated_continuation===true&&
    ['free_preferred_original_source','reused_existing_original_context','free_original_leads_checked_no_new_relevant_evidence'].includes(state.source_result)&&state.last_retry_strategy!==next.id;
  if(!freeProgress&&state.last_retry_strategy===next.id)return null;
  const prior=ledger.searches.filter(x=>x.target_key===next.targetKey);
  if(!freeProgress&&!freeOnlyCompleted&&(!prior.length||!['settled','settled_unusable_citations_salvaged','unusable_paid'].includes(prior.at(-1).status)))
    return null;
  const allowed=searchFirewall.permit(ledger,{need:feedback.research_need,
    strategyAware:true,strategy:next.id,targetKey:next.targetKey});
  return allowed.allowed?next:null;
}
// Same exact input binding as the existing feedback worker. No paid probe.
function feedbackInputSignature(dir,p,report=null){
 return ai.hash(JSON.stringify([
   (report||completion.sourceReport(dir,p)).sources.map(x=>[x.source_url,x.page_sha256]).sort(),
   Object.entries(require('./route-luna-unusable-recovery.cjs').entries(dir)).map(([k,e])=>[k,e.status,e.cost_usd]).sort()
 ]));
}
function feedbackBudgetPaused(row,remaining,inputSignature){
 const f=row?.quality_enrichment?.information_followup_state||{};
 if(f.phase==='deferred_budget')return remaining<=Number(f.deferred_at_allowance_usd||0)+1e-9&&
   (row.coordinated_continuation!==true||row.continuation_v2!==true||!inputSignature||f.deferred_input_signature===inputSignature);
 const prior=row?.quality_budget_deferral;
 return Boolean(searchFirewall.isPrechargeRefusal(row?.quality_pass_status)&&row.quality_pass_status!=='time_budget_exhausted'&&
   (!prior||remaining<=prior.allowance_usd+1e-9&&(!inputSignature||prior.input_signature===inputSignature)));
}
// L21.8 (current evidence): rebuild the proof from the persisted dossier.
// Only for visitor-profile campaigns (L20.2+); historical replays unchanged.
// A non-ready current proof never replaces the working proof here; the
// final reconciliation reports it honestly instead.
// L21.4c: an original page found by the follow-up is also turned into
// independently audited facts (hours, prices, access), once per input
// state. The existing merging extraction + skeptic is reused; a result that
// would make the card not ready is rolled back to the previous extraction.
// Place types whose visit depends on opening hours and admission.
const ESSENTIAL_SUBS=/(?:museum|gallery|galerie|castle|schloss|palace|burg|zoo|aquarium|tierpark|beach|strandbad|bad\b|lido|pool|swim|bath|therme|boat|schiff|cruise|ferry|theat|exhibition|ausstellung|observatory|tower|turm|attraction|freizeitpark|amusement)/iu;
function essentialFields(p){
  const sub=String(p?.experience?.sub||p?.subcategory||''),cat=String(p?.primary_category||'');
  if(/(?:nature|park|viewpoint|trail|reserve|lake|forest|waterfall|garden)/iu.test(sub)&&!ESSENTIAL_SUBS.test(sub))return [];
  if(ESSENTIAL_SUBS.test(sub)||cat==='arts_museums')return ['opening_hours','admission_price'];
  return [];
}
function essentialGaps(p,checked){
  const v=checked?.visitor_information||{},kinds=new Set((v.accepted_fact_proofs||[]).map(f=>f.kind));
  return essentialFields(p).filter(k=>k==='opening_hours'?!(kinds.has('opening_hours')||v.opening_hours_guidance):!(kinds.has('admission_price')||kinds.has('price')||v.price_guidance));
}
const UPGRADE_MIN_USD=0.012,UPGRADE_MAX_ROUNDS=3;
async function informationUpgrade(root,dir,p,row,checked,{pay,allowed,inspect,reextract,deepSources,save}){
  const state=row.information_upgrade||(row.information_upgrade={policy:'LUNA_INFORMATION_UPGRADE_V1',rounds:[]});
  for(let n=0;n<UPGRADE_MAX_ROUNDS;n++){
    const need=essentialGaps(p,checked);
    if(!need.length){state.status='essential_information_present';break;}
    if(!(allowed()>UPGRADE_MIN_USD)){state.status='upgrade_budget_reserved_for_other_work';break;}
    const signature=feedbackInputSignature(dir,p)+'|'+need.join(',');
    if(state.rounds.some(r=>r.signature===signature)){state.status='no_new_input_since_last_upgrade_round';break;}
    const wall=searchFirewall.load(dir);
    if(!searchFirewall.nextStrategy(wall,need)){state.status='source_strategies_exhausted_for_essential_fields';break;}
    const round={signature,need,started_at:new Date().toISOString()};state.rounds.push(round);save();
    const found=await deepSources(root,dir,p,row,searchFirewall.nextPaidRound(dir),pay,{allowReadyEnrichment:true,researchNeed:need});
    round.call_status=found.callStatus||'unknown';round.new_evidence=Number(found.newEvidence||0);save();
    if(searchFirewall.isPrechargeRefusal(round.call_status)||round.call_status==='reserved_unknown'){state.status='upgrade_paused_'+round.call_status;break;}
    if(round.new_evidence>0){
      checked=await extractNewOriginals(root,dir,p,row,checked,round,{pay,allowed,inspect,reextract,signature:'upgrade:'+signature,save});
      round.extraction=round.visitor_reextract?.status||null;delete round.visitor_reextract;
    }
    round.remaining_gaps=essentialGaps(p,checked);save();
  }
  return checked;
}
const optionalJson=f=>fs.existsSync(f)?read(f):null;
const OPERATIONAL_KINDS=new Set(['opening_hours','admission','price','access','booking','visit_duration','restrictions']);
function unreviewedOperational(dir,p,row){
  const report=completion.sourceReport(dir,p),all=sourceAi.collectEvidence(report,{all:true});
  const seen=new Set(sourceAi.reviewedLunaIds(all,row,optionalJson(path.join(dir,'source-batch-01.json'))?.reports?.[0]||null));
  return all.filter(e=>!seen.has(e.evidence_id)&&sourceAi.operationalHint(e));
}
function operationalGap(checked){
  return !(checked?.visitor_information?.accepted_fact_proofs||[]).some(f=>OPERATIONAL_KINDS.has(f.kind))&&
    !checked?.visitor_information?.opening_hours_guidance&&!checked?.visitor_information?.price_guidance;
}
function readOperational(dir,p,row,limit=12){
  const report=completion.sourceReport(dir,p),all=sourceAi.collectEvidence(report,{all:true});
  const seen=new Set(sourceAi.reviewedLunaIds(all,row,optionalJson(path.join(dir,'source-batch-01.json'))?.reports?.[0]||null));
  return all.filter(e=>seen.has(e.evidence_id)&&sourceAi.operationalHint(e)).slice(0,limit);
}
function addressEvidence(all,p,priorityUrls){
  const keys=[...require('./route-luna-source-provenance.cjs').municipalityKeys(p)];
  const fold=x=>String(x||'').toLowerCase().replace(/ä/gu,'ae').replace(/ö/gu,'oe').replace(/ü/gu,'ue').replace(/ß/gu,'ss').normalize('NFD').replace(/[\u0300-\u036f]/gu,'').replace(/[^a-z0-9]+/gu,'');
  const hit=e=>e.context_region!=='ancillary_page_text'&&[...String(e.snippet||'').matchAll(/\b\d{4,5}\s+([\p{L}][\p{L}\s.-]{2,40})/gu)].some(m=>keys.some(k=>fold(m[1]).startsWith(k)));
  const pri=new Set(priorityUrls);
  return all.filter(hit).sort((a,b)=>Number(pri.has(b.source_url))-Number(pri.has(a.source_url))).slice(0,1);
}
async function extractNewOriginals(root,dir,p,row,checked,state,{pay,allowed,inspect,reextract,signature,save,evidence:override=null,extractOptions={}}){
  if(typeof inspect!=='function'||typeof reextract!=='function'||state.visitor_reextract?.signature===signature)return checked;
  const reviewed=sourceAi.reviewedLunaIds(sourceAi.collectEvidence(completion.sourceReport(dir,p),{all:true}),row,optionalJson(path.join(dir,'source-batch-01.json'))?.reports?.[0]||null);
  // L21.9: the targeted pass always carries the passages that already prove
  // WHICH place this is (accepted identity facts), so the independent skeptic
  // never rejects the whole pass for an unproven location.
  const allEv=sourceAi.collectEvidence(completion.sourceReport(dir,p),{all:true});
  const kept=(row.ai_audit?.facts_after_skeptic||[]).filter(f=>f.review_status!=='skeptic_rejected'&&!(row.ai_audit?.rejected_fact_ids||[]).includes(f.fact_id))
    .sort((a,b)=>Number(b.kind==='identity')-Number(a.kind==='identity'));
  const anchorIds=[...new Set(kept.map(f=>f.evidence_id))];
  const firstOfPage=[...new Map(allEv.map(e=>[e.source_url,e])).keys()].map(u=>allEv.find(e=>e.source_url===u));
  // L24.6 (new campaigns): without separate geographic evidence, the postal
  // address on an official/operator page proves WHERE this place is, so the
  // independent skeptic of a targeted pass is not left without location proof.
  const resilient=row.resilience_policy!==undefined;
  const records=resilient?completion.sourceReport(dir,p).sources:[];
  const prov=require('./route-luna-source-provenance.cjs');
  const priorityUrls=resilient?records.filter(r=>prov.operationalEligible(r.source_url,p,records,{pageSha256:r.page_sha256,generic:true})).map(r=>r.source_url):[];
  const address=resilient&&!allEv.some(e=>e.field==='geographic_place_identity')?addressEvidence(allEv,p,priorityUrls):[];
  const anchors=[...allEv.filter(e=>e.field==='geographic_place_identity'),...address,...anchorIds.map(id=>allEv.find(e=>e.evidence_id===id)).filter(Boolean),...firstOfPage]
    .filter((e,i,a)=>a.findIndex(x=>x.evidence_id===e.evidence_id)===i).slice(0,4);
  // L24.6: a targeted pass reads the passages that answer the missing fields.
  const need=resilient?essentialGaps(p,checked):[];
  const body=override||sourceAi.lunaEvidence(completion.sourceReport(dir,p),{preferUnusedIds:reviewed,preferOperational:true,...(need.length?{need,priorityUrls}:{})});
  const evidence=[...anchors,...body.filter(e=>!anchors.some(a=>a.evidence_id===e.evidence_id))];
  const before={extraction:JSON.parse(JSON.stringify(row.extraction??null)),ai_audit:JSON.parse(JSON.stringify(row.ai_audit??null)),
    completion_evidence_hash:row.completion_evidence_hash};
  state.visitor_reextract={signature,status:'pending'};save();
  let ok=false;
  try{ok=evidence.length>0&&await reextract(root,dir,p,row,evidence,pay,{budgetUsd:allowed(),...extractOptions})===true;}
  catch(error){if(/FINANCIAL_STATE_UNSAFE/u.test(String(error?.message||error)))throw error;state.visitor_reextract.error=String(error?.message||error).slice(0,160);}
  if(ok&&before.extraction?.proposed_copy&&row.extraction)row.extraction.proposed_copy=before.extraction.proposed_copy;
  const current=ok?inspect(root,dir,p,row):null;
  if(ok&&!current?.automatic_card_ready){
    row.extraction=before.extraction;row.ai_audit=before.ai_audit;row.completion_evidence_hash=before.completion_evidence_hash;
    state.visitor_reextract.status='rolled_back_not_ready';save();return checked;
  }
  state.visitor_reextract.status=ok?'new_original_facts_extracted':'no_new_unreviewed_original_evidence';
  state.visitor_reextract.facts=ok?(current.visitor_information?.accepted_fact_proofs||[]).length:null;
  save();
  return ok?currentEvidence(root,dir,p,row,checked,inspect):checked;
}
function currentEvidence(root,dir,p,row,checked,inspect){
  if(typeof inspect!=='function'||!sitePolicy.visitorProfileEnabled(row))return checked;
  const current=inspect(root,dir,p,row);
  if(!current?.automatic_card_ready)return checked;
  row.auto_release_gate=current;row.status='ready_for_import';
  return current;
}
// L21.4a: information reuse across EQUIVALENT reviewer questions. The
// reviewer's own topic classifies the gap; legacy entries without a topic
// fall back to a conservative content-word overlap. Passages already
// semantically reviewed (or already used for a rejected rewrite) for an
// equivalent question are never sent to a paid window again.
const INFO_STOP=new Set(['was','wie','welche','welcher','welches','oder','und','der','die','das','den','dem','des','ein','eine','einen','im','am','auf','von','vom','zum','zur','mit','für','über','sich','dass','kann','können','konkret','konkrete','dort','diesen','dieser','dieses','seine','seinen','ihre','etwa','abgesehen','davon','hinaus','besonders','macht']);
const contentWords=x=>new Set(String(x||'').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').split(' ').filter(w=>w.length>=4&&!INFO_STOP.has(w)));
function equivalentQuestion(a,b){
  if(!a||!b)return false;
  if(a.topic&&b.topic)return a.topic===b.topic;
  const x=contentWords(a.question),y=contentWords(b.question);
  if(!x.size||!y.size)return false;
  let n=0;for(const w of x)if(y.has(w))n++;
  return n/Math.min(x.size,y.size)>=0.5;
}
function informationReuse(row){return row?.strategy_based_research===true&&sitePolicy.visitorProfileEnabled(row);}
function equivalentReviewed(q,feedback){
  const prior=(q?.information_followup_history||[]).filter(h=>h?.phase==='done'&&equivalentQuestion(h,feedback));
  return {count:prior.length,
    reviewKeys:[...new Set(prior.flatMap(h=>[...(h.semantic_rejected_review_keys||[]),...(h.semantic_supporting_review_keys||[])]))],
    ids:[...new Set(prior.flatMap(h=>[...(h.semantic_check?.proven_existing_item_ids||[]),...(h.semantic_rejected_existing_item_ids||[])]))]};
}
async function resolveInformationFeedback(root,dir,p,row,checked,{
  pay,allowed,deepSources,inspect=null,reextract=completion.generateDraft}={}){
  const q=row.quality_enrichment;
  if(!q)return {status:'no_quality_draft'};
  // Recompute from the current audit before using historical feedback.
  // New conflict-only feedback cannot replay an old paid search request.
  const normalized=normalizeEditorialAudit(q.audit,checked);
  if(normalized!==q.audit){q.audit=normalized;delete q.research_feedback;}
  const adaptive=row.strategy_based_research===true;
  const currentFeedback=researchFeedback(q.audit,p,row);
  const file=path.join(dir,'place-result.json');
  const save=()=>atomic(file,row);
  const questionKey=x=>String(x||'').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();
  const priorState=q.information_followup_state;
  if(adaptive&&priorState&&currentFeedback&&priorState.phase==='done'&&
     questionKey(currentFeedback.question)!==questionKey(priorState.question)){
    const previous=[...(q.information_followup_history||[]),priorState];
    if(previous.some(x=>questionKey(x.question)===questionKey(currentFeedback.question)))
      return {status:'previously_reviewed_information_question_no_repeat'};
    q.information_followup_history=previous;
    delete q.information_followup_state;q.research_feedback=currentFeedback;save();
  }
  const feedback=q.research_feedback||currentFeedback;
  if(!feedback)return {status:'no_research_feedback'};
  q.research_feedback=feedback;
  const reuse=informationReuse(row)&&adaptive;
  const state=q.information_followup_state||{
    schema:1,place_ref:p.candidate_ref,question:feedback.question,
    ...(reuse&&feedback.topic?{topic:feedback.topic}:{}),
    phase:'diagnose',source_search_attempts:0,rewrites:0};
  if(state.place_ref!==p.candidate_ref||state.question!==feedback.question)
    throw Error('Premium feedback state belongs to another place or question');
  q.information_followup_state=state;
  const coordinated=row.coordinated_continuation===true&&row.continuation_v2===true;
  const inputSignature=()=>feedbackInputSignature(dir,p);
  if(adaptive&&state.semantic_legacy_pending===undefined)
    state.semantic_legacy_pending=Boolean(state.answerability?.matched_item_ids?.length&&!state.semantic_window);
  if(LEGACY_BUDGET_PHASES[state.phase]){
    state.phase=LEGACY_BUDGET_PHASES[state.phase];save();
  }else if(state.phase==='deferred_budget'||state.phase==='deferred_time'){
    if(state.phase==='deferred_budget'&&feedbackBudgetPaused(row,allowed(),inputSignature()))
      return {status:state.phase};
    state.phase=state.resume_phase;save();
  }
  if(row.continuation_v2===true){
    const recovery=require('./route-luna-unusable-recovery.cjs');
    const suffix=adaptive&&q.information_followup_history?.length?'_'+ai.hash(questionKey(feedback.question)).slice(0,24):'';
    const retry={
      unresolved_semantic_check_unusable_paid:[state.semantic_window?.stage,'semantic_pending'],
      unresolved_rewrite_unusable_paid:['quality_copy_after_information'+suffix,'draft_pending'],
      unresolved_review_unusable_paid:['quality_information_only_reaudit'+suffix,'review_pending']
    }[state.phase];
    if(retry?.[0]){
      const old=existingPaidCopy(dir,retry[0]);
      if(old?.request_sha256&&recovery.accounted(recovery.entries(dir)[old.request_sha256])&&
         !recovery.priorCorrection(dir,retry[0],old.request_sha256)){
        state.phase=retry[1];save();
      }
    }
  }
  if(row.continuation_v2===true&&state.phase==='blocked_charge_unknown'&&state.resume_phase){
    const resolution=require('./route-luna-billing-resolution.cjs');
    const pending=state.resume_phase==='source_pending'?searchFirewall.pendingSearch(dir):null;
    if(resolution.confirmed(dir,state.billing_pause_requests)||
       ['unstarted_intent','settled','settled_unusable'].includes(pending?.status)){
      require('./route-luna-safe-continuation.cjs').ensureFinanciallySettled(root);
      if(pending?.status==='unstarted_intent')searchFirewall.pendingSearch(dir,{recoverIntent:true});
      state.billing_reconciliation_history=[...(state.billing_reconciliation_history||[]),{
        requests:state.billing_pause_requests||[],reconciled_at:new Date().toISOString()}];
      delete state.billing_pause_requests;state.phase=state.resume_phase;save();
    }
  }
  if(state.phase==='done'||(state.phase.startsWith('unresolved_')&&
     state.phase!=='unresolved_exact_question_not_answered')||
     state.phase==='blocked_charge_unknown')return {status:state.phase};
  function defer(status,resume){
    if(searchFirewall.isPrechargeRefusal(status)){
      state.resume_phase=resume;
      state.phase=status==='time_budget_exhausted'?'deferred_time':'deferred_budget';
      state.deferred_at_allowance_usd=allowed();
      if(coordinated)state.deferred_input_signature=inputSignature();
      save();
      return true;
    }
    if(status==='reserved_unknown'){
      state.phase='blocked_charge_unknown';state.resume_phase=resume;
      if(row.continuation_v2===true)state.billing_pause_requests=require('./route-luna-billing-resolution.cjs').capture(dir);
      save();
      return true;
    }
    return false;
  }
  const stageSuffix=adaptive&&q.information_followup_history?.length?'_'+ai.hash(questionKey(feedback.question)).slice(0,24):'';
  const assess=({ignorePending=false}={})=>{
    const fresh=knowledge.snapshot(p,completion.sourceReport(dir,p).sources,checked);
    const prior=reuse?equivalentReviewed(q,feedback):null;
    if(prior?.count){state.equivalent_prior_questions=prior.count;state.reused_reviewed_passages=prior.reviewKeys.length+prior.ids.length;}
    const opts={place:p,existingSections:q.sections,excludedIds:adaptive?[...(state.semantic_rejected_existing_item_ids||[]),...(prior?.ids||[])]:[],
      excludedReviewKeys:adaptive?[...(state.semantic_rejected_review_keys||[]),...(prior?.reviewKeys||[])]:[]};
    // Once a window is pending, its exact ordered IDs are stable across
    // resume/budget changes. Never create a new paid stage merely because
    // a larger window becomes affordable.
    const pending=adaptive&&!ignorePending&&state.phase==='semantic_pending'&&!state.semantic_window?
      state.answerability?.matched_item_ids||[]:[];
    let match=knowledge.matchResearchGap(fresh,feedback,pending.length?{...opts,onlyIds:pending}:opts);
    if(adaptive&&!ignorePending&&state.semantic_window&&state.phase==='semantic_pending'){
      row.knowledge_base=fresh;
      return {...match,matched_items:state.semantic_window.items,semantic_review_possible:true};
    }
    if(pending.length&&match.matched_items.length!==pending.length){
      return {...match,window_changed:true};
    }
    // Adapt only before the window is pinned. A previously selected window
    // may already have a paid receipt and must be replayed byte-for-byte.
    if(adaptive&&!pending.length&&match.matched_items.length&&typeof allowed==='function'){
      const fitted=require('./route-luna-fit-window.cjs').fitWindow(match.matched_items,
        items=>semanticCoverageCall(p,feedback,items,q.sections||{}),{budgetUsd:allowed()});
      if(fitted.fits&&fitted.shrunk)match={...match,matched_items:fitted.items};
    }
    // One economical semantic window at a time. Only a settled negative
    // response advances to another unused window; budget never enlarges it.
    row.knowledge_base=fresh;
    state.answerability={answered:match.answered,
      semantic_review_possible:match.semantic_review_possible===true,
      reason:match.reason,matched_item_ids:match.matched_items.map(x=>x.id)};
    // Candidate passages are only evidence leads; the AI writer must decide
    // semantic relevance and the independent Premium auditor must approve.
    if(match.matched_items.length)
      row.knowledge_base.focus_for_revision=match.matched_items;
    return match;
  };
  if(state.phase==='unresolved_exact_question_not_answered'){
    // A previous negative is not a permanent ban on later original evidence.
    // Reopen only for a currently unreviewed version or a permitted new
    // strategy. Never reopen an unknown charge or repeat a rejected window.
    if(adaptive){
      const local=assess({ignorePending:true});
      if(local.semantic_review_possible){
        state.semantic_legacy_pending=false;
        state.phase='semantic_pending';save();
      }
    }
    if(state.phase==='unresolved_exact_question_not_answered'){
      const next=nextFeedbackStrategy(dir,row,feedback,state);
      if(!next)return {status:state.phase};
      state.phase='source_pending';state.retry_distinct_source=true;
      state.last_retry_strategy=next.id;state.last_retry_free_progress=state.free_source_progress||null;save();
    }
  }
  if(state.phase==='diagnose'){
    const match=assess();
    state.phase=match.answered?'draft_pending':
      match.semantic_review_possible?'semantic_pending':'source_pending';
    state.knowledge_source=match.answered?'specific_existing_context':
      match.semantic_review_possible?'original_context_for_ai_semantic_check':null;
    save();
  }
  while(state.phase==='semantic_pending'){
    const match=assess();
    if(match.window_changed){
      state.phase='unresolved_semantic_window_changed';save();return {status:state.phase};
    }
    if(adaptive&&!match.matched_items.length){state.phase='source_pending';save();break;}
    const legacyPending=adaptive&&!state.semantic_window&&state.semantic_legacy_pending===true;
    const stage=state.semantic_window?.stage||(adaptive?'quality_semantic_context_window_'+ai.hash(JSON.stringify([feedback.question,match.matched_items.map(x=>legacyPending?x.id:x.review_key)])).slice(0,24):'quality_semantic_existing_context');
    const call=state.semantic_window?.call||semanticCoverageCall(p,feedback,match.matched_items,q.sections||{});
    if(adaptive&&!state.semantic_window){
      state.semantic_window={stage,call,items:match.matched_items};save();
    }
    const response=await paidFeedbackStage(root,dir,stage,()=>call,sourceCoverageSchema,pay,row.continuation_v2===true);
    if(response.status!=='settled'){
      if(defer(response.status,'semantic_pending')){
        if(adaptive&&searchFirewall.isPrechargeRefusal(response.status)){
          delete state.answerability;delete state.semantic_window;state.semantic_legacy_pending=false;save();
        }
        if(coordinated&&response.status!=='time_budget_exhausted'&&searchFirewall.isPrechargeRefusal(response.status)){
          // A refused local semantic window must not prevent consuming
          // concrete free operator URLs or an already-paid source receipt.
          const before=inputSignature();
          const replayOnly=async(_root,_dir,kind,c)=>scheduling.fitsOrReuse(0,c,dir)?pay(root,dir,kind,c):{status:'quality_allowance_exhausted'};
          const found=await deepSources(root,dir,p,row,searchFirewall.nextPaidRound(dir),replayOnly,{
            allowReadyEnrichment:true,researchNeed:feedback.research_need,researchQuestion:feedback.question,freeOnly:true});
          if(defer(found.callStatus,'semantic_pending'))return {status:state.phase};
          if(found.newEvidence>0&&inputSignature()!==before){state.phase='semantic_pending';save();continue;}
          state.deferred_input_signature=inputSignature();save();
        }
        return {status:state.phase};
      }
      state.phase='unresolved_semantic_check_'+response.status;
      save();return {status:state.phase};
    }
    const output=response.output||{};
    const matches=Array.isArray(output.supporting_item_ids)?
      match.matched_items.filter(x=>output.supporting_item_ids.includes(x.id)):[];
    // A model saying true with fabricated/unknown evidence IDs is still false.
    const current=adaptive?new Set(knowledge.snapshot(p,completion.sourceReport(dir,p).sources,checked).knowledge_items.map(knowledge.reviewKey)):null;
    const currentMatches=adaptive?matches.filter(x=>current.has(x.review_key)):matches;
    const valid=output.answers_question===true&&currentMatches.length>0;
    delete state.semantic_window;state.semantic_legacy_pending=false;
    state.semantic_check={answers_question:valid,
      requested_supporting_item_ids:output.supporting_item_ids||[],
      proven_existing_item_ids:currentMatches.map(x=>x.id),
      reason:String(output.reason||'').slice(0,250),
      independent_fact_approval:false};
    if(valid){
      if(reuse)state.semantic_supporting_review_keys=currentMatches.map(x=>x.review_key);
      row.knowledge_base.focus_for_revision=currentMatches.slice(0,4);
      state.phase='draft_pending';
      state.knowledge_source='existing_original_semantically_relevant_context';
    }else{
      if(adaptive)state.semantic_rejected_review_keys=[...new Set([...(state.semantic_rejected_review_keys||[]),...match.matched_items.map(x=>x.review_key)])];
      else state.semantic_rejected_existing_item_ids=[...new Set([...(state.semantic_rejected_existing_item_ids||[]),...match.matched_items.map(x=>x.id)])];
      delete row.knowledge_base.focus_for_revision;
      delete state.answerability;
      state.phase=adaptive&&assess().semantic_review_possible?'semantic_pending':'source_pending';
      state.knowledge_source='no_existing_passage_answers_exact_question';
    }
    save();
  }
  while(state.phase==='source_pending'){
    // A resumed question may have an already funded source response whose
    // original pages were not yet retained. Reuse it before new local work.
    const pendingSource=adaptive?searchFirewall.pendingSearch(dir,{recoverIntent:row.continuation_v2===true}):null;
    if(pendingSource){
      if(!pendingSource.response){defer('reserved_unknown','source_pending');return {status:state.phase};}
      const recovered=await deepSources(root,dir,p,row,pendingSource.item.round,pay,{
        allowReadyEnrichment:true,researchNeed:pendingSource.item.targeted_fields,
        researchQuestion:pendingSource.item.question});
      state.source_result=recovered.callStatus||'unknown';
      state.source_new_evidence=Number(recovered.newEvidence||0);
      if(defer(state.source_result,'source_pending'))return {status:state.phase};
      state.source_search_attempts=Math.max(1,state.source_search_attempts||0);
      delete state.retry_distinct_source;save();
    }
    // A resumed question may now have new local original material.
    // Do not skip a pending funded search or restart the same paid work.
    if(adaptive&&(state.source_search_attempts===0||state.retry_distinct_source===true||state.source_result)){
      const local=assess({ignorePending:true});
      if(local.semantic_review_possible){
        state.phase='semantic_pending';save();
        return resolveInformationFeedback(root,dir,p,row,checked,{pay,allowed,deepSources,inspect});
      }
    }
    // Save intent BEFORE the possible charge. On restart, inspect what the
    // original source collector saved and never repeat an unresolved charge.
    if(state.source_search_attempts===0||state.retry_distinct_source===true){
      const retry=state.retry_distinct_source===true;
      state.source_search_attempts=(state.source_search_attempts||0)+1;
      delete state.retry_distinct_source;delete state.source_result;
      const sourceSignature=()=>{
        const originals=completion.sourceReport(dir,p).sources.map(x=>[x.source_url,x.page_sha256]).sort();
        if(row.image_research_v2!==true)return ai.hash(JSON.stringify(originals));
        const file=path.join(dir,'luna-extra-sources.json');
        const inventory=fs.existsSync(file)?read(file):{};
        return ai.hash(JSON.stringify([originals,[...(inventory.attempted_urls||[])].sort(),(inventory.unconfirmed_source_records||[]).map(x=>[x.record?.source_url,x.record?.page_sha256,x.status,[...(x.reviewed_ids||[])].sort()]).sort()]));
      };
      const before=adaptive?sourceSignature():null;
      save();
      const round=adaptive?searchFirewall.nextPaidRound(dir):searchFirewall.load(dir).searches.length+1;
      const found=await deepSources(root,dir,p,row,round,pay,{
        allowReadyEnrichment:true,researchNeed:feedback.research_need,
        researchQuestion:feedback.question});
      state.source_result=found.callStatus||'unknown';
      state.source_new_evidence=Number(found.newEvidence||0);
      if(adaptive){
        const after=sourceSignature();
        if(['free_preferred_original_source','reused_existing_original_context'].includes(state.source_result)&&before!==after)
          state.free_source_progress=after;
        else delete state.free_source_progress;
      }
      // augmentSources records and releases only proven non-billable refusal.
      if(searchFirewall.isPrechargeRefusal(state.source_result)){
        state.source_search_attempts=Math.max(0,state.source_search_attempts-1);
        if(retry)state.retry_distinct_source=true;
        defer(state.source_result,'source_pending');return {status:state.phase};
      }
      if(defer(state.source_result,'source_pending'))return {status:state.phase};
      // L21.8: new original pages change the evidence state. Rewrite, review
      // and approval must use THIS state, never the proof from before the search.
      checked=currentEvidence(root,dir,p,row,checked,inspect);
      if(reuse&&Number(state.source_new_evidence||0)>0)checked=await extractNewOriginals(root,dir,p,row,checked,state,{pay,allowed,inspect,reextract,signature:inputSignature(),save});
      save();
    }else if(!state.source_result){
      // The crash boundary may contain an already charged/unsettled API
      // request. Read cached ORIGINALS; do not send another paid call.
      state.source_result='existing_funded_search_resume_without_new_charge';
    }
    const match=assess();
    const rejected=new Set(state.semantic_rejected_existing_item_ids||[]);
    const fresh=match.matched_items.filter(x=>!rejected.has(x.id));
    const supported=(match.answered||match.semantic_review_possible)&&
      (adaptive||!rejected.size||(state.source_new_evidence>0&&fresh.length>0));
    if(supported&&adaptive){
      // A new page is not itself an answer. Review its unused passages in
      // the same semantic stage before paying for a rewritten guide.
      state.phase='semantic_pending';save();
      return resolveInformationFeedback(root,dir,p,row,checked,{pay,allowed,deepSources,inspect});
    }
    if(supported){
      // A semantic "no" on OLD passages cannot be overridden by recycling
      // those same passages after a failed new search.
      if(rejected.size&&row.knowledge_base)row.knowledge_base.focus_for_revision=fresh;
      state.phase='draft_pending';
      state.knowledge_source='new_or_recovered_original_context_for_ai_review';
    }else{
      const next=nextFeedbackStrategy(dir,row,feedback,state);
      if(next){
        state.source_search_history=[...(state.source_search_history||[]),{
          result:state.source_result,new_evidence:state.source_new_evidence||0,next_strategy:next.id}];
        state.retry_distinct_source=true;state.last_retry_strategy=next.id;
        state.last_retry_free_progress=state.free_source_progress||null;
        state.phase='source_pending';
      }else state.phase='unresolved_exact_question_not_answered';
    }
    save();
  }
  if(['draft_pending','review_pending','review_received'].includes(state.phase))
    checked=currentEvidence(root,dir,p,row,checked,inspect);
  if(state.phase==='draft_pending'){
    const stage='quality_copy_after_information'+stageSuffix;
    const response=await paidFeedbackStage(root,dir,stage,()=>copyCall(p,row,checked,sourceLeads(root,dir,p),{budgetUsd:allowed()}),copySchemaFor(checked),pay,row.continuation_v2===true);
    if(response.status!=='settled'){
      if(defer(response.status,'draft_pending'))return {status:state.phase};
      state.phase='unresolved_rewrite_'+response.status;
      save();return {status:state.phase};
    }
    if(!safeSections(response.output)){
      state.phase='unresolved_rewrite_without_distinct_information';
      save();return {status:state.phase};
    }
    state.rewritten_sections=response.output;
    state.phase='review_pending';save();
  }
  if(state.phase==='review_pending'){
    const stage='quality_information_only_reaudit'+stageSuffix;
    const review=await paidFeedbackStage(root,dir,stage,()=>auditCall(p,checked,state.rewritten_sections,[]),auditSchema,pay,row.continuation_v2===true);
    if(review.status!=='settled'){
      if(defer(review.status,'review_pending'))return {status:state.phase};
      state.phase='unresolved_review_'+review.status;
      save();return {status:state.phase};
    }
    state.review=review.output;state.phase='review_received';save();
  }
  if(state.phase==='review_received'){
    q.sections=state.rewritten_sections;
    q.audit=cardRulesAudit(normalizeEditorialAudit(state.review,checked),q.sections,checked);
    q.approved=acceptable(q.audit,q.sections);
    if(q.approved)recordEditorialApproval(row,checked);
    q.status=q.approved?'premium_information_approved_after_exact_feedback':
      'premium_information_still_insufficient';
    q.revisions=(q.revisions||0)+1;
    q.information_followup_attempted=true;
    state.rewrites=1;state.phase='done';save();
    const next=adaptive&&!q.approved?researchFeedback(q.audit,p,row):null;
    if(next&&questionKey(next.question)!==questionKey(state.question)&&
       !(q.information_followup_history||[]).some(x=>questionKey(x.question)===questionKey(next.question))&&allowed()>0.001)
      return resolveInformationFeedback(root,dir,p,row,checked,{pay,allowed,deepSources,inspect});
  }
  return {status:state.phase,approved:q.approved===true,
    source_search_attempts:state.source_search_attempts,
    matched_item_ids:state.answerability?.matched_item_ids||[]};
}
// Bind the editorial review to actual facts, choices and images rather
// than incidental successful refresh timestamps.
function editorialEvidenceDigest(checked){
 if(!checked?.automatic_card_ready)return null;
 const v=checked.visitor_information||{},c=checked.conflict_resolution||{};
 const stable=x=>{if(Array.isArray(x))return x.map(stable);if(x&&typeof x==='object')
   return Object.fromEntries(Object.keys(x).sort().filter(k=>!['checked_at','last_checked_at','content_changed_at'].includes(k)).map(k=>[k,stable(x[k])]));return x;};
 const sorted=list=>list.map(stable).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
 return require('./route-area-ai.cjs').hash(JSON.stringify(stable({
   tier:checked.card_tier,copy:checked.visitor_safe_copy,
   facts:sorted(v.accepted_fact_proofs||[]),price:v.price_guidance,opening:v.opening_hours_guidance,
   choices:sorted(c.editorial_choices||[]),fields:c.unresolved_fields,
   images:sorted((checked.pictures?.candidates_with_proof||[]).map(x=>[x.id,x.source_url,x.image_sha1,x.model_explanation,x.view])),
   ...(checked.pictures?.gallery_requirement?{gallery_requirement:checked.pictures.gallery_requirement,cover:checked.pictures.cover_photo?.id||null}:{})
 })));
}
// H8: only an additive gallery change can reuse an existing text approval.
// Keep the original accepted image evidence (including rights metadata,
// view, explanation and chosen cover) and exact approved prose/audit bound.
const EDITORIAL_BINDING='LUNA_EDITORIAL_ADDITIVE_GALLERY_V1';
const digestValue=x=>ai.hash(JSON.stringify(x));
const stableValue=x=>Array.isArray(x)?x.map(stableValue):x&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().filter(k=>k!=='checked_at').map(k=>[k,stableValue(x[k])])):x;
const validHash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/u.test(x);
function approvalBinding(row,checked){
 const q=row?.quality_enrichment;
 if(!require('./route-luna-adaptive-images.cjs').requirementsEnabled(row)||!checked?.automatic_card_ready||
    checked.place_ref!==row.place_ref||!validHash(checked.editorial_context_digest)||!checked.pictures?.gallery_requirement||
    !acceptable(q?.audit,q?.sections)||q.conflict_repair||conflicts.repairPlan(q.sections,checked))return null;
 const images=checked.pictures.candidates_with_proof,cover=checked.pictures.cover_photo;
 if(!Array.isArray(images)||!images.length||!cover?.id||!images.every(x=>x?.id&&x.source_url&&x.license_url))return null;
 const keys=images.map(x=>digestValue(stableValue(x))).sort();
 if(new Set(keys).size!==keys.length)return null;
 const coverKey=digestValue(stableValue(cover));
 if(!keys.includes(coverKey))return null;
 return {policy:EDITORIAL_BINDING,place_ref:row.place_ref,context_digest:checked.editorial_context_digest,
   text_audit_digest:digestValue(stableValue([q.sections,q.audit])),
   evidence_digest:editorialEvidenceDigest(checked),cover_key:coverKey,image_keys:keys};
}
function additiveEditorialMatch(row,checked){
 const q=row?.quality_enrichment,prior=q?.editorial_gallery_binding;
 const now=approvalBinding(row,checked);
 if(!now||prior?.policy!==EDITORIAL_BINDING||prior.place_ref!==now.place_ref||
    prior.evidence_digest!==q.evidence_digest||!Array.isArray(prior.image_keys)||!prior.image_keys.length||
    !prior.image_keys.every(validHash)||new Set(prior.image_keys).size!==prior.image_keys.length||
    !prior.image_keys.includes(prior.cover_key)||prior.cover_key!==now.cover_key||
    prior.context_digest!==now.context_digest||prior.text_audit_digest!==now.text_audit_digest)return false;
 return prior.image_keys.every(x=>now.image_keys.includes(x));
}
function recordEditorialApproval(row,checked){
 const q=row.quality_enrichment;
 q.evidence_digest=editorialEvidenceDigest(checked);
 const binding=approvalBinding(row,checked);
 if(binding)q.editorial_gallery_binding=binding;
 else delete q.editorial_gallery_binding;
}
function editorialApproved(row,checked=row?.auto_release_gate){
  const q=row?.quality_enrichment,current=editorialEvidenceDigest(checked);
  if(cardRuleIssues(q?.sections,checked).length)return false;
  if(q?.approved!==true||!acceptable(q.audit,q.sections)||
    row?.strategy_based_research===true&&(q.conflict_repair||conflicts.repairPlan(q.sections,checked)))return false;
  if(require('./route-luna-adaptive-images.cjs').requirementsEnabled(row)){
    if(!current)return false;
    if(q.editorial_gallery_binding)return additiveEditorialMatch(row,checked);
  }
  return !q.evidence_digest||(current!==null&&q.evidence_digest===current);
}
function bindLegacyEditorialEvidence(row,previousProof){
  const q=row?.quality_enrichment,prior=editorialEvidenceDigest(previousProof);
  if(q?.approved===true&&!q.evidence_digest&&prior&&acceptable(q.audit,q.sections))
    q.evidence_digest=prior;
  // A pre-H8 approval lacking the non-image context digest is not a
  // certificate for a different proof. Bind only the exact available proof.
  if(q?.approved===true&&!q.editorial_gallery_binding&&q.evidence_digest===prior&&prior){
    const binding=approvalBinding(row,previousProof);
    if(binding)q.editorial_gallery_binding=binding;
  }
}
function rebindAdditiveEditorialEvidence(row,checked){
 const q=row?.quality_enrichment;
 if(q?.approved!==true||!additiveEditorialMatch(row,checked))return false;
 const next=approvalBinding(row,checked),prior=q.editorial_gallery_binding;
 if(prior.evidence_digest===next.evidence_digest&&prior.image_keys.length===next.image_keys.length)return false;
 q.gallery_only_approval_reuse=[...(q.gallery_only_approval_reuse||[]),{
   prior_digest:prior.evidence_digest,current_digest:next.evidence_digest,
   added_images:next.image_keys.length-prior.image_keys.length,publication_allowed:false}].slice(-24);
 q.evidence_digest=next.evidence_digest;q.editorial_gallery_binding=next;
 return true;
}
function prepareChangedEditorialEvidence(row,checked){
  const q=row?.quality_enrichment,current=editorialEvidenceDigest(checked);
  if(!q?.approved||!q.evidence_digest||!current)return false;
  if(rebindAdditiveEditorialEvidence(row,checked))return false;
  if(editorialApproved(row,checked))return false;
  if(q.evidence_digest===current&&!q.editorial_gallery_binding)return false;
  row.previous_editorial_approvals=[...(row.previous_editorial_approvals||[]),
    {evidence_digest:q.evidence_digest,sections:q.sections,audit:q.audit,...(q.editorial_gallery_binding?{editorial_gallery_binding:q.editorial_gallery_binding}:{})}];
  delete q.editorial_gallery_binding;
  q.approved=false;q.status='evidence_changed_targeted_editorial_revision';
  q.evidence_change={prior_digest:q.evidence_digest,current_digest:current,
    ...(checked.editorial_context_digest?{revision_identity:digestValue([checked.editorial_context_digest,checked.pictures?.cover_photo?.id,(checked.pictures?.candidates_with_proof||[]).map(x=>digestValue(stableValue(x))).sort()])}:{}),
    instruction:'Keep all unaffected sections verbatim. Change only claims actually affected by current evidence/choices; do not search merely to settle minor conflicts.'};
  delete q.research_feedback;delete q.information_followup_state;
  return true;
}
const CURRENT_EVIDENCE_POLICY='LUNA_CURRENT_EVIDENCE_RECONCILIATION_V1';
async function reconcileCurrentEvidence(root,dir,p,row,checked,{inspect=inspectPlace,pay,originalHints=[]}={}){
  const current=inspect(root,dir,p,row);
  if(!current)return {checked,status:'no_current_proof'};
  if(!current.automatic_card_ready)return {checked:current,status:'current_evidence_not_ready'};
  const q=row.quality_enrichment;
  // Additive gallery growth keeps an exact text approval (H8) and is rebound.
  if(q?.approved===true)rebindAdditiveEditorialEvidence(row,current);
  row.auto_release_gate=current;row.status='ready_for_import';
  if(q?.approved!==true)return {checked:current,status:'current_not_approved'};
  if(editorialApproved(row,current))return {checked:current,status:'approval_matches_current_evidence'};
  const prior={evidence_digest:q.evidence_digest||null,context_digest:q.editorial_gallery_binding?.context_digest||null};
  const record={policy:CURRENT_EVIDENCE_POLICY,prior_evidence_digest:prior.evidence_digest,prior_context_digest:prior.context_digest,
    current_evidence_digest:editorialEvidenceDigest(current),current_context_digest:current.editorial_context_digest||null};
  const sections=q.sections;
  if(typeof pay==='function'&&safeSections(sections)&&!conflicts.repairPlan(sections,current)){
    record.stage='quality_current_evidence_reaudit_'+ai.hash(JSON.stringify([record.current_context_digest,record.current_evidence_digest,ai.hash(JSON.stringify(sections))])).slice(0,24);
    const review=await paidFeedbackStage(root,dir,record.stage,()=>auditCall(p,current,sections,originalHints),auditSchema,pay,row.continuation_v2===true);
    record.review_status=review.status;
    if(review.status==='settled'){
      const audit=cardRulesAudit(normalizeEditorialAudit(review.output,current),sections,current);
      if(acceptable(audit,sections)){
        row.previous_editorial_approvals=[...(row.previous_editorial_approvals||[]),
          {evidence_digest:q.evidence_digest,sections:q.sections,audit:q.audit,...(q.editorial_gallery_binding?{editorial_gallery_binding:q.editorial_gallery_binding}:{}),superseded_by:CURRENT_EVIDENCE_POLICY}];
        q.audit=audit;delete q.editorial_gallery_binding;recordEditorialApproval(row,current);
        if(editorialApproved(row,current)){
          q.status='independently_audited_current_evidence';
          q.current_evidence_reaudits=[...(q.current_evidence_reaudits||[]),{...record,approved:true}];
          return {checked:current,status:'reaudited_on_current_evidence'};
        }
      }else{
        record.objections=true;
        row.previous_editorial_approvals=[...(row.previous_editorial_approvals||[]),
          {evidence_digest:q.evidence_digest,sections:q.sections,audit:q.audit,...(q.editorial_gallery_binding?{editorial_gallery_binding:q.editorial_gallery_binding}:{}),superseded_by:CURRENT_EVIDENCE_POLICY}];
        delete q.editorial_gallery_binding;
        q.audit=audit;q.approved=false;q.status='current_evidence_reaudit_objections';
        q.current_evidence_reaudits=[...(q.current_evidence_reaudits||[]),{...record,approved:false}];
        return {checked:current,status:'current_evidence_reaudit_objections'};
      }
    }
  }
  // No affordable or valid re-audit: withdraw, never count a stale approval.
  prepareChangedEditorialEvidence(row,current);
  if(q.approved===true){q.approved=false;delete q.editorial_gallery_binding;}
  q.status='approval_stale_current_evidence_unaudited';
  q.current_evidence_reaudits=[...(q.current_evidence_reaudits||[]),{...record,approved:false}];
  return {checked:current,status:'approval_withdrawn_current_evidence_unaudited'};
}
function inspectPlace(root,dir,p,row){
  const mediaFile=path.join(dir,'media-batch-01.json');
  if(!fs.existsSync(mediaFile))return row.auto_release_gate||null;
  const media=read(mediaFile)?.reports?.[0]||null;
  const ctx=completion.sourceReport(dir,p);
  const extraFile=path.join(dir,'luna-extra-sources.json');
  const extra=fs.existsSync(extraFile)?read(extraFile):{rounds:[]};
  const sourceSearch={rounds:new Set((extra.rounds||[]).
    filter(x=>x.search_response_id).map(x=>x.round)).size};
  return proof.inspect(row,media,{evidence:sourceAi.collectEvidence(ctx),
    site:p,sources:ctx.sources,sourceSearch});
}
async function run(root,pool,rows,proofs,{goal=5,charge,remaining,
    deepSources=completion.augmentSources,
    reextract=completion.generateDraft,inspect=inspectPlace,
    allowPartial=false,onlyIndices=null,alreadyHeldUsd=0,finalFixedCohort=false,onRefusal=null}={}){
  const baseline=unique.uniqueReady(pool,rows,proofs,(r,p)=>
    r?.status==='ready_for_import'&&p?.automatic_card_ready===true);
  const result={phase:'post_minimum_quality_enrichment',schema:1,goal,
    minimum_unique_ready:baseline.indices.length,
    started_after_minimum:baseline.indices.length>=goal,
    started_for_partial:allowPartial&&baseline.indices.length>0&&
      baseline.indices.length<goal,
    duplicates_excluded:baseline.duplicates.length,attempted:0,
    expanded:0,with_hours:0,with_access:0,unresolved:[],
    quality_pass_done:false};
  if(!result.started_after_minimum&&!result.started_for_partial)return result;
  if(typeof charge!=='function'||typeof remaining!=='function')
    throw Error('Quality pass requires existing audited charge ledger and remaining-budget oracle');
  const targetIndices=onlyIndices===null?baseline.indices.slice(0,goal):
    baseline.indices.filter(i=>onlyIndices.includes(i));
  if(!targetIndices.length)return result;
  // Only unfinished editorial work shares the remaining allocation. Do
  // not reserve again for already protected cards or a closed fixed cohort.
  const outstanding=targetIndices.filter(i=>!editorialApproved(rows[i],proofs[i]));
  const reserve=pool.independent_place_budget===true?0:scheduling.additionalReserve(
    result.started_for_partial&&!finalFixedCohort?
      scheduling.MIN_NEW_CARD_RESERVE_USD*Math.max(0,goal-baseline.indices.length):0,
    alreadyHeldUsd);
  let workLeft=outstanding.length;
  for(const i of targetIndices){
    const p=pool.candidates[i],row=rows[i],dir=path.join(root,'places',String(i+1).padStart(3,'0'));
    try{
    fs.mkdirSync(dir,{recursive:true});
    let checked=proofs[i];
    if(pool.coordinated_continuation===true)row.coordinated_continuation=true;
    bindLegacyEditorialEvidence(row,row.auto_release_gate);
    prepareChangedEditorialEvidence(row,checked);
    const spentStart=remaining();
    const needsWork=!editorialApproved(row,checked);
    if(pool.strategy_based_research===true&&needsWork){
      delete row.quality_pass_error;delete row.quality_pass_status;
      if(sitePolicy.visitorProfileEnabled(row))delete row.quality_budget_deferral;
    }
    // Recompute fair share when a card finishes; unused allocations return
    // to the remaining cards. Last outstanding card may use the surplus.
    const independent=pool.independent_place_budget===true;
    const siteAllowance=needsWork?(independent?require('../route-luna-five-sequential.cjs').placeLeftUsd(root,dir):
      scheduling.remainingAfterHold(spentStart,reserve)/Math.max(1,workLeft)*1.15):0;
    if(needsWork)workLeft--;
    const allowed=()=>Math.max(0,Math.min(scheduling.remainingAfterHold(remaining(),reserve),
      Number((siteAllowance-(spentStart-remaining())).toFixed(6))));
    const rawPay=async(_root,_dir,stage,call)=>{
      if(!scheduling.fitsOrReuse(allowed(),call,dir)){
        onRefusal?.({stage,request_sha256:call.request_sha256,reservation_usd:call.reservation_usd,available_usd:allowed(),existing_receipt:false,status:'quality_allowance_exhausted'});
        return {status:'quality_allowance_exhausted',error:'Preserve fair per-place remaining budget'};
      }
      const answer=await charge(root,dir,stage,call);
      if(['reserved_unknown','unknown_charge_requires_reconciliation'].includes(answer?.status))
        throw Error('FINANCIAL_STATE_UNSAFE: unresolved provider charge during premium work');
      return answer;
    };
    const recovery=require('./route-luna-unusable-recovery.cjs');
    const pay=recovery.wrap(rawPay,pool.continuation_v2===true||row.continuation_v2===true);
    result.attempted++;
    let gaps=qualityGaps(row,checked,p);
    // Existing costed feedback survives a restart, without repaying for a
    // second premium review or discarding previously checked visitor facts.
    if(row.quality_enrichment?.audit?.decision==='needs_more_information'&&
       !editorialApproved(row)){
      await resolveInformationFeedback(root,dir,p,row,checked,{
        pay,allowed,deepSources,inspect});
    }
    const file=path.join(dir,'place-result.json');
    // 80/20: an unclear optional hour, fee or access detail never launches
    // a paid follow-up. A safety-critical, editor-requested exception is
    // explicit and restricted to access, not routine completeness.
    if(p.editorial_safety_research_authorized===true&&!facts(checked).some(x=>x.kind==='access')&&allowed()>0.017){
      const targeted={...p,required_visit_fields:['access']};
      try{
        const statePath=path.join(dir,'luna-quality-pass.json');
        const progress=fs.existsSync(statePath)?read(statePath):{schema:1,source_attempted:false};
        if(!progress.source_attempted){
          progress.source_attempted=true;atomic(statePath,progress);
          const originalCopy=JSON.parse(JSON.stringify(row.extraction||null));
          const originalAudit=JSON.parse(JSON.stringify(row.ai_audit||null));
          const nextRound=searchFirewall.load(dir).searches.length+1;
          const change=await deepSources(root,dir,targeted,row,nextRound,pay,{allowReadyEnrichment:true,
            ...(sitePolicy.visitorProfileEnabled(row)?{researchNeed:['access']}: {})});
          progress.source_result=change.callStatus||'checked';
          atomic(statePath,progress);
          if(change.newEvidence>0&&allowed()>0.006){
            const sr=completion.sourceReport(dir,p);
            const evidence=sourceAi.lunaEvidence(sr,{preferUnusedIds:row.extraction_evidence_ids||[]});
            if(evidence.length){
              await reextract(root,dir,p,row,evidence,pay);
              // Preserve the well-written image-first teaser; source-backed
              // operational facts belong in independently audited fact proofs.
              if(originalCopy?.proposed_copy&&row.extraction)
                row.extraction.proposed_copy=originalCopy.proposed_copy;
              checked=inspect(root,dir,p,row);
              if(checked?.automatic_card_ready){
                row.auto_release_gate=checked;row.status='ready_for_import';
                proofs[i]=checked;atomic(file,row);
              }else{
                row.extraction=originalCopy;row.ai_audit=originalAudit;
                checked=inspect(root,dir,p,row);row.auto_release_gate=checked;
                atomic(file,row);
              }
            }
          }
        }
      }catch(e){
        if(/FINANCIAL_STATE_UNSAFE/u.test(String(e.message||e)))throw e;
        continuity.ensureFinanciallySettled(root);
        row.quality_pass_error=String(e.message||e).slice(0,250);atomic(file,row);
      }
    }
    checked=inspect(root,dir,p,row)||checked;proofs[i]=checked;
    // L21.4c: practical visitor passages already fetched but never read by
    // the fact extraction (e.g. cut off by the evidence window) are extracted
    // once per input state, before the editorial text is written.
    // L24.6 (new campaigns): the gap is the MISSING essential field (hours,
    // price), not "no practical fact at all" (a known accessibility note
    // must not hide missing opening hours).
    const practicalGap=c=>row.resilience_policy!==undefined?essentialGaps(p,c).length>0:operationalGap(c);
    if(informationReuse(row)&&checked?.automatic_card_ready&&practicalGap(checked)&&unreviewedOperational(dir,p,row).length){
      row.operational_extraction=row.operational_extraction||{};
      checked=await extractNewOriginals(root,dir,p,row,checked,row.operational_extraction,{pay,allowed,inspect,reextract,
        signature:feedbackInputSignature(dir,p),save:()=>atomic(file,row)});
      proofs[i]=checked;
    }
    // L21.4d: practical passages that WERE read but produced no practical
    // fact (R9 Mettnau seasonal path access) get one focused practical pass.
    if(informationReuse(row)&&checked?.automatic_card_ready&&practicalGap(checked)&&!unreviewedOperational(dir,p,row).length){
      const read=readOperational(dir,p,row);
      if(read.length){
        row.operational_focus_extraction=row.operational_focus_extraction||{};
        checked=await extractNewOriginals(root,dir,p,row,checked,row.operational_focus_extraction,{pay,allowed,inspect,reextract,
          signature:feedbackInputSignature(dir,p),save:()=>atomic(file,row),evidence:read,extractOptions:{operationalFocus:true}});
        proofs[i]=checked;
      }
    }
    if(checked?.automatic_card_ready){bindLegacyEditorialEvidence(row,row.auto_release_gate);prepareChangedEditorialEvidence(row,checked);row.auto_release_gate=checked;row.status='ready_for_import';}
    row.research_diagnosis=require('./route-luna-proof-diagnosis.cjs').describe(checked);
    gaps=qualityGaps(row,checked,p);
    const latestOriginals=completion.sourceReport(dir,p).sources;
    row.knowledge_base=knowledge.snapshot(p,latestOriginals,checked);
    atomic(file,row);
    const originalHints=sourceLeads(root,dir,p);
    // Stage 2B: write DISTINCT consumer-facing fields, then independently
    // audit claims and repetition. Incomplete QA never invalidates verified
    // photos or silently counts as final full quality.
    if(pool.strategy_based_research===true)row.strategy_based_research=true;
    // Each new attempt must have a different diagnosis/proof; do not use
    // a fixed retry count for new dossiers. Actual reservations remain hard.
    do{
      if(editorialApproved(row))break;
      const prior=row.quality_enrichment||{};
      const adaptive=row.strategy_based_research===true;
      if(adaptive&&prior.sections){
        const plan=conflicts.repairPlan(prior.sections,checked);
        if(plan){prior.conflict_repair=plan;prior.approved=false;row.quality_enrichment=prior;atomic(file,row);}
        else if(prior.conflict_repair){delete prior.conflict_repair;atomic(file,row);}
      }
      const formatRejected=Boolean(prior.sections&&!safeSections(prior.sections));
      const retryRevision=Boolean((prior.audit||formatRejected||prior.conflict_repair)&&
        (prior.audit?.decision!=='needs_more_information'||prior.evidence_change||prior.conflict_repair)&&
        !editorialApproved(row,checked)&&canRepairCopy(row,checked));
      // Never pay twice to audit identical rejected prose. At most two
      // budgeted DISTINCT revisions use prior objections; failed prose stays.
      if((prior.audit||formatRejected||prior.conflict_repair)&&!retryRevision){
        result.unresolved.push({place_ref:p.candidate_ref,missing:['failed_independent_copy_audit']});
        break;
      }
      const existing=retryRevision?null:prior.sections||reuseImageLedCopy(row,checked);
      const stage=retryRevision?
        'quality_copy_revision_'+((prior.revisions||0)+1):
        'quality_distinct_five_sections';
      const key=adaptive&&retryRevision?(prior.repair_pending||repairKey(row,checked)):null;
      if(key){prior.repair_pending=key;atomic(file,row);}
      const alreadyPaid=existing?null:existingPaidCopy(dir,stage);
      const canRecover=(pool.continuation_v2===true||row.continuation_v2===true)&&alreadyPaid&&
        (alreadyPaid.status==='unusable_paid'||alreadyPaid.status==='settled'&&!recovery.matchesSchema(alreadyPaid.output,copySchemaFor(checked)));
      // A settled repair receipt can be read even when the new allowance is
      // smaller. A fresh request must still pass rawPay's reservation check.
      const recovered=canRecover?recovery.priorCorrection(dir,stage,alreadyPaid.request_sha256):null;
      const draft=existing?{status:'settled',output:existing}:
        recovered||(canRecover?await recovery.recover(root,dir,stage,
          copyCall(p,row,checked,originalHints,{budgetUsd:allowed()}),rawPay,{previous:alreadyPaid}):
          alreadyPaid||await pay(root,dir,stage,copyCall(p,row,checked,originalHints,{budgetUsd:allowed()})));
      if(draft.status==='settled'){
        const sections=adaptive&&prior.conflict_repair?
          conflicts.applyRepair(prior.sections,draft.output,prior.conflict_repair):draft.output;
        const duplicate=adaptive&&retryRevision&&JSON.stringify(sections)===JSON.stringify(prior.sections);
        if(duplicate){prior.repair_keys=[...new Set([...(prior.repair_keys||[]),key])];delete prior.repair_pending;
          prior.revisions=(prior.revisions||0)+1;prior.status='identical_revision_no_new_audit';atomic(file,row);break;}
        row.quality_enrichment={schema:1,approved:false,sections,
          ...(adaptive?{repair_keys:[...new Set([...(prior.repair_keys||[]),...(key?[key]:[])])],
            information_followup_history:[...(prior.information_followup_history||[]),...(prior.information_followup_state?.phase==='done'?[prior.information_followup_state]:[])]}:{}),
          audit:null,status:'draft_received',
          revisions:(prior.revisions||0)+(retryRevision?1:0),
          reused_independently_audited_image_copy:!retryRevision&&!prior.sections&&Boolean(existing)};
        atomic(file,row);
        const pendingConflict=adaptive?conflicts.repairPlan(sections,checked):null;
        if(pendingConflict){
          row.quality_enrichment.conflict_repair=pendingConflict;
          row.quality_enrichment.status='structured_conflict_repair_required';atomic(file,row);
          if(allowed()>0.001&&canRepairCopy(row,checked))continue;
          break;
        }
        if(safeSections(sections)){
          const audit=await pay(root,dir,'quality_distinct_sections_audit',
            auditCall(p,checked,sections,originalHints));
          if(audit.status==='settled'){
            if(pool.strategy_based_research===true){delete row.quality_pass_error;delete row.quality_pass_status;}
            row.quality_enrichment.audit=cardRulesAudit(normalizeEditorialAudit(audit.output,checked),sections,checked);
            row.quality_enrichment.approved=acceptable(row.quality_enrichment.audit,sections);
            if(row.quality_enrichment.approved)recordEditorialApproval(row,checked);
            row.quality_enrichment.status=row.quality_enrichment.approved?
              'independently_audited':'quality_objections';
            atomic(file,row);
            // Reviewer has only a question, no new evidence authority.
            // Resolve against exactly relevant unused claims first, otherwise
            // one targeted research call and one revised editorial review.
            if(researchFeedback(row.quality_enrichment.audit,p,row))
              await resolveInformationFeedback(root,dir,p,row,checked,{
                pay,allowed,deepSources,inspect});
          }else if(pool.strategy_based_research===true){
            row.quality_pass_status=audit.status||'audit_response_missing';
            row.quality_pass_error=String(audit.error||audit.status||'audit_response_missing').slice(0,250);
            atomic(file,row);
          }
        }else row.quality_enrichment.status='weak_sections_or_low_budget';
      }else{
        row.quality_pass_error=draft.error||draft.status;
        if(pool.strategy_based_research===true)row.quality_pass_status=draft.status||'draft_response_missing';
        if(adaptive&&key&&draft.status==='unusable_paid'){
          prior.repair_keys=[...new Set([...(prior.repair_keys||[]),key])];delete prior.repair_pending;
          prior.revisions=(prior.revisions||0)+1;atomic(file,row);
        }
        break;
      }
      // An unaudited draft is resumed rather than rewritten; an unanswered
      // information question is handled only by its dedicated source path.
      if(!adaptive||row.quality_enrichment?.audit?.decision==='needs_more_information')break;
      if(!row.quality_enrichment?.audit&&!row.quality_enrichment?.conflict_repair&&
        (safeSections(row.quality_enrichment?.sections)||!canRepairCopy(row,checked)))break;
    }while(allowed()>0.001&&!editorialApproved(row));
    if(sitePolicy.visitorProfileEnabled(row)&&searchFirewall.isPrechargeRefusal(row.quality_pass_status)&&row.quality_pass_status!=='time_budget_exhausted')
      row.quality_budget_deferral={allowance_usd:allowed(),input_signature:feedbackInputSignature(dir,p)};
    // L22: targeted information upgrade. An approved card that lacks a field
    // ESSENTIAL for its place type (e.g. bath: hours + admission) keeps
    // searching while the place allowance permits, but only via NEW source
    // strategies (search firewall) and never re-fetching attempted URLs.
    if(checked?.card_content_rules===true&&editorialApproved(row,checked)){
      checked=await informationUpgrade(root,dir,p,row,checked,{pay,allowed,inspect,reextract,deepSources,save:()=>atomic(file,row)});
      proofs[i]=checked;
    }
    // L21.8: every count, export and later decision uses the CURRENT
    // persisted evidence. An approval bound to an older state is re-audited
    // once (same sections, current proof) or honestly withdrawn.
    if(sitePolicy.visitorProfileEnabled(row)){
      const reconciled=await reconcileCurrentEvidence(root,dir,p,row,checked,{inspect,pay,originalHints});
      checked=reconciled.checked;proofs[i]=checked;
      result.current_evidence=[...(result.current_evidence||[]),{place_ref:p.candidate_ref,status:reconciled.status}];
      atomic(file,row);
    }
    if(editorialApproved(row,checked))result.expanded++;
    const visitor=sitePolicy.visitorFieldSummary(checked);
    if(visitor){
      const state=visitor.field_status.opening_hours;
      if(state==='verified')result.with_hours++;
      if(state==='qualified_guidance')result.with_hours_guidance=(result.with_hours_guidance||0)+1;
      if(state==='evidenced_not_applicable')result.hours_not_applicable=(result.hours_not_applicable||0)+1;
      (result.visitor_field_assessments||(result.visitor_field_assessments=[])).push(visitor);
    }else if(!checked?.visitor_information_profile){
      if(facts(checked).some(x=>x.kind==='opening_hours'))result.with_hours++;
      else if(!needsOpeningHours(p))result.hours_not_applicable=(result.hours_not_applicable||0)+1;
    }
    if(visitor?visitor.field_status.access==='verified':!checked?.visitor_information_profile&&!qualityGaps(row,checked,p).access)result.with_access++;
    const after=qualityGaps(row,checked,p);
    if(after.opening_hours||after.access||after.independent_facts)
      (result.optional_information_gaps||(result.optional_information_gaps=[]))
        .push({place_ref:p.candidate_ref,
          omitted_or_unconfirmed:Object.keys(after).filter(k=>k!=='structured_copy'&&after[k])});
    if(after.structured_copy)
      result.unresolved.push({place_ref:p.candidate_ref,missing:['structured_copy']});
    atomic(file,row);
    }catch(error){
      // Do not turn a financial/identity failure into a harmless text error.
      if(/FINANCIAL_STATE_UNSAFE|Historical candidate checkpoint|Place directory belongs to different candidate|invalid immutable|Candidate queue belongs to another experiment/iu
        .test(String(error?.message||error)))throw error;
      continuity.ensureFinanciallySettled(root);
      result.unresolved.push({place_ref:p?.candidate_ref||null,
        missing:['isolated_quality_review_technical_failure']});
      if(row){
        row.quality_pass_error=String(error?.message||error).slice(0,250);
        atomic(path.join(dir,'place-result.json'),row);
      }
      // Remaining cards still receive their independent quality audit.
    }
  }
  const completed=targetIndices.filter(i=>editorialApproved(rows[i],sitePolicy.visitorProfileEnabled(rows[i])?proofs[i]:rows[i]?.auto_release_gate)).length;
  result.quality_pass_done=result.unresolved.length===0&&completed===targetIndices.length&&
    (onlyIndices!==null||baseline.indices.length>=goal);
  result.premium_audited_count=completed;
  result.remaining_budget_eur=Number((remaining()*1.2).toFixed(6));
  result.status=result.quality_pass_done?'all_requested_cards_fully_enriched':
    result.started_for_partial?'partial_ready_cards_quality_attempted':
    'minimum_ready_quality_gaps_recorded';
  atomic(path.join(root,'luna-quality-summary.json'),result);
  return result;
}
module.exports={CARD_FIELDS,copySchemaFor,essentialFields,essentialGaps,informationUpgrade,CARD_RULES_DE,cardRuleIssues,cardRulesAudit,readOperational,unreviewedOperational,operationalGap,equivalentQuestion,equivalentReviewed,informationReuse,extractNewOriginals,CURRENT_EVIDENCE_POLICY,reconcileCurrentEvidence,inspectPlace,currentEvidence,feedbackInputSignature,feedbackBudgetPaused,nextFeedbackStrategy,repairKey,canRepairCopy,editorialEvidenceDigest,bindLegacyEditorialEvidence,prepareChangedEditorialEvidence,recordEditorialApproval,rebindAdditiveEditorialEvidence,normalizeEditorialAudit,reuseImageLedCopy,canResumeInformationBudget,semanticCoverageCall,qualityGaps,needsOpeningHours,nearDuplicate,safeSections,acceptable,editorialApproved,researchFeedback,resolveInformationFeedback,revisionDiagnoses,existingPaidCopy,copyCall,auditCall,sourceLeads,run};

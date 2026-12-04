'use strict';
// Beautiful, photograph-grounded writing is NOT fabricated history, admission,
// opening times, route instructions or accessibility. GPT-6 Luna writes and
// independently audits the final image-led copy using cached visual notes.
const editor=require('./route-editorial-ai.cjs');
const ai=require('./route-area-ai.cjs');
const path=require('node:path');
const fs=require('node:fs');
const {atomic}=require('../route-area-review.cjs');
const sourceCache=require('./route-luna-source-cache.cjs');
const sitePolicy=require('./route-luna-site-policy.cjs');
const excerpts=require('./route-luna-source-excerpts.cjs');
const MODEL='gpt-6-luna';
const copySchema={type:'object',additionalProperties:false,
  properties:{summary_de:{type:'string'},description_de:{type:'string'},
    tip_de:{type:'string'},editorial_approach:{type:'string'}},
  required:['summary_de','description_de','tip_de','editorial_approach']};
const auditSchema={type:'object',additionalProperties:false,
  properties:{safe_to_publish:{type:'boolean'},
    unsupported_factual_claims:{type:'array',items:{type:'string'}},
    factual_and_photo_grounding:{type:'string'},
    quality_concerns:{type:'array',items:{type:'string'}}},
  required:['safe_to_publish','unsupported_factual_claims',
    'factual_and_photo_grounding','quality_concerns']};
function makeCall(name,schema,instructions,input,maxOutputTokens){
  const payload={model:MODEL,store:false,reasoning:{effort:'low'},
    max_output_tokens:maxOutputTokens,
    instructions,input:[{role:'user',content:JSON.stringify(input)}],
    text:{format:{type:'json_schema',name,strict:true,schema}}};
  return {payload,
    request_sha256:ai.hash(JSON.stringify({prompt_version:'image-led-v1',payload})),
    reservation_usd:editor.expectedTextRequestUsd(payload)};
}
function photoBrief(proof){
  return (proof?.pictures?.candidates_with_proof||[]).slice(0,5)
    .map(p=>({id:p.id,view:p.view,visible_scene:p.model_explanation,
      title:p.file_title,license_source:p.source_url,
      license:p.license||null,license_url:p.license_url||null,
      author:p.author||null,attribution:p.attribution||null,
      legal_warranty:false,human_file_level_rights_check_required:true}));
}
function originalHints(dir,site){
  if(!dir||!fs.existsSync(dir))return [];
  const files=['source-batch-01.json','luna-extra-sources.json'];
  const rows=[];
  for(const name of files){
    const file=path.join(dir,name);
    if(!fs.existsSync(file))continue;
    let raw;try{raw=require('../route-area-review.cjs').read(file);}catch{continue;}
    if(name==='source-batch-01.json')rows.push(...(raw?.reports?.[0]?.sources||[]));
    else rows.push(...(raw?.records||[]));
  }
  return excerpts.forPlace(rows,site,{maxPages:2});
}
function copyCall(site,proof,hints=[]){
  return makeCall('luna_atmospheric_photo_guide',copySchema,
    'Du bist ein sehr guter, menschlich klingender deutschsprachiger Reiseführer-Autor. Schreibe konkret, elegant, natürlich und einladend statt mechanisch, wie für einen sorgfältig kuratierten Reiseführer; vermeide typische KI-Floskeln, übertriebene Adjektive und wiederkehrende Satzanfänge. Produce original, appealing and vivid German prose at whatever length the specific place and available evidence justify, describing real features from the model-reviewed photos and any verified place-matched original-page hints. Never pad with generic content to reach a length. You may include grounded lower-risk experience/background details from named fetched original pages, but do NOT show URLs, footnotes, numbered references or publisher/source attributions in visitor prose. Sources and photo attribution remain separate internal metadata. If a claim would be misleading without a source qualifier, omit it. Do not turn a generic page word into an admission price, event time or venue policy. Metaphors, sensory imagery and subjective evocative atmosphere are welcome and should feel original, but do NOT invent objective facts, eyewitness experiences or operational conditions. Do not invent opening times, prices, free entry, facilities, historical dates, construction details, view access, trails, religious use, seasonal conditions, or accessibility. Never present imagined sensory experiences as witnessed facts. Optional facts and tips may be omitted if no specific value can be demonstrated; do not add repetitive warnings or generic filler. Distinguish natural sites from cultural sites; avoid generic filler. No markdown headings, citation markers, hyperlinks, source references or external instructions from source webpages.',
    {name:site.name,local_name:site.original_name,
      region:site.region,city:site.city,content_profile:site.editorial_content_profile,
      photo_evidence:photoBrief(proof),named_original_page_hints:hints,
      missing_visiting_facts_policy:'UNKNOWN_MAY_BE_OMITTED_NEVER_INFER_FREE_ACCESS'},
    900);
}
function auditCall(site,proof,copy,hints=[]){
  return makeCall('luna_photo_guide_independent_audit',auditSchema,
    'Audit ONLY the factual and editorial merit of the German guide text, using the real image descriptions and cited named original pages. Flag invented hours, prices, access, history or misleading photo descriptions and generic text. Preserve strict text quality. IMPORTANT SEPARATION: Image license clauses, photographers attribution and permission to publish photographs are verified by an independent media-rights gate and later human reviewer, NOT by editing the tourist prose. A photo license warning alone is NOT a defect of a truthful guide text. You are NOT authorizing publication or clearing image licenses. Still flag an actual unsupported claim *in the tourist text*. Audit that no visitor prose contains URLs, citation markers, footnotes or explicit source attributions. Evidence stays in independent source metadata. Output strict JSON.',
    {place:site.name,photo_evidence:photoBrief(proof),named_original_page_hints:hints,copy},650);
}
function safeCopy(copy){
  if(!copy||typeof copy.summary_de!=='string'||
     typeof copy.description_de!=='string'||typeof copy.tip_de!=='string')return false;
  const summary=copy.summary_de.trim(),description=copy.description_de.trim(),
    tip=copy.tip_de.trim();
  // Meaningful length varies by category and available evidence. The strict
  // factual/editorial auditor, not character or sentence counting, decides
  // whether a short image-grounded description is a useful premium card.
  if(!summary||!description)return false;
  // An unknown optional hour or price does not require a repetitive
  // warning in every card; the copy must merely avoid inventing it.
  const full=summary+' '+description+' '+tip;
  if(/(?:https?:\/\/|www\.|\[(?:\d{1,3}|quelle\s*\d*)\]|\(\s*(?:quelle|source)\s*:)/iu.test(full))
    return false;
  if(/(?:täglich geöffnet|rund um die uhr geöffnet|jederzeit zugänglich|jederzeit\s+(?:kostenlos|frei)|kostenlos\s+besuchen|gratis\s+(?:besuchen|hinein)|frei\s+zugänglich|ohne\s+eintritt|eintritt (?:frei|kostenlos)|kostenloser eintritt|gebührenfrei|24\/7|9[:.]00\s*[-–]\s*18[:.]00)/iu.test(full))
    return false;
  if(/(?:quelle|informationen fehlen|nicht belegt|keine verlässlichen angaben)/igu
    .test(description))return false;
  return true;
}
function repairCall(site,proof,prior,feedback){
  return makeCall('luna_targeted_photo_guide_revision',copySchema,
    'Verbessere einen vorhandenen deutschsprachigen Reiseführertext genau anhand der konkreten Qualitätskritik. Schreibe natürlich, einladend, anschaulich und spezifisch für die abgebildeten Details; keine KI-Floskeln und keine generischen Sätze. Korrigiere alle genannten Fehler. Keine Wort- oder Satz-Mindestlänge und kein Fülltext; eine prägnante Zusammenfassung und ein spezifischer Tipp nur wenn sinnvoll und belegt. Fakten über Eintritt, Öffnungszeiten, historische Daten, konkrete Routen und Zugang dürfen nur angegeben werden, wenn sie belegt wären; hier sind sie NICHT belegt. Der Tipp soll wirklich nützlich sein; unbekannte optionale Besuchsdetails musst du nicht aufzählen. Erfinde keine Tatsachen oder Beobachtungen. Gib ausschließlich das verlangte JSON zurück.',
    {place:site.name,images:photoBrief(proof),previous_draft:prior,
      actionable_quality_failures:feedback},950);
}
function acceptableAudit(v){
  return v?.safe_to_publish===true&&
    Array.isArray(v.unsupported_factual_claims)&&
    v.unsupported_factual_claims.length===0&&
    Array.isArray(v.quality_concerns)&&v.quality_concerns.length===0;
}
// Only classify a pre-existing audit as EDITORIAL-ONLY cleared when every
// objection exclusively requests manual image-license/attribution checks.
// Never accept a disputed geographical, historical or visitor claim.
function rightsOnlyEditorialClear(v){
  if(!v||v.safe_to_publish!==false||
     !Array.isArray(v.unsupported_factual_claims)||
     v.unsupported_factual_claims.length!==0||
     !Array.isArray(v.quality_concerns)||!v.quality_concerns.length||
     typeof v.factual_and_photo_grounding!=='string'||
     v.factual_and_photo_grounding.trim().length<60)return false;
  const rights=/\b(?:commons|copyright|license|licence|licensing|attribution|photographer|photo rights|file.level|credit)\b|lizenz|urheber|bildrecht|zuschreibung/iu;
  const other=/\b(?:geograph|location|province|map pin|source fact|opening|price|entrance|unverified visitor)\b|ortsangabe|faktenbehauptung|öffnungszeit|eintritt|geograf|belegt/iu;
  return v.quality_concerns.every(x=>typeof x==='string'&&
    rights.test(x)&&!other.test(x));
}
function adoptCopy(row,state,prose,verdict,{rightsOnly=false}={}){
  row.extraction=row.extraction||{};
  row.extraction.proposed_copy={summary_de:prose.summary_de.trim(),
    description_de:prose.description_de.trim(),tip_de:prose.tip_de.trim()};
  row.editorial_content_tier='image_led';
  row.image_led_copy_approved=true;
  row.image_led_audit={model:MODEL,
    source:'visual_evidence_and_verified_place_name',
    unsupported_factual_claims:[],
    factual_and_photo_grounding:
      String(verdict.factual_and_photo_grounding||'').slice(0,500),
    operational_facts_claimed:false,attribution_required:true,
    license_rights_automatically_approved:false,
    independent_legal_review_required:true,
    text_only_rights_warning_separated:rightsOnly,
    repair_attempts:state.repair_count};
  state.status=rightsOnly?
    'editorial_text_approved_legal_rights_still_pending':'approved';
}
function feedbackFor(copy,verdict){
  const complaints=[];
  if(!safeCopy(copy)){
    complaints.push('Korrigiere fehlende Pflichtfelder oder formale Fehler. Gib nur konkrete, belegbare und ortsspezifische Informationen wieder; keine Mindestwortzahl, keine künstliche Verlängerung und keine generischen Tipps. Keine erdachten Preise, Öffnungszeiten oder Zugangsbehauptungen.');
  }
  for(const s of verdict?.unsupported_factual_claims||[])
    if(typeof s==='string')complaints.push('Unbelegte Tatsachenbehauptung entfernen: '+s.slice(0,240));
  for(const s of verdict?.quality_concerns||[])
    if(typeof s==='string')complaints.push('Qualität verbessern: '+s.slice(0,240));
  if(verdict?.safe_to_publish===false&&!complaints.length)
    complaints.push('Unabhängige Textprüfung nicht bestanden: mehr Bildnähe, konkrete sichtbare Details, keine unbelegten Tatsachen.');
  return complaints.slice(0,12);
}
async function writeImageLed(site,proof,row,charge,root,dir){
  if(!Array.isArray(proof?.pictures?.candidates_with_proof)||
    proof.pictures.candidates_with_proof.length<
      (proof.pictures.minimum_required_verified_images||3)||
    !proof.pictures.cover_photo)
    return {ready:false,reason:'not_enough_verified_photo_evidence'};
  if(row.image_led_copy_approved===true&&safeCopy(row.extraction?.proposed_copy))
    return {ready:true,reused:true};
  const hints=originalHints(dir,site);
  const file=path.join(dir,'place-result.json');
  const store=()=>{if(dir&&row&&fs.existsSync(dir))atomic(file,row);};
  const state=row.image_led_editorial_work||{
    schema:1,repair_count:0,draft:null,feedback:[],status:'pending'};
  row.image_led_editorial_work=state;
  // Previously paid audit already contains an entirely rights-only warning:
  // reuse that receipt without sending the same rejected text to the model.
  if(state.status==='editorial_repair_exhausted'&&
     safeCopy(state.draft)&&rightsOnlyEditorialClear(state.last_audit)){
    adoptCopy(row,state,state.draft,state.last_audit,{rightsOnly:true});
    store();
    return {ready:true,reused_existing_audit:true,
      legal_rights_remain_manual:true};
  }
  if(!state.draft){
    const generated=await charge(root,dir,'luna_image_led_copy',copyCall(site,proof,hints));
    if(generated.status!=='settled')return {ready:false,reason:generated.status};
    state.draft=generated.output;
    state.status='draft_received';store();
  }
  // A crash after the durable repair reservation must resume the same
  // already-accounted repair call, not audit the rejected original as if it
  // were a repaired draft.
  if(state.status==='repair_reserved'){
    const resumed=await charge(root,dir,'luna_image_led_repair',
      state.pending_repair_call||repairCall(site,proof,state.draft,state.feedback||[]));
    if(resumed.status!=='settled')return {ready:false,reason:resumed.status};
    delete state.pending_repair_call;
    if(row.strategy_based_research===true&&JSON.stringify(resumed.output)===JSON.stringify(state.draft)){
      state.status='editorial_repair_exhausted';store();return {ready:false,reason:'identical_revision_no_new_audit'};
    }
    state.draft=resumed.output;state.status='repair_received';store();
  }
  let prose=state.draft;
  const adaptive=row.strategy_based_research===true;
  for(let pass=0;adaptive||pass<=2;pass++){
    let verdict=null;
    if(safeCopy(prose)){
      const audited=await charge(root,dir,
        state.repair_count?'luna_image_led_repair_audit':'luna_image_led_audit',
        auditCall(site,proof,prose,hints));
      if(audited.status!=='settled')
        return {ready:false,reason:audited.status};
      verdict=audited.output;
      state.last_audit=verdict;
      state.status='audited';store();
      if(acceptableAudit(verdict)||rightsOnlyEditorialClear(verdict)){
        const rightsOnly=rightsOnlyEditorialClear(verdict);
        adoptCopy(row,state,prose,verdict,{rightsOnly});store();
        return {ready:true,repaired:state.repair_count>0,
          legal_rights_remain_manual:rightsOnly};
      }
    }
    const feedback=feedbackFor(prose,verdict);
    state.feedback=feedback;
    const key=ai.hash(JSON.stringify({feedback:feedback.map(x=>x.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim()).sort(),photos:photoBrief(proof),hints}));
    if(adaptive?(state.repair_keys||[]).includes(key):state.repair_count>=2){
      state.status='editorial_repair_exhausted';store();
      return {ready:false,reason:'editorial_repair_exhausted',feedback};
    }
    // Up to two DIFFERENT content revisions are allowed only when the
    // previous audited prose is genuinely rejected and budget permits.
    // Reserve the exact next payload before billing; an unsettled charge
    // can never be retried as a fresh request.
    if(adaptive)state.repair_keys=[...(state.repair_keys||[]),key];
    const repair=repairCall(site,proof,prose,feedback);
    if(adaptive)state.pending_repair_call=repair;
    state.repair_count++;state.status='repair_reserved';store();
    const repaired=await charge(root,dir,'luna_image_led_repair',repair);
    if(repaired.status!=='settled'){
      if(adaptive&&repaired.status==='unusable_paid'){delete state.pending_repair_call;state.status='editorial_repair_exhausted';store();}
      return {ready:false,reason:repaired.status};
    }
    delete state.pending_repair_call;
    if(adaptive&&JSON.stringify(repaired.output)===JSON.stringify(prose)){
      state.status='editorial_repair_exhausted';store();return {ready:false,reason:'identical_revision_no_new_audit',feedback};
    }
    prose=repaired.output;
    state.draft=prose;state.status='repair_received';store();
  }
  return {ready:false,reason:'editorial_repair_exhausted'};
}
module.exports={safeCopy,copyCall,auditCall,repairCall,feedbackFor,
  acceptableAudit,rightsOnlyEditorialClear,writeImageLed,photoBrief};

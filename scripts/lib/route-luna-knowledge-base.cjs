'use strict';
// Reusable, source-traceable evidence inventory. NO model calls, no paid
// source checks, no promotion of tentative excerpts into approved live facts.
// An informational question can be answered only by a TOPIC-RELEVANT item,
// not merely because a different background paragraph happens to exist.
const crypto=require('node:crypto');
const sitePolicy=require('./route-luna-site-policy.cjs');
const sourceCache=require('./route-luna-source-cache.cjs');
const {balanced}=require('./route-luna-context-packet.cjs');

// No topical regex may decide what Luna is allowed to learn. Only
// original-page identity and explicit provenance gate entry to this index.
// Current prices, access and opening hours still need a separate fact audit.
const UNCLASSIFIED_CONTEXT='original_source_context_for_semantic_review';
const STOP=new Set(('was wie warum welche welcher welchen welches wer wo wann wieso seit kann koennen koennte '+
 'sind ist gibt dort sich dem den der die das ein eine einer einem eines und oder mit fuer im am an auf aus zu zur zum '+
 'nach vor bei ueber unter als besonders besondere besonderen konkreten konkrete konkret unterschiedlich unterscheiden '+
 'macht einzigartig zeigen entdecken besucher besuchern ort stelle welche tatsache information fakten text '+
 'leben geschichte hintergrund besonderheit besuch erfahrbar interessant wo befinden ' +
 'praegen praegt geschuetzt geschuetzten lebensraum hier laut aktuell aktuellen seltene seltenen').split(/\s+/u));

function cleanText(s){return String(s||'').replace(/\s+/gu,' ').trim();}
function normalized(s){return cleanText(s).toLocaleLowerCase('de')
  .replace(/ä/gu,'ae').replace(/ö/gu,'oe').replace(/ü/gu,'ue')
  .replace(/ß/gu,'ss').normalize('NFKC');}
function stem(w){
  return w.length>7&&/(?:ern|eren|em|es|en|er|e|n|s)$/u.test(w)?
    w.replace(/(?:ern|eren|em|es|en|er|e|n|s)$/u,''):w;
}
function tokenList(text,place={}){
  const placeWords=new Set([...String(place.name||'').split(/\s+/u),
    ...String(place.original_name||'').split(/\s+/u),
    ...String(place.city||'').split(/\s+/u)]
    .flatMap(s=>(normalized(s).match(/[a-z0-9]{4,}/gu)||[]))
    .flatMap(w=>[w,stem(w)]).filter(x=>x.length>=3));
  return [...new Set((normalized(text).match(/[a-z0-9]{4,}/gu)||[])
    .filter(w=>!STOP.has(w))
    .map(stem)
    .filter(w=>w.length>=4&&!STOP.has(w)&&!placeWords.has(w)))];
}
function topicTags(_s){
  // These are candidates, not pre-labeled historical/visitor "facts".
  // The actual language model evaluates relevance against the exact task.
  return [UNCLASSIFIED_CONTEXT];
}
function itemId(kind,url,scope,text){
  return crypto.createHash('sha256').update([kind,url||'',scope||'',normalized(text)].join('|')).digest('hex').slice(0,24);
}
function sourceExcerpts(record,place){
  if(!record?.source_url||!sitePolicy.titleRelevant(record,place)||
     !/^[a-f0-9]{64}$/iu.test(record.page_sha256||''))return [];
  const fields=[{text:record.identity_excerpt,field:'identity_excerpt'},
    ...(record.evidence||[]).filter(e=>e?.source_url===record.source_url)
      .map(e=>({text:e.snippet,field:e.field||e.kind||'context',context_region:e.context_region}))];
  const result=[];
  for(const field of fields){
    const input=String(field.text||'').trim();
    // The new HTML extractor already provides bounded original windows.
    // Do not split a table row, qualifier or a short suffix a second time.
    if(field.field!=='identity_excerpt'&&input&&input.length<=500&&
       (record.source_text_extraction||
        (input.length<8&&require('./route-fact-review.cjs').sourceEvidence(record,place.candidate_ref)
          .some(e=>e.field===field.field&&e.snippet===field.text)))){
      result.push({field:field.field,text:input,...(field.context_region?{context_region:field.context_region}:{}),
        status:'unverified_original_context_not_a_current_visitor_fact'});continue;
    }
    // Preserve narrative clauses and original site passages regardless of
    // whether words like museum, garden, history or panorama are present.
    for(const sentence of input.split(/(?<=[.!?])\s+|;\s+|\n+/u)){
      let remaining=cleanText(sentence);
      while(remaining.length>=8){
        let end=Math.min(450,remaining.length);
        if(end<remaining.length){
          const space=remaining.lastIndexOf(' ',end);
          if(space>240)end=space;
        }
        const text=remaining.slice(0,end).trim();
        remaining=remaining.slice(end).trim();
        if(text.length>=8){
          // Let snapshot() deduplicate all original context centrally so
          // its exact duplicate-suppression metric remains auditable.
          result.push({field:field.field,text,...(field.context_region?{context_region:field.context_region}:{}),
            status:'unverified_original_context_not_a_current_visitor_fact'});
        }
      }
    }
  }
  return result;
}
function contextClues(record,site={}){
  return [...new Set(sourceExcerpts(record,site).map(x=>x.text.slice(0,480)))].slice(0,5);
}
function contentOverlap(a,b){
  // Exact equality only. Shared vocabulary can conceal opposite claims,
  // extra conditions, dates or different numbers. Let the existing AI decide.
  return normalized(a)===normalized(b)?1:0;
}
function snapshot(site={},records=[],proof=null,photoProof=[]){
  const named=[],items=[],seenUrls=new Set(),seenFacts=new Map();
  let deduped=0;
  for(const record of records||[]){
    if(!sourceCache.supportedRecord(record)||
       !sitePolicy.titleRelevant(record,site)||seenUrls.has(record.source_url))continue;
    seenUrls.add(record.source_url);
    const extracted=sourceExcerpts(record,site);
    if(extracted.length)named.push({source_url:record.source_url,
      page_sha256:record.page_sha256,checked_at:record.checked_at||null,
      status:'named_original_context_lead_not_current_visitor_fact',
      extracts:extracted.slice(0,5).map(e=>e.text.slice(0,480))});
    for(const e of extracted){
      const exact=cleanText(e.text);
      const reference={source_url:record.source_url,page_sha256:record.page_sha256,
        checked_at:record.checked_at||null,field:e.field,...(e.context_region?{context_region:e.context_region}:{})};
      const duplicate=seenFacts.get(exact);
      if(duplicate){
        if(!duplicate.source_refs.some(x=>x.source_url===reference.source_url&&x.page_sha256===reference.page_sha256&&x.field===reference.field&&x.context_region===reference.context_region))
          duplicate.source_refs.push(reference);
        if(!e.context_region)delete duplicate.context_region;
        deduped++;continue;
      }
      const item={id:record.source_text_extraction?crypto.createHash('sha256').update(JSON.stringify(['original',record.source_url,e.field,e.text])).digest('hex').slice(0,24):itemId('original',record.source_url,e.field,e.text),
        kind:'original_context',topic_tags:topicTags(e.text),
        field:e.field,source_url:record.source_url,...(e.context_region?{context_region:e.context_region}:{}),
        page_sha256:record.page_sha256,checked_at:record.checked_at||null,
        text:record.source_text_extraction?e.text:e.text.slice(0,480),
        evidence_status:'original_named_page_context_lead_not_claim_audited',
        precise_current_visit_facts_allowed:false,source_refs:[reference]};
      seenFacts.set(exact,item);items.push(item);
    }
  }
  const approved=(proof?.visitor_information?.accepted_fact_proofs||[])
    .filter(x=>x&&typeof x.value!=='undefined'&&x.source_url)
    .map(x=>({kind:x.kind,value:x.value,scope:x.scope,
      source_url:x.source_url,checked_at:x.checked_at,
      status:'pre_checked_individual_claim'}));
  for(const fact of approved){
    const value=cleanText(fact.value);
    if(!value)continue;
    const id=itemId('approved',fact.source_url,JSON.stringify([fact.kind,fact.scope]),value);
    if(items.some(x=>x.id===id))continue;
    items.push({id,kind:'approved_fact',topic_tags:topicTags(value),
      field:fact.kind,source_url:fact.source_url,
      page_sha256:null,checked_at:fact.checked_at||null,text:value,
      evidence_status:'independently_accepted_fact',
      precise_current_visit_facts_allowed:true});
  }
  const photos=(photoProof||proof?.pictures?.candidates_with_proof||[])
    .filter(x=>x&&x.id&&typeof (x.model_explanation||x.scene||'')==='string')
    .map(x=>({id:x.id,view:x.view,
      scene:x.model_explanation||x.scene||'',
      status:'independently_checked_media_identity_and_license'})).slice(0,5);
  const byTopic={};
  for(const item of items)for(const topic of item.topic_tags)
    byTopic[topic]=(byTopic[topic]||0)+1;
  return {schema:2,place_ref:site.candidate_ref||null,
    context_clues:named.slice(0,8),accepted_facts:approved,
    verified_photo_scenes:photos,
    knowledge_items:items,
    distinct_knowledge_items:items.length,
    duplicate_context_snippets_suppressed:deduped,
    topic_coverage:byTopic,
    current_operations_only_from_accepted_facts:true,
    do_not_infer_opening_hours_price_or_access_from_context:true,
    unverified_original_context_is_only_a_prose_lead:true,
    copied_from_existing_sources_no_new_billable_calls:true};
}
// Cheap, conservative relevance filter. A different original article is
// NOT necessarily an answer to the editor's specific missing question.
// False negatives trigger one budgeted targeted search; false positives
// must not silently promote unrelated material into "resolved" content.
// A semantic negative is specific to the exact original page version.
function reviewKey(x){
 const refs=(x.source_refs||[]).map(r=>[r.source_url,r.page_sha256,r.field,r.context_region||null]).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
 return crypto.createHash('sha256').update(JSON.stringify([x.id,x.page_sha256||null,x.source_url,x.text,x.evidence_status,refs])).digest('hex');
}
function matchResearchGap(bank,feedback,{place={},existingSections={},excludedIds=[],excludedReviewKeys=[],maxBytes=14000,onlyIds=null}={}){
  const question=cleanText(feedback?.question);
  if(question.length<12)return {answered:false,semantic_review_possible:false,
    reason:'no_specific_question',matched_items:[]};
  // We do NOT pretend that literal word overlap proves a meaningful answer.
  // Send separately attributed, as-yet-unused passages to the existing
  // AI copywriter and its independent Premium audit BEFORE paying for new web.
  const excluded=new Set(excludedIds),versions=new Set(excludedReviewKeys);
  const eligible=(bank?.knowledge_items||[])
    .filter(x=>x?.id&&x?.text&&!excluded.has(x.id)&&
      (x.kind==='original_context'||x.kind==='approved_fact'))
    .filter(x=>!Object.values(existingSections||{}).some(t=>typeof t==='string'&&cleanText(t)===cleanText(x.text)))
    .filter(x=>!versions.has(reviewKey(x)))
    .map(x=>({id:x.id,review_key:reviewKey(x),source_url:x.source_url,page_sha256:x.page_sha256||null,
      evidence_status:x.evidence_status,text:x.text,...(x.context_region?{context_region:x.context_region}:{}),
      kind:x.kind,topic_tags:x.topic_tags}));
  const byId=onlyIds?new Map(eligible.map(x=>[x.id,x])):null;
  const candidates=onlyIds?onlyIds.map(id=>byId.get(id)).filter(Boolean):balanced(eligible,{maxBytes});
  return {answered:false,semantic_review_possible:candidates.length>0,
    reason:candidates.length?'original_evidence_available_for_ai_semantic_review':
      'no_unused_attributed_evidence_for_ai_semantic_review',
    missing_question:question,matched_items:candidates,available_item_count:eligible.length};
}
module.exports={contextClues,snapshot,matchResearchGap,reviewKey,tokenList,topicTags,contentOverlap};

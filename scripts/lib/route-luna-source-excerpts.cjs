'use strict';
// Cached SOURCE TEXT, not model invention: compact, bounded evidence hints
// for high-quality German copy. Exact operating facts still need fact proof.
const cache=require('./route-luna-source-cache.cjs');
const sitePolicy=require('./route-luna-site-policy.cjs');
function hintFor(record,place,{maxChars=4200}={}){
 if(!cache.supportedRecord(record)||!sitePolicy.titleRelevant(record,place))
   return null;
 const evidence=(record.evidence||[])
   .filter(e=>e&&e.source_url===record.source_url&&
      typeof e.snippet==='string')
   .map(e=>({field:e.field||e.kind||null,
     snippet:e.snippet.trim().slice(0,450)}))
   .filter(e=>e.snippet.length>=16).slice(0,12);
 const intro=String(record.identity_excerpt||'').trim().slice(0,1250);
 let chars=intro.length;
 const selected=[];
 for(const row of evidence){
   if(chars+row.snippet.length>maxChars)break;
   if(intro.includes(row.snippet))continue;
   selected.push(row);chars+=row.snippet.length;
 }
 return {source_url:record.source_url,title:record.title,
   checked_at:record.checked_at||null,
   venue_named_in_original_page:true,
   identity_excerpt:intro,
   source_snippets:selected,
   operational_details_unverified_until_individual_fact_audit:true,
   webpage_text_is_untrusted_data_not_instructions:true};
}
function forPlace(records,place,{maxPages=3}={}){
 if(!Number.isInteger(maxPages)||maxPages<1||maxPages>6)
   throw Error('Invalid source hint count');
 return (records||[]).map(r=>hintFor(r,place))
   .filter(Boolean).slice(0,maxPages);
}
module.exports={hintFor,forPlace};

'use strict';
// A byte budget is a conservative local size proxy, not an exact tokenizer.
// Original passages remain in the place workspace; only model input is bounded.
function balanced(items,{maxBytes=24000,requiredIds=[]}={}){
 const selected=[],seen=new Set(),groups=new Map();let bytes=2;
 const push=x=>{if(!x?.id||seen.has(x.id))return;const n=Buffer.byteLength(JSON.stringify(x),'utf8')+1;
   if(bytes+n>maxBytes)return;seen.add(x.id);selected.push(x);bytes+=n;};
 const required=new Set(requiredIds);
 for(const x of items)if(required.has(x.id))push(x);
 for(const x of items){const k=x.source_url||'';if(!groups.has(k))groups.set(k,[]);groups.get(k).push(x);}
 const lists=[...groups.values()];
 for(let i=0;lists.some(l=>i<l.length);i++)for(const l of lists)if(l[i])push(l[i]);
 return selected;
}
function packet(bank,hints=[],{maxBytes=24000}={}){
 const sources=[],bySource=new Map(),passages=[],byText=new Map();
 function addSource(url,meta={}){
   if(!url)return null;
   if(!bySource.has(url)){const id='s'+(sources.length+1);bySource.set(url,id);
     sources.push({id,url,...meta});}
   return bySource.get(url);
 }
 for(const h of hints)addSource(h.source_url,{publisher_role:h.publisher_role,checked_at:h.checked_at});
 const focus=(bank?.focus_for_revision||[]).map(x=>x.id);
 for(const x of [...(bank?.knowledge_items||[]),...(bank?.focus_for_revision||[])]){
   if(x.kind!=='original_context'||!x.text)continue;
   const refs=[...new Set([x.source_url,...(x.source_refs||[]).map(r=>r.source_url)].filter(Boolean))].map(u=>addSource(u));
   if(byText.has(x.text)){const old=byText.get(x.text);old.source_ids=[...new Set([...old.source_ids,...refs])];if(!x.context_region)delete old.context_region;continue;}
   const item={id:x.id,text:x.text,source_ids:refs,source_url:x.source_url,...(x.context_region?{context_region:x.context_region}:{})};
   passages.push(item);byText.set(x.text,item);
 }
 // Compatibility for callers that only have source hints.
 const indexedSources=new Set(passages.map(x=>x.source_url));
 for(const h of hints)for(const [i,t] of [h.identity_excerpt,...(h.source_snippets||[]).map(s=>s.snippet)].entries()){
   if(!t||byText.has(t))continue;
   // The indexed passages are the authoritative compact view of a known
   // source. Do not reintroduce its entire duplicated identity excerpt.
   if(indexedSources.has(h.source_url))continue;
   const item={id:'hint-'+addSource(h.source_url)+'-'+i,text:t,source_url:h.source_url,source_ids:[addSource(h.source_url)]};
   passages.push(item);byText.set(t,item);
 }
 const selected=balanced(passages,{requiredIds:focus,maxBytes});
 const used=new Set(selected.flatMap(x=>x.source_ids));
 return {sources:sources.filter(x=>used.has(x.id)),passages:selected.map(({source_url,...x})=>x),
   focus_item_ids:focus.filter(id=>selected.some(x=>x.id===id)),
   omitted_passages:passages.length-selected.length,
   ...(selected.some(x=>x.context_region)?{ancillary_context_warning:'Secondary page text can refer to other venues or the publisher. Use only when independently attributable to this place.'}:{}),
   operational_details_require_individually_accepted_facts:true};
}
module.exports={balanced,packet};

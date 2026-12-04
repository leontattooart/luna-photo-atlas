'use strict';
// L20.1e: finite, concrete, material-bound paid search angles. A different
// strategy label or a changed page hash alone is NOT new photographic evidence.
// Only the existing paid worker/firewall can authorize actual spending.
const crypto=require('node:crypto'),recovery=require('./route-luna-image-recovery.cjs');
const VERSION='LUNA_IMAGE_SEARCH_STEERING_V1';
const FAMILY=Object.freeze({
 german_venue_and_location:'venue_index',alternate_names_and_wikidata:'venue_index',
 commons_categories_and_landmark:'venue_index',original_photo_description_index:'venue_index',
 grounded_named_scene_and_route:'documented_scene',named_scene_perspectives:'documented_scene',
 operator_media_to_commons:'original_credit',regional_heritage_and_alternate_language:'original_credit'
});
const hash=x=>crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex');
const arr=x=>Array.isArray(x)?x:[];
const norm=x=>String(x||'').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();
const tokens=x=>[...new Set(norm(x).split(' ').filter(Boolean))].sort().join(' ');
function anchor(p,family,strategy,subject,evidence_url=null){
 return {family,strategy_id:strategy,subject,evidence_url,
  semantic_key:hash([VERSION,p.candidate_ref,family,tokens(subject)])};
}
function options(p,records){
 const result=[],seen=new Set();
 const add=x=>{if(!seen.has(x.semantic_key)){seen.add(x.semantic_key);result.push(x);}};
 // The generic venue/index search is a single family, not four retries.
 add(anchor(p,'venue_index','german_venue_and_location',[p.original_name||p.name,p.city].filter(Boolean).join(' ')));
 // Existing original-source worker derives actual named constituents, not
 // invented model subjects. An updated hash or paraphrased query is not new.
 const aliasQueries=new Set(recovery.documentedAliases(p,records).map(a=>tokens([a.alias,p.city].filter(Boolean).join(' '))));
 for(const x of [...recovery.freeQueries(p,records),...recovery.galleryAreas(p,records).areas.map(a=>({query:a.query,source_url:a.source_url}))].filter(x=>!aliasQueries.has(tokens(x.query))).slice(0,10))
  add(anchor(p,'documented_scene','grounded_named_scene_and_route',x.query,x.source_url));
 // Only credit-like text from an actual named original page, not a generic
 // tourism site or an arbitrary model URL. Treat as a lead, not a licence.
 for(const r of recovery.context(p,records)){
  for(const excerpt of r.excerpts){
   const match=excerpt.match(/\b(?:bildnachweis|foto(?:nachweis|graf)?|photo credit|image credit|photographer)\s*(?:[:©]|\bvon\b|\bby\b)\s*([^|;\n.]{4,90})/iu);
   if(match&&norm(match[1]).split(' ').length>=2)add(anchor(p,'original_credit','operator_media_to_commons',match[1].trim().slice(0,90),r.source_url));
  }
 }
 return result;
}
// H1: a new grounded alias is not a relabelled generic query. A productive
// exact angle may branch to a distinct author lead only after one of its
// cited original files has passed independent visual and license evidence.
// One lead per normalized author, not one retry per file or changed hash.
function continuationAngles(p,records,prior,accepted){
 const out=[],seen=new Set();
 const add=x=>{if(!seen.has(x.semantic_key)){seen.add(x.semantic_key);out.push(x);}};
 const known=new Set([p.name,p.original_name,...arr(p.aliases)].map(tokens).filter(Boolean));
 for(const lead of recovery.documentedAliases(p,records)){
   if(known.has(tokens(lead.alias)))continue;
   add(anchor(p,'venue_index','alternate_names_and_wikidata',[lead.alias,p.city].filter(Boolean).join(' '),lead.source_url));
 }
 // Author-specific search is a branch of a productive index/scene search;
 // use the existing credit strategy, not an unrestricted new provider.
 const knownFiles=new Map(arr(accepted).filter(x=>x?.source_url&&x?.image_sha1&&x?.id).map(x=>[x.source_url,x]));
 for(const old of prior){
   const h=old.search_steering;
   if(!h?.semantic_key||!['new_eligible_metadata','original_leads_pending'].includes(h.outcome)||h.continuation_of)continue;
   for(const url of [...arr(old.attempted_file_pages),...arr(old.cited_file_pages)]){
     const x=knownFiles.get(url),author=String(x?.author||'').trim();
     if(!x||!author||author.length>90||/https?:|[<>\[\]{}]|unknown|anonymous|unbekannt|own work|wikimedia|public domain/iu.test(author)||norm(author).length<4)continue;
     const a=anchor(p,'original_credit','operator_media_to_commons',author,x.source_url);
     // A credit already searched from an original page is not new simply
     // because it also occurs on an independently reviewed photograph.
     if(prior.some(y=>y.search_steering?.family==='original_credit'&&tokens(y.search_steering.subject)===tokens(author)))continue;
     add({...a,continuation_of:h.semantic_key,lead_file:x.source_url,lead_author:author});
   }
 }
 return out.slice(0,12);
}
function decide(p,records,row,{material,technical=false,freeWork=[],visualWork=[],accepted=[]}={}){
 const base={policy:VERSION,key:material,authorizes_paid_request:false,publication_allowed:false};
 if(freeWork.length||visualWork.length)return {...base,allowed:false,reason:'pending_free_or_visual_work'};
 if(technical)return {...base,allowed:false,reason:'free_provider_unavailable'};
 const prior=arr(row?.photo_search_history).filter(x=>x.status==='settled');
 const used=new Set(prior.map(x=>x.search_steering?.semantic_key).filter(Boolean));
 // A pre-versioned search cannot safely be replayed as a new semantic angle.
 const oldFamilies=new Set(prior.filter(x=>!x.search_steering?.semantic_key).map(x=>FAMILY[x.strategy_id]).filter(Boolean));
 const all=options(p,records),follow=continuationAngles(p,records,prior,accepted);
 // Prefer an actual productive branch, then unused ordinary/new alias
 // angles. Exact previously settled semantic keys remain closed.
 const next=[...follow.filter(x=>x.continuation_of),...all,...follow.filter(x=>!x.continuation_of)].find(x=>!used.has(x.semantic_key)&&!oldFamilies.has(x.family));
 const attempted=prior.length>0;
 if(!next)return {...base,allowed:false,reason:'no_distinct_grounded_image_strategy',attempted};
 return {...base,allowed:true,reason:next.continuation_of?'productive_grounded_image_continuation':attempted?'distinct_grounded_image_strategy':'first_image_strategy',attempted,angle:next};
}
function historyEntry(angle,{newCandidates=0,newOriginalLeads=0,technical=false,pending=false}={}){
 if(!angle)return {};
 return {search_steering:{policy:VERSION,family:angle.family,semantic_key:angle.semantic_key,subject:angle.subject,evidence_url:angle.evidence_url,
  outcome:newCandidates>0?'new_eligible_metadata':pending?'original_leads_pending':technical?'technical_incomplete':'no_new_usable_evidence',
  new_original_file_leads:newOriginalLeads,...(angle.continuation_of?{continuation_of:angle.continuation_of,lead_file:angle.lead_file,lead_author:angle.lead_author}:{})}};
}
module.exports={VERSION,FAMILY,options,decide,historyEntry};

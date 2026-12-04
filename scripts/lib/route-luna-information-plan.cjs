'use strict';
// Read-only, deterministic editorial information map. Never approves or blocks
// a card; used to avoid repeating one piece of evidence in five text roles.
const sitePolicy=require('./route-luna-site-policy.cjs');
const OPERATIONAL=new Set(['opening_hours','admission_price','access','booking','restrictions','visit_duration','price']);
function repeatedPhotoScenes(photos=[]){
  const normalized=s=>String(s||'').normalize('NFKC').replace(/\s+/gu,' ').trim().toLowerCase();
  const items=photos.map((p,i)=>({id:p.file_title||p.source_url||p.id||String(i),
    scene:normalized(p.scene||p.model_explanation)})).filter(x=>x.scene);
  const pairs=[];
  for(let i=0;i<items.length;i++)for(let j=i+1;j<items.length;j++){
    if(items[i].scene===items[j].scene)
      pairs.push({a:items[i].id,b:items[j].id,shared_content_ratio:1});
  }
  return pairs.slice(0,20);
}
function analyze({place=null,sources=[],photos=[],facts=[]}={}){
  const named=(sources||[]).filter(s=>!place||sitePolicy.titleRelevant(s,place));
  const snippets=named.map((s,i)=>({
    id:'original:'+i+':'+String(s.page_sha256||'').slice(0,12),
    text:[s.identity_excerpt,...(s.evidence||[]).map(e=>e.snippet)].filter(Boolean).join(' ').slice(0,3500),
    source_url:s.source_url||null
  }));
  const pictures=(photos||[]).filter(p=>p?.view||p?.scene||p?.model_explanation)
    .map((p,i)=>({id:'photo:'+(p.file_title||p.source_url||p.id||i),
      detail:String(p.scene||p.model_explanation||p.view||'').slice(0,300)}));
  const operations=(facts||[]).filter(f=>OPERATIONAL.has(f?.kind)&&f?.source_url)
    .map(f=>({id:'fact:'+f.kind+':'+f.source_url,value:f.value}));
  // Candidate context only: the existing editor decides whether the source
  // really supports history, nature or an interesting visitor experience.
  const background=snippets.filter(s=>s.text.trim());
  const distinctive=background;
  const signals={
    summary_de:named.length?[{id:'venue:'+named[0].source_url}]:pictures.slice(0,1),
    highlight_de:pictures.slice(0,2).concat(distinctive.map(s=>({id:s.id}))).slice(0,4),
    background_de:background.map(s=>({id:s.id})).slice(0,3),
    practical_de:operations.slice(0,4),
    tip_de:pictures.slice(1,4).concat(operations.slice(1,3)).slice(0,4)
  };
  const chosen=new Set(),roles={},overlap=[];
  // Operational truth first; reserve separate photographs for highlight and tip.
  for(const role of ['practical_de','background_de','highlight_de','tip_de','summary_de']){
    const options=signals[role],fresh=options.find(s=>!chosen.has(s.id));
    if(fresh)chosen.add(fresh.id);
    roles[role]={available:Boolean(fresh),evidence_id:fresh?.id||null,
      candidate_count:options.length,optional:role==='background_de'};
    if(!fresh&&options.length)overlap.push(role);
  }
  const gaps=Object.entries(roles).filter(([,r])=>!r.available&&!r.optional)
    .map(([role])=>role);
  const repeatedScenes=repeatedPhotoScenes(photos);
  return {schema:1,kind:'non_blocking_information_plan',roles,
    similar_photo_scene_pairs:repeatedScenes,
    independent_photos_may_still_show_redundant_content:true,
    keyword_coverage_does_not_establish_independent_factual_claims:true,
    missing_distinct_roles:gaps,background_optional:true,
    competing_evidence_roles:overlap,
    distinct_source_pages:named.length,distinct_photo_views:pictures.length,
    accepted_operational_facts:operations.length,
    no_claim_or_audit_is_approved_by_this_plan:true,
    can_proceed_without_plan_approval:true};
}
function shouldSeekAnotherOriginal(probes=[]){
  const named=probes.filter(p=>p?.readable&&p?.identity_match&&p?.original_source_record);
  if(named.length!==1)return false;
  // Optional bounded same-site follow-up only when there is an actual link
  // and limited original text; no guessed topical coverage or extra paid call.
  const record=named[0].original_source_record;
  const chars=String(record.identity_excerpt||'').length+
    (record.evidence||[]).reduce((sum,e)=>sum+String(e.snippet||'').length,0);
  return Array.isArray(named[0].same_site_links)&&named[0].same_site_links.length>0&&chars<600;
}
module.exports={analyze,shouldSeekAnotherOriginal,repeatedPhotoScenes};

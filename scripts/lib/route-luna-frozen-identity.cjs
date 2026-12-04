'use strict';
// The first paid Bodensee run wrote only its original five historical
// candidates into this campaign identity. The failed second run subsequently
// appended seven discovery-only leads to the DE history. A frozen, costed
// package must remain resumable WITHOUT a second discovery charge, but
// must never accept a changed region/plan/inventory or other campaign's
// newer venues as a substitute for its locked identities.
function fail(reason){return {compatible:false,reason};}
function verify(priorSignature,currentSignature,{seed=null,checkpoint=null}={}){
  if(typeof priorSignature!=='string'||typeof currentSignature!=='string')
    return fail('invalid_campaign_signature');
  if(priorSignature===currentSignature)
    return {compatible:true,status:'identical_campaign_identity',
      additional_historical_leads:0};
  if(!seed?.fixed_five_deep_research||seed.goal!==5||
     !Array.isArray(seed.candidates)||seed.candidates.length<1||seed.candidates.length>5||
     (seed.independent_place_budget!==true&&seed.candidates.length!==5)||
     !Array.isArray(checkpoint?.found))
    return fail('frozen_five_and_real_discovery_checkpoint_required');
  let before,now;
  try{before=JSON.parse(priorSignature);now=JSON.parse(currentSignature);}
  catch{return fail('unreadable_campaign_identity');}
  if(before.fixedFive!==true||now.fixedFive!==true||
     !before.area||!now.area||
     before.area.area_id!==seed.area_id||
     before.area.country_code!==seed.country_code||
     JSON.stringify(before.area)!==JSON.stringify(now.area)||
     JSON.stringify(before.plan)!==JSON.stringify(now.plan)||
     JSON.stringify(before.inventory)!==JSON.stringify(now.inventory))
    return fail('country_area_plan_or_inventory_changed');
  const oldHistory=before.history,newHistory=now.history;
  if(oldHistory?.schema!==1||newHistory?.schema!==1||
     oldHistory.country_code!==seed.country_code||
     newHistory.country_code!==seed.country_code||
     !Array.isArray(oldHistory.history)||!Array.isArray(newHistory.history))
    return fail('history_schema_or_country_changed');
  const oldRefs=new Map(oldHistory.history.map(x=>[x.candidate_ref,x]));
  const incoming=new Map(newHistory.history.map(x=>[x.candidate_ref,x]));
  const found=new Map(checkpoint.found.map(x=>[x.candidate_ref,x]));
  const selected=new Set(seed.candidates.map(x=>x.candidate_ref));
  if(oldRefs.size!==oldHistory.history.length||
     incoming.size!==newHistory.history.length||
     found.size!==checkpoint.found.length||
     selected.size!==seed.candidates.length||
     seed.candidates.some(x=>!found.has(x.candidate_ref)||
       found.get(x.candidate_ref)?.name!==x.name||
       found.get(x.candidate_ref)?.source_url!==x.source_url))
    return fail('frozen_or_historical_candidate_identity_conflict');
  for(const [ref,old] of oldRefs){
    const updated=incoming.get(ref);
    if(!updated||JSON.stringify(old)!==JSON.stringify(updated))
      return fail('previous_historical_entry_changed');
  }
  const additions=[];
  for(const [ref,entry] of incoming){
    if(oldRefs.has(ref))continue;
    const discovered=found.get(ref);
    if(!discovered||
       entry.prior_campaign!==seed.area_id||
       entry.name!==discovered.name||
       entry.source_url!==discovered.source_url||
       entry.reuse_rule!=='exclude_until_human_review')
      return fail('unexpected_new_history_entry_or_campaign');
    additions.push(ref);
  }
  if(!additions.length)return fail('non_append_only_history_mutation');
  return {compatible:true,status:'same_frozen_campaign_history_safely_appended',
    additional_historical_leads:additions.length,
    frozen_selected_refs:seed.candidates.map(x=>x.candidate_ref),
    costed_original_discovery_checkpoint_reused:true,
    new_candidate_discovery_authorized:false,
    no_history_change_waiver_for_unrelated_campaigns:true};
}
module.exports={verify};

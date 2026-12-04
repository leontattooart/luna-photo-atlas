'use strict';
// Prefer finishing an evidence-rich card over beginning another paid venue.
// A heuristic, not a promise. Product gates remain strict and budget global.
const STAGES=['source_strategies_exhausted','image_strategies_exhausted',
  'budget_unavailable','completion_error_recoverable','needs_original_visit_facts',
  'needs_verified_gallery'];
function rescueScore(row,proof){
  if(!row||!proof||proof.automatic_card_ready||row.status==='ready_for_import')
    return -1;
  const p=proof.pictures||{},f=proof.visitor_information||{};
  const n=Math.min(3,Number(p.visually_plausible_with_license_record||0));
  const v=Math.min(2,Number(f.current_authoritative_fact_count||0));
  const hero=Boolean(p.cover_photo);
  // Priority is based on actual checked evidence, not raw search results.
  const points=n*17+v*19+(hero?9:0)+
    (proof.german_copy_complete?11:0)+
    (Number(f.original_pages_fetched||0)>0?7:0);
  const gapImages=Math.max(0,3-n),gapFacts=Math.max(0,2-v);
  if(n<2||v<1||!hero)return -1;
  // Reward very small remaining gaps, not merely the most original hints.
  return points-10*(gapImages+gapFacts);
}
function promisingIncomplete(rows,proofs,{skip=new Set(),minimumScore=65}={}){
  return rows.map((row,i)=>({i,row,proof:proofs[i],score:rescueScore(row,proofs[i])}))
    .filter(x=>x.score>=minimumScore&&!skip.has(x.i))
    .sort((a,b)=>b.score-a.score||a.i-b.i);
}
function maxRescueUsd(remainingUsd){
  // Per-rescue allowance, NOT a total cap. The global 50-cent ledger and
  // full request reservations still decide if a request is allowed.
  return Math.max(0,Math.min(Number(remainingUsd)||0,0.026));
}
module.exports={rescueScore,promisingIncomplete,maxRescueUsd,STAGES};

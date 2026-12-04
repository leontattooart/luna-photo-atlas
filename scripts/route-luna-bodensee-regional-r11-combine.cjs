'use strict';
// Round 11/12 combine (FREE, read-only): one round result over the two parallel
// fixed-five packages. Checks that no place was researched or exported by
// both packages, that each package kept its own partition and EUR 1 cap, and
// reports the new card fields (L22/L23) across all exported cards.
const fs=require('node:fs'),path=require('node:path');
const r=require('./lib/route-luna-bodensee-regional.cjs'),{read,atomic}=require('./route-area-review.cjs');
const opt=(f,d=null)=>fs.existsSync(f)?read(f):d;
function load(partition,root){
 const pool=opt(path.join(root,'luna-ai-candidate-pool.json')),found=opt(path.join(root,'luna-ai-discovery-checkpoint.json'),{found:[]}).found||[];
 const result=opt(path.join(root,'luna-regional-run-result.json')),cards=opt(path.join(root,'route-ready-cards.json'),{cards:[]}).cards||[];
 const area=opt(root+'-inputs/area.json');
 return {partition,root,area,pool,found,result,cards,selected:pool?.candidates||[]};
}
function fieldCoverage(cards){
 const n=f=>cards.filter(f).length;
 return {cards:cards.length,card_content_rules:n(c=>c.card_content_rules==='LUNA_CARD_CONTENT_RULES_V1'),
  official_website:n(c=>c.links?.official_website),duration:n(c=>c.visit?.duration_estimate?.label_de),
  duration_from_source:n(c=>c.visit?.duration_estimate?.basis==='source'),cost_level:n(c=>c.visit?.cost_level),
  prices:n(c=>c.content?.prices_de),best_time:n(c=>c.content?.best_time_de),opening_hours:n(c=>c.visit?.opening_hours?.value),
  visitor_tip:n(c=>String(c.content?.visitor_tip||'').trim())};
}
function combine(westRoot,eastRoot,{round=11}={}){
 const packs=[load('west',westRoot),load('east',eastRoot)],problems=[];
 for(const p of packs){
  if(!p.result)problems.push(p.partition+': package result missing');
  if(p.area&&p.area.partition!==p.partition)problems.push(p.partition+': wrong package area');
  for(const c of p.found)if(r.partitionOf(c)!==p.partition)problems.push(p.partition+': discovered place outside own partition: '+c.name);
  for(const n of p.result?.foreign_partition_places||[])problems.push(p.partition+': selected place outside own partition: '+n);
  if((p.result?.held_eur||0)>1+1e-9)problems.push(p.partition+': EUR 1 package cap exceeded');
 }
 const [w,e]=packs,duplicates=[];
 for(const a of w.found)for(const b of e.found)if(r.duplicate(a,[b]))duplicates.push({west:a.name,east:b.name});
 const refs=new Set(w.cards.map(c=>c.place_ref));for(const c of e.cards)if(refs.has(c.place_ref))duplicates.push({card:c.title});
 if(duplicates.length)problems.push('cross-package duplicates: '+duplicates.length);
 const premium=packs.reduce((n,p)=>n+(p.result?.confirmed_current_premium||0),0);
 const held=Number(packs.reduce((n,p)=>n+(p.result?.held_eur||0),0).toFixed(6));
 return {schema:1,round,mode:'TWO_PARALLEL_FIXED_FIVE_PACKAGES',requested:10,confirmed_current_premium:premium,held_eur:held,round_cap_eur:2,
  packages:packs.map(p=>({partition:p.partition,area_id:p.area?.area_id||null,discovered:p.found.length,selected:p.selected.map(x=>x.name),
   confirmed_current_premium:p.result?.confirmed_current_premium??null,held_eur:p.result?.held_eur??null,stop_reason:p.result?.stop_reason||null,
   elapsed_seconds:p.result?.time?.elapsed_seconds??null})),
  cross_package_duplicates:duplicates,card_fields:fieldCoverage([...w.cards,...e.cards]),problems,ok:problems.length===0,publication_allowed:false};
}
module.exports={combine,fieldCoverage,load};
if(require.main===module){
 // Optional 4th argument: round number (default 11; the R12 workflow passes 12).
 const [west,east,out,round]=process.argv.slice(2);
 const x=combine(west,east,{round:round?Number(round):11});if(out)atomic(out,x);console.log(JSON.stringify(x,null,2));
 if(!x.ok)process.exitCode=1;
}

#!/usr/bin/env node
'use strict';
// L32: one fixed-five package of an automatic country campaign. Started as a
// child process by route-luna-campaign-run (one process per package, so every
// package carries its own ledger holder in its immutable manifest).
//
//   node scripts/route-luna-campaign-package.cjs <campaign.json> <window-id> <new-workdir>
//
// The campaign file is the user's one approval (country, target, budget,
// windows). Every marker of the shared factory plus L31 (photo atlas) and L32
// (shared ledger) is asserted before any paid call. Writes
// luna-campaign-package-summary.json for the orchestrator.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {atomic,read}=require('./route-area-review.cjs');
const budget=require('./lib/route-luna-budget-policy.cjs'),mode=require('./lib/route-luna-coordinator-mode.cjs');
const SUMMARY='luna-campaign-package-summary.json',AUTH_ENV='ROUTE_LUNA_CAMPAIGN_AUTHORIZATION';
const ID=/^[a-z0-9][a-z0-9._-]{0,60}$/u;
function checkBox(b){return Array.isArray(b)&&b.length===4&&b.every(Number.isFinite)&&b[0]<b[2]&&b[1]<b[3]&&b[0]>=-90&&b[2]<=90&&b[1]>=-180&&b[3]<=180;}
// The user's approval file. Validated in full by every package and the orchestrator.
function checkCampaign(c){
 const bad=m=>{throw Error('Invalid campaign file: '+m);};
 if(c?.schema!==1)bad('schema');
 if(!mode.LEDGER_ID.test(String(c.campaign_id||'')))bad('campaign_id');
 if(!/^[A-Z0-9_]{8,80}$/u.test(String(c.authorization||'')))bad('authorization');
 if(!/^[A-Z]{2}$/u.test(String(c.country_code||'')))bad('country_code');
 if(!(Number.isInteger(c.target)&&c.target>=1&&c.target<=1000))bad('target');
 if(!(Number.isFinite(c.budget_eur)&&c.budget_eur>=1&&c.budget_eur<=5000))bad('budget_eur');
 if(c.package_cap_eur!==1)bad('package_cap_eur must be 1 (fixed-five)');
 for(const k of ['plan','inventory','history'])if(typeof c.inputs?.[k]!=='string')bad('inputs.'+k);
 // Atlas as release asset '<release tag>/<file>.json' (downloaded by the workflow).
 if(!/^[a-z0-9._-]{3,80}\/[A-Za-z0-9._-]{3,120}\.json$/u.test(String(c.atlas||'')))bad('atlas');
 if(!Array.isArray(c.windows)||!c.windows.length||c.windows.length>400)bad('windows');
 const ids=new Set();
 for(const w of c.windows){
  if(!ID.test(String(w?.id||''))||ids.has(w.id))bad('window id '+w?.id);ids.add(w.id);
  if(!w.region||!w.city||!Array.isArray(w.boxes)||!w.boxes.length||w.boxes.length>8||!w.boxes.every(checkBox))bad('window '+w.id);
 }
 if(c.publication_allowed!==false)bad('publication_allowed must be false');
 return c;
}
// Neighbouring windows become foreign package boxes: a place in the margin
// between two windows belongs to the nearer one, never to both.
function neighbourBoxes(campaign,window,{margin=0.05,max=12}={}){
 const near=(a,b)=>a[0]-margin<=b[2]&&b[0]-margin<=a[2]&&a[1]-margin<=b[3]&&b[1]-margin<=a[3];
 return campaign.windows.filter(w=>w.id!==window.id).flatMap(w=>w.boxes).filter(b=>window.boxes.some(a=>near(a,b))).slice(0,max).map(b=>[...b]);
}
function area(campaign,window){
 return {schema:1,area_id:(campaign.campaign_id+'-'+window.id).slice(0,120),country_code:campaign.country_code,country_name:campaign.country_name||campaign.country_code,
  region:window.region,city:window.city,notes:'Automatic country campaign '+campaign.campaign_id+', window '+window.id+'; new places only.',
  boxes:window.boxes.map(b=>[...b]),expansion_boxes:[],subareas:(window.subareas||[]).map(s=>({...s})),
  partition:window.id,package_subareas:(window.subareas||[]).map(s=>s.key).filter(Boolean),
  foreign_package_boxes:neighbourBoxes(campaign,window),publication_allowed:false};
}
function authorize(campaign,root,env=process.env){
 if(env[AUTH_ENV]!==campaign.authorization)throw Error('Campaign package needs the campaign authorization');
 if(!root||fs.existsSync(root))throw Error('Campaign package requires a new empty workdir');
 if(!env.OPENAI_API_KEY||env.ROUTE_LUNA_DRAFT_STAGING_URL)throw Error('Campaign package: model key required, no staging writes');
 if(env[mode.ENV]!=='true'||!mode.liveAdaptive(env))throw Error('Campaign package requires the L20.3 adaptive live authorization');
 if(env[mode.PHOTO_ATLAS_ENV]!==mode.PHOTO_ATLAS_POLICY||env[mode.SHARED_LEDGER_ENV]!==mode.SHARED_LEDGER_POLICY)throw Error('Campaign package requires the L31 photo atlas and L32 shared ledger markers');
 if(env[mode.LEDGER_CAMPAIGN_ENV]!==campaign.campaign_id||Number(env[mode.LEDGER_BUDGET_ENV])!==campaign.budget_eur)throw Error('Ledger campaign / budget differ from the approved campaign');
 if(!env.ROUTE_LUNA_PHOTO_ATLAS_FILE)throw Error('Campaign package requires ROUTE_LUNA_PHOTO_ATLAS_FILE');
}
// Pure preparation: inputs and the immutable manifest. No provider call.
function prepare(campaign,windowId,root,env=process.env,{repo='.'}={}){
 checkCampaign(campaign);
 const window=campaign.windows.find(w=>w.id===windowId);if(!window)throw Error('Unknown window '+windowId);
 authorize(campaign,root,env);
 const config=root+'-inputs';
 const x={area:area(campaign,window),plan:read(path.resolve(repo,campaign.inputs.plan)),inventory:read(path.resolve(repo,campaign.inputs.inventory)),history:read(path.resolve(repo,campaign.inputs.history))};
 assert.equal(x.plan.country_code,campaign.country_code);assert.equal(x.plan.campaign?.target_unique,5,'fixed-five plan');
 const curator=require('./lib/route-luna-curation-plan.cjs');curator.verifyPlan(x.plan);curator.verifyInventory(x.inventory,x.plan);
 fs.mkdirSync(config,{recursive:true});
 for(const [name,value] of Object.entries(x))atomic(path.join(config,name+'.json'),value);
 fs.mkdirSync(root,{recursive:true});
 const manifest=budget.packageManifest(5,{fixed_five_eur100:true,country_code:campaign.country_code,resource_policy:budget.RESOURCE_POLICY,...mode.newCampaignFields({env})});
 assert.equal(manifest.research_budget_cap_cents,100);
 assert.equal(manifest.photo_atlas_policy,mode.PHOTO_ATLAS_POLICY,'L31 active');
 assert.equal(manifest.shared_ledger_policy,mode.SHARED_LEDGER_POLICY,'L32 active');
 assert.equal(manifest.ledger_holder,env[mode.LEDGER_HOLDER_ENV]);
 for(const [k,v] of [['source_authority_policy',mode.SOURCE_AUTHORITY_POLICY],['resilience_policy',mode.RESILIENCE_POLICY],['image_policy',mode.IMAGE_POLICY],
  ['open_policy',mode.OPEN_POLICY],['publication_policy',mode.PUBLICATION_POLICY],['openverse_policy',mode.OPENVERSE_POLICY],['photo_mirror_policy',mode.PHOTO_MIRROR_POLICY]])
  assert.equal(manifest[k],v,k+' active');
 atomic(path.join(root,budget.MANIFEST),manifest);
 mode.assertMode(budget.readCampaignBudget(root),null,{env,execution:true});
 return {areaFile:path.join(config,'area.json'),planFile:path.join(config,'plan.json'),inventoryFile:path.join(config,'inventory.json'),historyFile:path.join(config,'history.json'),workdir:root,fixedFive:true,paid:true};
}
// What the orchestrator's guard needs, from the package's own files.
function summarize(root){
 const f=path.join(root,'luna-ai-campaign-result.json');
 if(!fs.existsSync(f))throw Error('Package result missing');
 const r=read(f),led=r.shared_ledger||{reported:0,pending:0,heartbeat_failures:0};
 const rep=path.join(root,'luna-ledger-report.json'),rows=fs.existsSync(rep)?read(rep).reported:[];
 const premium=rows.filter(x=>x.premium).length;
 return {schema:1,area_id:r.area_id,places_done:led.reported+led.pending,premium,
  confirmed_current_premium:r.adaptive_current_premium_count??null,cost_eur:Number(r.reserved_or_estimated_eur)||0,
  // Provider health: ledger writes that failed (kept pending) and lost heartbeats.
  source_calls:Math.max(1,led.reported+led.pending)+led.heartbeat_failures,source_errors:led.pending+led.heartbeat_failures,
  outcome:r.stop_reason||null,publication_allowed:false};
}
async function main(campaignFile,windowId,root,{run=require('./route-luna-five-ai-led.cjs').run,env=process.env}={}){
 const campaign=checkCampaign(read(campaignFile));
 const opts=prepare(campaign,windowId,root,env);
 await run(opts);
 require('./lib/route-luna-safe-continuation.cjs').ensureFinanciallySettled(root);
 const held=require('./route-luna-five-sequential.cjs').heldUsd(root);assert(held<=.833333+1e-9,'EUR 1 package cap exceeded');
 const s=summarize(root);atomic(path.join(root,SUMMARY),s);console.log(JSON.stringify(s));
 return s;
}
module.exports={SUMMARY,AUTH_ENV,checkCampaign,neighbourBoxes,area,authorize,prepare,summarize,main};
if(require.main===module){const [c,w,r]=process.argv.slice(2);main(c,w,r).catch(e=>{console.error(e.stack||e);process.exitCode=1;});}

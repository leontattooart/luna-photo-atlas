'use strict';
const fs=require('node:fs'),path=require('node:path');
const {read}=require('../route-area-review.cjs');
const budget=require('./route-luna-budget-policy.cjs'),mode=require('./route-luna-coordinator-mode.cjs'),clock=require('./route-luna-time-budget.cjs');
const envelope=require('./route-luna-replacement-envelope.cjs'),registry=require('./route-luna-admitted-candidates.cjs'),reserve=require('./route-luna-lazy-reserve.cjs');
const finance=require('./route-luna-coordinator-finance.cjs'),revalidation=require('./route-luna-replacement-revalidation.cjs'),recommend=require('./route-luna-replacement-recommendation.cjs');
const VERSION='LUNA_L24_CANDIDATE_REFILL_V1',FILE='luna-ai-discovery-refill-checkpoint.json',MAX_ATTEMPTS=3;
const isRefillKind=kind=>/^luna_refill_discovery_[1-9]\d*$/u.test(kind||'');
const kindFor=round=>'luna_refill_discovery_'+round;
const fail=message=>{throw Error('FINANCIAL_STATE_UNSAFE: candidate refill '+message);};

function progress(root){
 const file=path.join(root,FILE);
 if(!fs.existsSync(file))return null;
 const p=read(file);
 if(p?.schema!==1||p.policy!==VERSION||p.publication_allowed!==false||!Array.isArray(p.found)||
   p.found.length>10||!Array.isArray(p.attempts)||p.attempts.length>MAX_ATTEMPTS||!Array.isArray(p.errors)||
   !p.attempts.every(a=>a.refill_policy===VERSION)||!Object.hasOwn(p,'pending'))fail('invalid discovery checkpoint');
 return p;
}

function nextSubarea(area,memory,attempts){
 const discovery=require('./route-luna-led-discovery.cjs');
 const subareas=[];
 for(let rotation=1;rotation<=area.boxes.length+(area.expansion_boxes||[]).length;rotation++){
  const subarea=discovery.subareaFor(area,rotation);
  if(subareas.some(x=>x.subarea.key===subarea.key))break;
  subareas.push({subarea,rotation,retry:false});
 }
 const last=attempts.at(-1);
 if(last?.output_truncated&&last.subarea_retry!==true){
  const same=subareas.find(x=>x.subarea.key===last.subarea_key);
  if(same)return {...same,retry:true};
 }
 const prospects=subareas.flatMap(entry=>{
  const prior=memory.prior_rounds.filter(r=>r.subarea===entry.subarea.key);
  const wins=prior.reduce((sum,r)=>sum+r.new_places,0);
  const depleted=attempts.some(a=>a.subarea_key===entry.subarea.key&&!a.new_cited_places);
  return depleted||prior.length&&wins===0?[]:[{...entry,yield:wins/Math.max(1,prior.length)}];
 });
 return prospects.sort((a,b)=>b.yield-a.yield||a.rotation-b.rotation)[0]||null;
}

function assess(root,{view=registry.load(root),goal=revalidation.goalState(root,view),inventory=reserve.load(root)}={}){
 const manifest=budget.readCampaignBudget(root);
 const blocked=reason=>({fits:false,reason});
 if(!mode.scaleResilience(manifest))return blocked('historical_cohort');
 if(!goal.known||goal.count>=view.original_goal||!view.remaining_admissions)return blocked('admission_not_available');
 const vacancy=view.current.length<view.original_goal;
 if(reserve.selectLead(inventory))return blocked('usable_reserve_available');
 let outgoing=null;
 if(!vacancy){
  outgoing=view.current.find(e=>recommend.freshFromCampaign(root,e.candidate,e.index-1,{goal:view.original_goal,premiumCount:goal.count})?.decision==='consider_reserve_candidate');
  if(!outgoing)return blocked('no_exhausted_current_candidate');
 }
 const resources=envelope.projection(root,{expectedHead:view.head_sha256});
 const estimate=productionEstimate(resources.cards,{imageIdentity:mode.imageIdentity(manifest)});
 if(!estimate)return blocked('no_settled_premium_production_sample');
 const {production_usd,measured,basis}=estimate;
 const holds=envelope.activeHolds(root,view,resources,{previous_index:outgoing?.index,premium_count:goal.count});
 // Reuse the complete new-card horizon from the exchange envelope: seven
 // calibrated worker stages and its local preflight/work margin.
 const production_ms=envelope.NEW_CARD_WINDOW_MS;
 const time=production_ms+envelope.PROVIDER_WINDOW_MS;
 const fit=envelope.fit({...resources,cards:holds,newCard:{known:true,required_usd:production_usd,required_ms:time}});
 if(!fit.fits)return fit;
 return {...fit,policy:VERSION,production_usd,production_ms,production_sample_indices:measured.map(c=>c.index),
  production_basis:basis,vacancy,discovery_available_usd:Number((resources.remaining_usd-fit.required_total_usd).toFixed(6))};
}

// L24.5: the highest settled production of a premium card in THIS package.
// L25.5 (new campaigns only): a package without any premium card yet is
// exactly the one that most needs a refill. It reserves a conservative
// fallback instead: at least 0.10 USD (R11: premium places 0.0095-0.046 USD,
// most expensive place overall 0.081 USD) or the most expensive settled
// place of this package, whichever is higher.
const FALLBACK_PRODUCTION_USD=0.10;
function productionEstimate(cards,{imageIdentity=false}={}){
 const measured=cards.filter(c=>c.certificate?.reason==='premium_complete'&&c.held_usd>0);
 if(measured.length)return {production_usd:Math.max(...measured.map(c=>c.held_usd)),measured,basis:'settled_premium_production'};
 if(!imageIdentity)return null;
 const spent=cards.map(c=>Number(c.held_usd)).filter(Number.isFinite);
 return {production_usd:Number(Math.max(FALLBACK_PRODUCTION_USD,...spent).toFixed(6)),measured:[],basis:'l25_conservative_fallback_without_premium_sample'};
}
function checkCharge(root,kind,call){
 finance.owner(root);
 const state=progress(root),pending=state?.pending;
 if(!pending||state.attempts.length>=MAX_ATTEMPTS||kind!==kindFor(pending.round)||pending.call?.request_sha256!==call.request_sha256||
    finance.hash(pending.call)!==finance.hash(call)||call.payload?.max_tool_calls!==1)
  return {fits:false,reason:'refill_request_not_bound_to_discovery_intent'};
 const initial=read(path.join(root,'luna-ai-discovery-checkpoint.json'));
 if(pending.round!==initial.attempts.length+state.attempts.length+1||state.signature!==initial.signature)
  return {fits:false,reason:'refill_request_outside_original_discovery_sequence'};
 const assessment=assess(root);
 if(!assessment.fits)return assessment;
 return envelope.exactReservation(call)<=assessment.discovery_available_usd+1e-9?assessment:
  {fits:false,reason:'refill_search_would_consume_protected_production_budget'};
}

async function run(root,{assessment,discoveryFn=require('./route-luna-led-discovery.cjs').run}={}){
 const {area,plan,inventory,history}=JSON.parse(read(path.join(root,'luna-ai-campaign-identity.json')).signature);
 return discoveryFn({root,area,plan,inventory,history,fixedFive:true,continuationV2:true,imageResearchV2:true,refill:assessment});
}

module.exports={FALLBACK_PRODUCTION_USD,productionEstimate,VERSION,FILE,MAX_ATTEMPTS,isRefillKind,kindFor,progress,nextSubarea,assess,checkCharge,run};

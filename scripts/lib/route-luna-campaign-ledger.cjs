'use strict';
// Shared campaign ledger ("gemeinsames Notizbuch", method B; user decision
// 2026-12-03, docs/ROUTE_LUNA_PARALLEL_CAMPAIGN_TASK.md).
//
// Every package of a parallel campaign, on its own runner, uses this ledger:
//  - reserve(place): atomic; exactly one package gets a place. A reservation
//    is a lease: it expires when its holder stops sending heartbeats (crashed
//    runner), so the place becomes free again.
//  - reject(place, reason) / accept(place): hard facts, visible to all
//    packages immediately; a rejected or accepted place is never reserved again.
//  - spend: the campaign-wide budget. A reservation is refused once the
//    committed spend plus the open reservations' estimates would exceed it.
//  - snapshot(): what a package reads before every research step, also
//    stored in its immutable archive (traceability).
// Patterns ("3 of 4 unnamed beaches failed on the cover") are derived only
// from several equal hard facts, never from a single failure.
//
// The STORE is pluggable: memoryStore() for free simulations, a Supabase
// table store for real campaigns (supabaseStore; table approved by the user
// on 2026-12-03). If the store cannot be reached, the call throws: a package must
// never research a place without a confirmed reservation.
const LEASE_MS=20*60000,PATTERN_MIN=3;
const STATUS=Object.freeze({RESERVED:'reserved',ACCEPTED:'accepted',REJECTED:'rejected'});
function placeKey(place){
 if(typeof place?.atlas_place_id==='string'&&place.atlas_place_id)return place.atlas_place_id;
 const name=String(place?.name||'').normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();
 if(name.length<3)throw Error('Ledger place needs an atlas_place_id or a name');
 const at=Number.isFinite(place?.latitude)&&Number.isFinite(place?.longitude)?'@'+place.latitude.toFixed(2)+','+place.longitude.toFixed(2):'';
 return 'name:'+name+at;
}
// Reference store. Every method is atomic for one key (the Supabase store
// implements the same contract with conditional updates).
function memoryStore({failWhen=()=>false}={}){
 const rows=new Map(),spend=new Map();
 const check=op=>{if(failWhen(op))throw Object.assign(Error('ledger store unreachable'),{code:'LEDGER_UNAVAILABLE'});};
 const k=(c,key)=>c+'\u0000'+key;
 return {
  async claim(campaign,key,row,now){
   check('claim');
   const old=rows.get(k(campaign,key));
   if(old&&(old.status!==STATUS.RESERVED||old.lease_until>now))return false;
   rows.set(k(campaign,key),{...row,key,status:STATUS.RESERVED,attempt:(old?.attempt||0)+1});return true;
  },
  async update(campaign,key,holder,fields){
   check('update');
   const old=rows.get(k(campaign,key));
   if(!old||old.status!==STATUS.RESERVED||old.holder!==holder)return false;
   rows.set(k(campaign,key),{...old,...fields});return true;
  },
  async list(campaign){check('list');return [...rows.entries()].filter(([x])=>x.startsWith(campaign+'\u0000')).map(([,v])=>({...v}));},
  async addSpend(campaign,eur){check('spend');const v=+((spend.get(campaign)||0)+eur).toFixed(6);spend.set(campaign,v);return v;},
  async getSpend(campaign){check('spend');return spend.get(campaign)||0;}
 };
}
// L32 Supabase store (ROUTE Luna project, table route_luna_campaign_ledger,
// editorial/LUNA_CAMPAIGN_LEDGER_SCHEMA.sql). Atomicity lives in the database
// functions; leases use the database clock. Only the fixed project host, only
// the service-role key from the environment (never logged or archived).
const LEDGER_URL='https://fmrjnmzkizpqyxjyhemr.supabase.co';
function supabaseStore({base=process.env.ROUTE_LUNA_LEDGER_URL||LEDGER_URL,key=process.env.ROUTE_EDITORIAL_SERVICE_ROLE_KEY,
 fetchImpl=(...a)=>fetch(...a),sleep=ms=>new Promise(r=>setTimeout(r,ms)),attempts=4}={}){
 base=String(base||'').replace(/\/+$/u,'');
 if(base!==LEDGER_URL)throw Error('Ledger store only on the ROUTE Luna project');
 if(typeof key!=='string'||key.length<20)throw Object.assign(Error('Ledger store needs ROUTE_EDITORIAL_SERVICE_ROLE_KEY'),{code:'LEDGER_UNAVAILABLE'});
 async function call(pathPart,{method='GET',body}={}){
  let last;
  for(let i=0;i<attempts;i++){
   try{
    const r=await fetchImpl(base+'/rest/v1/'+pathPart,{method,headers:{apikey:key,Authorization:'Bearer '+key,'Content-Type':'application/json',Accept:'application/json'},
     ...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(15000)});
    if(r.status>=500||r.status===429){last=Error('ledger HTTP '+r.status);await sleep(1000*2**i);continue;}
    const text=await r.text();
    if(!r.ok)throw Object.assign(Error('ledger HTTP '+r.status+': '+text.slice(0,160)),{code:'LEDGER_REJECTED'});
    return text?JSON.parse(text):null;
   }catch(e){if(e.code==='LEDGER_REJECTED')throw e;last=e;await sleep(1000*2**i);}
  }
  throw Object.assign(Error('ledger store unreachable: '+String(last?.message||last).slice(0,120)),{code:'LEDGER_UNAVAILABLE'});
 }
 const ms=x=>x?Date.parse(x):null;
 return {
  async claim(campaign,key_,row){
   return (await call('rpc/route_luna_ledger_claim',{method:'POST',body:{p_campaign:campaign,p_key:key_,p_holder:row.holder,p_name:row.name,
    p_category:row.category,p_estimate:row.estimate_eur,p_lease_seconds:Math.round(row.lease_seconds)}}))===true;
  },
  async update(campaign,key_,holder,fields){
   return (await call('rpc/route_luna_ledger_update',{method:'POST',body:{p_campaign:campaign,p_key:key_,p_holder:holder,
    p_status:fields.status||STATUS.RESERVED,p_reason:fields.reason||null,p_cost:fields.cost_eur??null,p_lease_seconds:Math.round(fields.lease_seconds||LEASE_MS/1000)}}))===true;
  },
  async list(campaign){
   const rows=[];
   for(let offset=0;;offset+=1000){
    const page=await call('route_luna_campaign_ledger?select=*&campaign_id=eq.'+encodeURIComponent(campaign)+'&order=place_key&limit=1000&offset='+offset);
    rows.push(...(page||[]));if(!page||page.length<1000)break;
   }
   return rows.map(r=>({key:r.place_key,status:r.status,holder:r.holder,name:r.name,category:r.category,reason:r.reason,
    estimate_eur:Number(r.estimate_eur)||0,cost_eur:r.cost_eur===null?null:Number(r.cost_eur),attempt:r.attempt,
    reserved_at:ms(r.reserved_at),lease_until:ms(r.lease_until),finished_at:ms(r.finished_at)}));
  },
  async addSpend(campaign,eur){return Number(await call('rpc/route_luna_ledger_add_spend',{method:'POST',body:{p_campaign:campaign,p_eur:eur}}));},
  async getSpend(campaign){const r=await call('route_luna_campaign_spend?select=spent_eur&campaign_id=eq.'+encodeURIComponent(campaign));return r?.[0]?Number(r[0].spent_eur):0;}
 };
}
function patternsOf(rows){
 const done=rows.filter(r=>r.status===STATUS.REJECTED||r.status===STATUS.ACCEPTED);
 const groups=new Map();
 for(const r of done){const g=(r.category||'unknown')+'|'+(r.status===STATUS.REJECTED?r.reason:'accepted');groups.set(g,(groups.get(g)||[]).concat(r));}
 const out=[];
 for(const [g,list] of groups){
  const [category,reason]=g.split('|');
  if(reason==='accepted'||list.length<PATTERN_MIN)continue;
  const sameCategory=done.filter(r=>(r.category||'unknown')===category).length;
  out.push({category,reason,rejected:list.length,of:sameCategory,share:+(list.length/sameCategory).toFixed(2)});
 }
 return out.sort((a,b)=>b.rejected-a.rejected);
}
function createLedger(store,{campaignId,budgetEur,leaseMs=LEASE_MS,now=()=>Date.now()}={}){
 if(typeof campaignId!=='string'||!/^[a-z0-9][a-z0-9._-]{2,120}$/u.test(campaignId))throw Error('Ledger needs a lowercase campaign id');
 if(!(Number.isFinite(budgetEur)&&budgetEur>0))throw Error('Ledger needs a campaign budget in EUR');
 async function openEstimates(){
  const t=now();
  return (await store.list(campaignId)).filter(r=>r.status===STATUS.RESERVED&&r.lease_until>t).reduce((s,r)=>s+(r.estimate_eur||0),0);
 }
 return {
  campaignId,budgetEur,
  key:placeKey,
  // Returns {reserved:true,key} or {reserved:false,reason}.
  async reserve(place,holder,{estimateEur=0.2}={}){
   const key=placeKey(place),t=now();
   const spent=await store.getSpend(campaignId),open=await openEstimates();
   if(spent+open+estimateEur>budgetEur+1e-9)return {reserved:false,key,reason:'campaign_budget'};
   const ok=await store.claim(campaignId,key,{holder,name:place.name||place.label||key,category:place.category||place.kind||null,
    estimate_eur:estimateEur,reserved_at:t,lease_until:t+leaseMs,lease_seconds:leaseMs/1000},t);
   return ok?{reserved:true,key}:{reserved:false,key,reason:'taken_or_finished'};
  },
  async heartbeat(key,holder){
   if(!await store.update(campaignId,key,holder,{status:STATUS.RESERVED,lease_until:now()+leaseMs,lease_seconds:leaseMs/1000}))throw Object.assign(Error('Reservation lost: '+key),{code:'LEDGER_RESERVATION_LOST'});
  },
  async reject(key,holder,{reason,costEur=0}){
   if(typeof reason!=='string'||!/^[a-z0-9_]{3,80}$/u.test(reason))throw Error('Ledger rejection needs a reason code');
   if(!await store.update(campaignId,key,holder,{status:STATUS.REJECTED,reason,cost_eur:costEur,finished_at:now()}))throw Object.assign(Error('Reservation lost: '+key),{code:'LEDGER_RESERVATION_LOST'});
   if(costEur)await store.addSpend(campaignId,costEur);
  },
  async accept(key,holder,{costEur=0}={}){
   if(!await store.update(campaignId,key,holder,{status:STATUS.ACCEPTED,cost_eur:costEur,finished_at:now()}))throw Object.assign(Error('Reservation lost: '+key),{code:'LEDGER_RESERVATION_LOST'});
   if(costEur)await store.addSpend(campaignId,costEur);
  },
  // Spend of work that did not finish a place (e.g. discovery calls).
  async spend(costEur){if(costEur>0)return store.addSpend(campaignId,costEur);return store.getSpend(campaignId);},
  async snapshot(){
   const t=now(),rows=await store.list(campaignId),spent=await store.getSpend(campaignId);
   const by=s=>rows.filter(r=>r.status===s);
   const live=by(STATUS.RESERVED).filter(r=>r.lease_until>t);
   return {campaign_id:campaignId,at:new Date(t).toISOString(),budget_eur:budgetEur,spent_eur:spent,
    accepted:by(STATUS.ACCEPTED).map(r=>({key:r.key,name:r.name,category:r.category,cost_eur:r.cost_eur||0,finished_at:r.finished_at||null})),
    rejected:by(STATUS.REJECTED).map(r=>({key:r.key,name:r.name,category:r.category,reason:r.reason,cost_eur:r.cost_eur||0,finished_at:r.finished_at||null})),
    in_progress:live.map(r=>({key:r.key,name:r.name,holder:r.holder})),
    expired_reservations:by(STATUS.RESERVED).filter(r=>r.lease_until<=t).length,
    patterns:patternsOf(rows)};
  }
 };
}
// Next places of a fixed, ordered campaign list that are still open (resume:
// accepted / rejected / live-reserved places are skipped).
function openPlaces(list,snapshot){
 const closed=new Set([...snapshot.accepted,...snapshot.rejected,...snapshot.in_progress].map(r=>r.key));
 return list.filter(p=>!closed.has(placeKey(p)));
}
module.exports={LEASE_MS,PATTERN_MIN,STATUS,LEDGER_URL,placeKey,memoryStore,supabaseStore,patternsOf,createLedger,openPlaces};

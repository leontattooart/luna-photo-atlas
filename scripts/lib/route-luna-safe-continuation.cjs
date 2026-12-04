'use strict';
// Fail-open for isolated NONFINANCIAL card/review errors only. A damaged or
// unsettled provider ledger can NEVER be treated as an ordinary failed card.
const fs=require('node:fs'),path=require('node:path');
const {atomic,read}=require('../route-area-review.cjs');
const MAX_LEDGER_FILES=10000;
function ensureFinanciallySettled(root){
  const dirs=[root],files=[],intents=[],coordinatorIntents=[];
  for(let i=0;i<dirs.length&&i<MAX_LEDGER_FILES;i++){
    const dir=dirs[i];
    if(!fs.existsSync(dir))continue;
    for(const e of fs.readdirSync(dir,{withFileTypes:true})){
      if(e.isDirectory()){
        if(e.name==='node_modules'||e.name==='.git')continue;
        dirs.push(path.join(dir,e.name));continue;
      }
      if(e.isFile()&&e.name==='luna-web-search-allowance.json')intents.push(path.join(dir,e.name));
      if(e.isFile()&&e.name==='luna-coordinator-checkpoint.json')coordinatorIntents.push(path.join(dir,e.name));
      if(e.isFile()&&(e.name==='paid-calls.json'||
        e.name==='source-discovery-01.checkpoint.json'||
        /^ai-ledger-.*\.json$/u.test(e.name)))files.push(path.join(dir,e.name));
    }
  }
  if(dirs.length>MAX_LEDGER_FILES||files.length+intents.length+coordinatorIntents.length>MAX_LEDGER_FILES)
    throw Error('FINANCIAL_STATE_UNSAFE: ledger inventory too large');
  for(const file of files){
    let data;
    try{data=read(file);}
    catch(error){throw Error('FINANCIAL_STATE_UNSAFE: unreadable ledger '+file+
      ': '+String(error.message||error).slice(0,130));}
    if(path.basename(file)==='source-discovery-01.checkpoint.json'){
      // Wikidata-only checkpoints contain no billable work. Luna's source
      // discovery reserves its web-search charge in its own .luna entries.
      if(data?.mode!=='luna')continue;
      if(data.schema!==1||!data.luna||
         Array.isArray(data.luna)||typeof data.luna!=='object')
        throw Error('FINANCIAL_STATE_UNSAFE: invalid Luna source ledger '+file);
      if(Object.values(data.luna).some(x=>x?.status!=='settled'))
        throw Error('FINANCIAL_STATE_UNSAFE: unresolved Luna source charge '+file);
      continue;
    }
    if(!data||data.schema!==1||!data.entries||
       Array.isArray(data.entries)||typeof data.entries!=='object')
      throw Error('FINANCIAL_STATE_UNSAFE: invalid ledger '+file);
    if(path.basename(file)==='paid-calls.json'&&Object.values(data.entries).some(x=>String(x?.kind||'').startsWith('coordinator_plan_'))&&!fs.existsSync(path.join(path.dirname(file),'luna-coordinator-checkpoint.json')))
      throw Error('FINANCIAL_STATE_UNSAFE: missing coordinator checkpoint for paid planner receipt '+file);
    const unresolved=Object.values(data.entries).some(x=>
      !x||!['settled','settled_unusable'].includes(x.status));
    if(unresolved)
      throw Error('FINANCIAL_STATE_UNSAFE: unresolved provider charge in '+file);
  }
  for(const file of intents){
    let unsafe;
    try{unsafe=require('./route-luna-web-search-firewall.cjs').unsafeDurableIntent(path.dirname(file));}
    catch(error){throw Error('FINANCIAL_STATE_UNSAFE: unreadable source intent '+file);}
    if(unsafe)throw Error('FINANCIAL_STATE_UNSAFE: unresolved durable source intent '+file);
  }
  for(const file of coordinatorIntents){
    let unsafe;try{unsafe=require('./route-luna-coordinator-memory.cjs').unsafeIntent(path.dirname(file));}
    catch(error){throw Error('FINANCIAL_STATE_UNSAFE: invalid coordinator intent '+file+': '+String(error.message||error).slice(0,120));}
    if(unsafe)throw Error('FINANCIAL_STATE_UNSAFE: unresolved durable coordinator intent '+file);
  }
  return {status:'all_found_ledgers_settled',checked_ledgers:files.length};
}
function isolatedPlaceFailure(root,p,i,error){
  // NO deletion of old evidence, no direct mutation of a financial ledger.
  const dir=path.join(root,'places',String(i+1).padStart(3,'0'));
  fs.mkdirSync(dir,{recursive:true});
  const marker={schema:1,candidate_ref:p.candidate_ref,
    name:p.name,status:'technical_retryable_nonfinancial',
    problem:String(error?.message||error).slice(0,250),
    requires_payment_reconciliation:false,
    previous_original_evidence_and_charges_preserved:true,
    publication_allowed:false,recorded_at:new Date().toISOString()};
  atomic(path.join(dir,'luna-isolated-place-error.json'),marker);
  return marker;
}
function safeOptionalDocument(file,fallback,notes,{validate=null}={}){
  if(!fs.existsSync(file))return fallback;
  try{
    const value=read(file);
    if(validate&&!validate(value))throw Error('bad nonfinancial document structure');
    return value;
  }catch(error){
    notes?.push({path:file,error:String(error?.message||error).slice(0,180),
      action:'nonfinancial_document_ignored_in_report_not_deleted'});
    return fallback;
  }
}
// A legacy successful attempt is already covered by the old checkpoint policy.
// For unusable answers, require an actual settled, priced provider ledger entry.
function discoveryAttemptSettled(root,attempt){
  if(attempt?.status==='settled')return true;
  if(attempt?.status!=='unusable_paid'||!Number.isSafeInteger(attempt.round)||attempt.round<1)return false;
  const file=path.join(root,'places','_discovery','paid-calls.json');
  if(!fs.existsSync(file))return false;
  const ledger=read(file);
  if(ledger?.schema!==1||!ledger.entries||Array.isArray(ledger.entries))return false;
  const refill=require('./route-luna-candidate-refill.cjs');
  const kind=attempt.refill_policy===refill.VERSION?refill.kindFor(attempt.round):'luna_led_discovery_'+attempt.round;
  const candidates=Object.entries(ledger.entries).filter(([key,e])=>
    (!attempt.request_sha256||key===attempt.request_sha256)&&
    e?.kind===kind);
  if(candidates.length!==1)return false;
  const e=candidates[0][1];
  return e.status==='settled_unusable'&&Number.isFinite(e.cost_usd)&&e.cost_usd>=0&&
    Number.isFinite(e.reserved_max_usd)&&e.cost_usd<=e.reserved_max_usd+1e-9;
}
module.exports={ensureFinanciallySettled,isolatedPlaceFailure,safeOptionalDocument,discoveryAttemptSettled};

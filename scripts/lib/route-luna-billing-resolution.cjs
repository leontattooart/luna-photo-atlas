'use strict';
const fs=require('node:fs'),path=require('node:path');
const {read}=require('../route-area-review.cjs');
function inventory(root){
  const entries=[],dirs=[root];
  if(!fs.existsSync(root))return entries;
  for(let i=0;i<dirs.length;i++){
    if(i>=10000)throw Error('FINANCIAL_STATE_UNSAFE: billing inventory too large');
    for(const d of fs.readdirSync(dirs[i],{withFileTypes:true})){
      const filename=path.join(dirs[i],d.name);
      if(d.isDirectory()){if(d.name!=='.git'&&d.name!=='node_modules')dirs.push(filename);continue;}
      if(!d.isFile()||!(d.name==='paid-calls.json'||d.name==='source-discovery-01.checkpoint.json'||/^ai-ledger-.*\.json$/u.test(d.name)))continue;
      const ledger=read(filename),source=d.name==='source-discovery-01.checkpoint.json';
      if(source&&ledger?.mode!=='luna')continue;
      const map=source?ledger?.luna:ledger?.entries;
      if(ledger?.schema!==1||!map||Array.isArray(map)||typeof map!=='object')throw Error('FINANCIAL_STATE_UNSAFE: invalid billing ledger');
      for(const [key,e] of Object.entries(map)){
        if(!e||typeof e!=='object')throw Error('FINANCIAL_STATE_UNSAFE: invalid billing entry');
        entries.push({file:path.relative(root,filename),key,kind:e.kind||e.stage||null,request_sha256:e.request_sha256||key,
          reserved_max_usd:e.reserved_max_usd??null,status:e.status,
          cost_usd:source?e.cost_estimated_usd:e.cost_usd,
          receipt_present:Boolean(e.response?.response_id||e.response_id||e.provider_receipt?.response_id)});
      }
    }
  }
  return entries;
}
const settled=e=>['settled','settled_unusable'].includes(e.status);
const identity=e=>JSON.stringify([e.file,e.key,e.kind,e.request_sha256,e.reserved_max_usd]);
function capture(root){
  try{return inventory(root).filter(e=>!settled(e)).map(({file,key,kind,request_sha256,reserved_max_usd})=>({file,key,kind,request_sha256,reserved_max_usd}));}
  catch{return null;}
}
function confirmed(root,expected){
  if(!Array.isArray(expected)||!expected.length)return false;
  try{
    require('./route-luna-safe-continuation.cjs').ensureFinanciallySettled(root);
    const entries=inventory(root),byKey=new Map(entries.map(e=>[identity(e),e]));
    return expected.every(x=>{
      const e=byKey.get(identity(x));
      return e&&settled(e)&&e.receipt_present&&Number.isFinite(e.reserved_max_usd)&&e.reserved_max_usd>=0&&
        Number.isFinite(e.cost_usd)&&e.cost_usd>=0&&e.cost_usd<=e.reserved_max_usd+1e-9;
    });
  }catch{return false;}
}
function reopen(root,row){
  if(row?.status!=='needs_manual_reconciliation'||!confirmed(root,row.billing_pause_requests))return false;
  row.billing_reconciliation_history=[...(row.billing_reconciliation_history||[]),{
    requests:row.billing_pause_requests,reconciled_at:new Date().toISOString(),previous_status:row.status}];
  delete row.billing_pause_requests;
  row.status='technical_retryable';return true;
}
module.exports={inventory,capture,confirmed,reopen};

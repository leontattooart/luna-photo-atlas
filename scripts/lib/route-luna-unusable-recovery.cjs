'use strict';
// A known, fully accounted unusable response is not a successful stage.
// Keep exact receipts immutable. One *different* structured-output recovery
// per failed input/diagnosis; changed source/photo evidence uses a new base.
// Never repair/repeat a web tool request here (its own firewall owns it).
const fs=require('node:fs'),path=require('node:path');
const {read}=require('../route-area-review.cjs');
const ai=require('./route-area-ai.cjs'),editor=require('./route-editorial-ai.cjs');
const settled=e=>e&&['settled','settled_unusable'].includes(e.status);
function accounted(e){
 return settled(e)&&Number.isFinite(e.cost_usd)&&e.cost_usd>=0&&
  Number.isFinite(e.reserved_max_usd)&&e.cost_usd<=e.reserved_max_usd+1e-9;
}
function entries(dir){
 const file=path.join(dir,'paid-calls.json');
 if(!fs.existsSync(file))return {};
 const l=read(file);
 if(l?.schema!==1||!l.entries||Array.isArray(l.entries)||typeof l.entries!=='object')
   throw Error('FINANCIAL_STATE_UNSAFE invalid D7 receipt ledger');
 return l.entries;
}
function stageName(kind,key){return kind+'_d7_format_repair_'+key.slice(0,24);}
// L21.3: a provider-incomplete response that produced output tokens ran out
// of its OUTPUT WINDOW. Repeating the same window cannot help; the next
// attempt gets a strictly larger window, bounded by OUTPUT_WINDOW_MAX.
const OUTPUT_WINDOW_MAX=4096;
function outputExhausted(e){
 const u=e?.provider_receipt?.usage;
 return accounted(e)&&e.provider_receipt?.status==='incomplete'&&
  (e.provider_receipt?.incomplete_details?.reason===undefined||e.provider_receipt.incomplete_details.reason==='max_output_tokens')&&
  Number.isSafeInteger(u?.output_tokens)&&u.output_tokens>0;
}
function nextOutputWindow(previous){
 if(!Number.isSafeInteger(previous)||previous<=0)return null;
 const next=Math.min(OUTPUT_WINDOW_MAX,Math.max(Math.ceil(previous*1.6),previous+1000));
 return next>previous?next:null;
}
// Largest exhausted extraction output window already PAID for this place
// (initial extraction ledger and completion ledger). Read-only.
function exhaustedExtractionWindow(dir){
 let max=0;
 const consider=(e,isExtract)=>{if(isExtract&&outputExhausted(e))max=Math.max(max,e.provider_receipt.usage.output_tokens);};
 for(const e of Object.values(entries(dir)))consider(e,/extract/u.test(String(e?.kind||'')));
 for(const n of fs.existsSync(dir)?fs.readdirSync(dir).filter(n=>/^ai-ledger-.*\.json$/u.test(n)):[]){
  let l;try{l=read(path.join(dir,n));}catch{continue;}
  for(const e of Object.values(l?.entries||{}))consider(e,e?.stage==='extract');
 }
 return max;
}
function reply(e){
 if(!accounted(e))return {status:'reserved_unknown',error:'D7 receipt not fully accounted'};
 if(e.status==='settled')return e.response?{status:'settled',...e.response,reused_d7_receipt:true}:{status:'unusable_paid',error:'Settled response missing'};
 return {status:'unusable_paid',error:e.error||'Settled unusable response'};
}
function priorCorrection(dir,kind,key){
 const found=Object.entries(entries(dir)).filter(([,e])=>e.kind===stageName(kind,key));
 if(found.length>1)throw Error('FINANCIAL_STATE_UNSAFE multiple D7 corrections for one input');
 return found.length?reply(found[0][1]):null;
}
function correction(call,key,entry,kind){
 if(!call?.payload||call.payload.tools?.length||call.payload.previous_response_id||call.payload.conversation||
    !call.payload.text?.format?.strict||!accounted(entry)||! /^[a-f0-9]{64}$/u.test(key))return null;
 // L21.3: output-window exhaustion is not a format problem. Only a strictly
 // larger window is a genuinely different request; none left -> no retry.
 const exhausted=outputExhausted(entry);
 const window=exhausted?nextOutputWindow(Math.max(entry.provider_receipt.usage.output_tokens,call.payload.max_output_tokens||0)):null;
 if(exhausted&&!window)return null;
 const payload={...call.payload,...(window?{max_output_tokens:window}:{}),
  instructions:call.payload.instructions+'\n\nSTRUCTURED RESPONSE RECOVERY: The earlier accounted response did not produce a usable structured result. Re-evaluate the exact supplied evidence, and return a complete valid JSON object matching every required field and enum in the unchanged schema. Be concise enough to finish the entire object. Do not copy malformed prior output, invent facts, loosen evidence rules, or turn a negative independent audit into approval. Retain all required claims, IDs and source quotations. No additional web search.'};
 // A genuine distinct request, not a random nonce. All original evidence
 // and the independent review instructions remain intact.
 const request_sha256=ai.hash(JSON.stringify({policy:window?'luna-d7-output-window-recovery-v1':'luna-d7-structured-recovery-v1',base:key,kind,payload}));
 try{return {payload,request_sha256,reservation_usd:editor.expectedRequestUsd(payload,{minimumUsd:call.reservation_usd})};}
 catch(error){if(error.code==='LUNA_CONTEXT_REQUIRES_WINDOWS')return null;throw error;}
}
// Check structural completeness, not the model's substantive judgment.
// Negative audit verdicts are valid output and never trigger format recovery.
function matchesSchema(value,schema){
 if(!schema||typeof schema!=='object')return true;
 if(Array.isArray(schema.anyOf))return schema.anyOf.some(x=>matchesSchema(value,x));
 if(Array.isArray(schema.enum)&&!schema.enum.includes(value))return false;
 if(Array.isArray(schema.type))return schema.type.some(type=>matchesSchema(value,{...schema,type}));
 switch(schema.type){
  case 'object':{
   if(!value||typeof value!=='object'||Array.isArray(value))return false;
   if((schema.required||[]).some(k=>!Object.hasOwn(value,k)))return false;
   return Object.entries(value).every(([k,v])=>schema.properties?.[k]?
     matchesSchema(v,schema.properties[k]):schema.additionalProperties!==false);
  }
  case 'array':return Array.isArray(value)&&value.every(x=>matchesSchema(x,schema.items));
  case 'string':return typeof value==='string';
  case 'boolean':return typeof value==='boolean';
  case 'integer':return Number.isSafeInteger(value);
  case 'number':return Number.isFinite(value);
  case 'null':return value===null;
  default:return true;
 }
}
function validResponse(answer,call,validate){
 if(answer?.status!=='settled')return false;
 if(!matchesSchema(answer.output,call?.payload?.text?.format?.schema))return false;
 if(validate)try{return validate(answer.output)!==false;}catch{return false;}
 return true;
}
async function recover(root,dir,kind,call,pay,{previous=null,validate=null}={}){
 const answer=previous||await pay(root,dir,kind,call);
 if(!call?.payload||call.payload.tools?.length||kind.includes('_d7_format_repair_')||
    !['settled','unusable_paid'].includes(answer?.status))return answer;
 const key=previous?.request_sha256||call.request_sha256;
 const e=entries(dir)[key];
 // A caller's text label alone cannot authorize a second payment.
 // Initial and deep visual stages may share the EXACT same payload hash.
 const sameVisual=!previous&&['visual_review','visual_deep_review'].includes(kind)&&
   ['visual_review','visual_deep_review'].includes(e?.kind);
 if(!accounted(e)||(e.kind!==kind&&!sameVisual))return answer;
 const baseKind=e.kind;
 if(answer.status==='settled'&&validResponse(answer,call,validate))return answer;
 const checkedAnswer=x=>x?.status==='settled'&&!validResponse(x,call,validate)?
   {status:'unusable_paid',error:'Accounted D7 correction remains structurally unusable'}:x;
 const old=priorCorrection(dir,baseKind,key);
 if(old)return checkedAnswer(old);
 const next=correction(call,key,e,baseKind);
 if(!next)return {status:'unusable_paid',error:'No complete safe corrective request fits the model context'};
 require('./route-luna-safe-continuation.cjs').ensureFinanciallySettled(root);
 return checkedAnswer(await pay(root,dir,stageName(baseKind,key),next));
}
function wrap(pay,enabled){
 if(!enabled||pay.d7Recovery===true)return pay;
 const wrapped=(root,dir,kind,call)=>recover(root,dir,kind,call,pay);
 wrapped.d7Recovery=true;wrapped.d7Raw=pay;return wrapped;
}
module.exports={OUTPUT_WINDOW_MAX,outputExhausted,nextOutputWindow,exhaustedExtractionWindow,accounted,entries,stageName,priorCorrection,correction,recover,wrap,matchesSchema};

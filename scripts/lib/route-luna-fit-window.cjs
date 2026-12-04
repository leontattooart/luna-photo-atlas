'use strict';
// Size adaptation is local and only for NEW pure-text calls. Never use a
// cheaper tokenizer estimate, silently trim required evidence, or expand a
// request simply because more money is available.
function fitWindow(items,build,{budgetUsd,required=()=>false,reuse=()=>false,minItems=items.length?1:0}={}){
 const full=items.slice(),must=full.filter(required),optional=full.filter(x=>!required(x));
 const allowance=Number.isFinite(budgetUsd)?Math.max(0,budgetUsd):Infinity;
 function attempt(n){
  const keep=new Set(optional.slice(0,n));
  const selected=full.filter(x=>required(x)||keep.has(x));
  try{
   const call=build(selected);
   return {items:selected,call,fits:reuse(call)||call.reservation_usd<=allowance+1e-9};
  }catch(error){
   if(error.code!=='LUNA_CONTEXT_REQUIRES_WINDOWS')throw error;
   return {items:selected,call:null,fits:false,contextExceeded:true};
  }
 }
 const normal=attempt(optional.length);
 if(normal.fits)return {...normal,shrunk:false};
 const minimum=Math.max(0,minItems-must.length);
 if(minimum>optional.length)return {...normal,shrunk:false,failure:normal.contextExceeded?'context_unfit':'budget_exhausted'};
 const smallest=attempt(minimum);
 if(!smallest.fits)return {...smallest,shrunk:false,failure:smallest.contextExceeded?'context_unfit':'budget_exhausted'};
 let best=smallest,lo=minimum+1,hi=optional.length-1;
 while(lo<=hi){const mid=Math.floor((lo+hi)/2),candidate=attempt(mid);
  if(candidate.fits){best=candidate;lo=mid+1;}else hi=mid-1;}
 return {...best,shrunk:best.items.length<full.length};
}
module.exports={fitWindow};

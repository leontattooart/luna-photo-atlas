'use strict';
// Only explicit temporary provider responses can be retried, not denied
// access or ambiguous failed requests. Never wait/sleep inside discovery.
const backoff=new Map();
const TRANSIENT_API_CODES=Object.freeze(['cirrussearch-too-busy-error','cirrussearch-regex-too-busy-error','cirrussearch-backend-error']);
function retryAt(response,now=Date.now()){
 const v=response?.headers?.get?.('retry-after');
 const seconds=Number(v),date=Date.parse(v||'');
 return Math.max(now+60000,v!=null&&Number.isFinite(seconds)&&seconds>=0?now+seconds*1000:Number.isFinite(date)?date:0);
}
function error(provider,response){
 const status=Number(response?.status);
 const e=Object.assign(Error(provider+' HTTP '+status+(status===429?' – Rate-Limit; Retry-After beachten':'')),{http_status:status});
 if(status===429||status===503||status===502||status===504){
  e.free_image_retry_at=retryAt(response);e.retry_at=new Date(e.free_image_retry_at).toISOString();
  backoff.set(provider,e.free_image_retry_at);
 }
 return e;
}
function check(provider,now=Date.now()){
 const t=backoff.get(provider);
 if(t>now)throw Object.assign(Error(provider+' provider backoff'),{code:'FREE_IMAGE_PROVIDER_BACKOFF',retry_at:new Date(t).toISOString()});
 if(t)backoff.delete(provider);
}
function apiError(provider,doc){
 if(!doc?.error)return;
 const code=String(doc.error.code||'unknown');
 // L25.2: CirrusSearch overload ("too busy") is a temporary provider state,
 // not an empty result. Give it the same bounded Retry-After cooldown.
 if(['maxlag','ratelimited','readonly',...TRANSIENT_API_CODES].includes(code))throw error(provider,{status:503,headers:null});
 throw Error(provider+' API '+code);
}
module.exports={error,check,apiError,retryAt,TRANSIENT_API_CODES};

'use strict';
// Rate-limit-aware Wikimedia client for FREE geosearch/langlinks. Limit
// requests per host, honor Retry-After, and never cache a 429 as "no links".
const nextAllowed=new Map();
const MIN_GAP_MS=300;
const MAX_WAIT_MS=9000;
function retryAfterMs(response,now=Date.now()){
  const h=response?.headers?.get?.('retry-after');
  if(!h)return null;
  const seconds=Number(h);
  if(Number.isFinite(seconds)&&seconds>=0)
    return Math.ceil(seconds*1000);
  const at=Date.parse(h);
  return Number.isFinite(at)?Math.max(0,at-now):null;
}
function rateError(host,until,status=429){
  const e=Error('Wikimedia rate limit '+status+' for '+host+
    '; retry later, do not treat as missing source data');
  e.code='WIKIMEDIA_RATE_LIMITED';
  e.retry_at=new Date(until).toISOString();
  e.status=status;
  return e;
}
function isTransient(error){
  return error?.code==='WIKIMEDIA_RATE_LIMITED'||
    /\b(?:HTTP 429|HTTP 503|timeout|timed? out|abort)\b/i.test(String(error?.message||error));
}
async function request(url,{fetchImpl=fetch,sleep=ms=>new Promise(r=>setTimeout(r,ms)),
  now=()=>Date.now(),minGapMs=MIN_GAP_MS,maxWaitMs=MAX_WAIT_MS,
  maxRetries=2,headers={},timeoutMs=14000}={}){
  const host=new URL(url).hostname;
  let attempt=0;
  while(true){
    const due=nextAllowed.get(host)||0;
    const wait=Math.max(0,due-now());
    if(wait>maxWaitMs)throw rateError(host,due);
    if(wait)await sleep(wait);
    nextAllowed.set(host,now()+minGapMs);
    let response;
    try{
      response=await fetchImpl(url,{signal:AbortSignal.timeout(timeoutMs),
        headers:{'User-Agent':'ROUTE-Luna-Free-Wikimedia-Scouting/1.0 (github.com/leontattooart)',
          ...headers}});
    }catch(error){
      if(attempt++>=maxRetries||!isTransient(error))throw error;
      const backoff=Math.min(maxWaitMs,500*(2**(attempt-1)));
      nextAllowed.set(host,now()+backoff);
      continue;
    }
    if(response.status!==429&&response.status!==503)return response;
    const delay=retryAfterMs(response,now())??
      Math.min(maxWaitMs,850*(2**attempt));
    const until=now()+delay;
    nextAllowed.set(host,Math.max(nextAllowed.get(host)||0,until));
    if(attempt++>=maxRetries||delay>maxWaitMs)
      throw rateError(host,until,response.status);
  }
}
module.exports={request,retryAfterMs,isTransient,rateError,
  MIN_GAP_MS,MAX_WAIT_MS};

'use strict';
// Bounded asynchronous work for FREE external source/photo preflights ONLY.
// Paid model calls remain strictly serial and use their immutable charge ledger.
const MAX_FREE_WORKERS=2;
async function each(items,worker,{concurrency=MAX_FREE_WORKERS}={}){
  if(!Array.isArray(items)||typeof worker!=='function'||
    !Number.isInteger(concurrency)||concurrency<1||concurrency>MAX_FREE_WORKERS)
    throw Error('Invalid bounded free work queue');
  let cursor=0;
  const workers=Array.from({length:Math.min(concurrency,items.length)},async()=>{
    while(cursor<items.length){
      const index=cursor++;
      await worker(items[index],index);
    }
  });
  // If one task encounters a fatal consistency error, wait for other tasks
  // to finish writing their individual checkpoints before surfacing failure.
  const settled=await Promise.allSettled(workers);
  const failed=settled.find(x=>x.status==='rejected');
  if(failed)throw failed.reason;
  return {checked:items.length,max_parallel:Math.min(concurrency,items.length),
    paid_api_calls:0};
}
module.exports={MAX_FREE_WORKERS,each};

'use strict';
// Product-sized reserve BEFORE starting a new chargeable POI. This floor
// is intentionally above the two model-only copy/audit reservations: a new
// place can also require visual review and one meaningful correction.
// It is a scheduling reserve, not a promise the card will always fit.
const MIN_NEW_CARD_RESERVE_USD=0.018;
function mayBeginNewCard(remainingUsd){
  return Number.isFinite(remainingUsd)&&
    remainingUsd+1e-9>=MIN_NEW_CARD_RESERVE_USD;
}
function stopReason(remainingUsd,goalReached=false){
  if(goalReached)return 'goal_achieved';
  return mayBeginNewCard(remainingUsd)?null:
    'insufficient_budget_for_complete_new_card';
}
// Scheduling holds are advisory allocations inside the ONE actual charge
// ledger. Never reserve more than the current balance or count one hold twice.
function balance(value){return Number.isFinite(value)?Math.max(0,value):0;}
function pendingReserve(remaining,otherCards,{floor=MIN_NEW_CARD_RESERVE_USD,ceiling=0.07}={}){
  const left=balance(remaining),n=Math.max(0,Math.floor(otherCards)||0);
  if(!n)return 0;
  const per=Math.min(ceiling,Math.max(floor,left/(n+1)/2));
  return Math.min(left,Number((per*n).toFixed(6)));
}
function remainingAfterHold(remaining,hold=0){
  return Math.max(0,Number((balance(remaining)-balance(hold)).toFixed(6)));
}
function additionalReserve(required,alreadyHeld=0){
  return Math.max(0,balance(required)-balance(alreadyHeld));
}
function fits(remaining,call){
  return Number.isFinite(call?.reservation_usd)&&call.reservation_usd>0&&
    call.reservation_usd<=balance(remaining)+1e-9;
}
// Exact existing request receipts never consume new scheduling funds.
function fitsOrReuse(remaining,call,dir){
  if(fits(remaining,call))return true;
  if(!dir||!call?.request_sha256)return false;
  const fs=require('node:fs'),path=require('node:path');
  const file=path.join(dir,'paid-calls.json');
  if(!fs.existsSync(file))return false;
  const ledger=require('../route-area-review.cjs').read(file);
  return Boolean(ledger?.entries?.[call.request_sha256]);
}
module.exports={MIN_NEW_CARD_RESERVE_USD,mayBeginNewCard,stopReason,
  pendingReserve,remainingAfterHold,additionalReserve,fits,fitsOrReuse};

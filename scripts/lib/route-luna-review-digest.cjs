'use strict';
const crypto=require('node:crypto');
// Preserve existing approved v1 bundles; new approvals bind exact card
// contents including the photo fallback, photos, facts and final copy.
function reviewDigest(cards,version=2){
  if(version!==1&&version!==2)throw Error('Unsupported review digest version');
  const payload=version===1?cards.map(x=>[x.place_ref,x.card?.evidence?.proof_digest]):cards;
  return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}
module.exports={reviewDigest};

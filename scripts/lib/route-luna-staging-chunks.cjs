'use strict';
const crypto=require('node:crypto'),zlib=require('node:zlib');
const MAX_WIRE=5*1024*1024,PART=3*1024*1024,MAX=256*1024*1024;
const sha=x=>crypto.createHash('sha256').update(x).digest('hex');
const digest=/^[a-f0-9]{64}$/;
function token(item){return sha(JSON.stringify([item.campaign_sha256,item.candidate_ref,item.snapshot_sha256,item.country_code]));}
function ref(item,i){return 'b6b:chunk:'+token(item)+':'+i;}
function wireSize(x){return Buffer.byteLength(JSON.stringify(x),'utf8');}
function chunkRow(item,bytes,i){
 const hash=sha(bytes),compressed=zlib.gzipSync(bytes,{level:6});
 const useGzip=compressed.length<bytes.length;
 return {campaign_sha256:item.campaign_sha256,candidate_ref:ref(item,i),snapshot_sha256:hash,country_code:item.country_code,
   name:'Private research snapshot segment (not a venue)',publication_allowed:false,
   dossier:{snapshot_schema:5,publication_allowed:false,index:i,decoded_bytes:bytes.length,
     parent_snapshot_sha256:item.snapshot_sha256,encoding:useGzip?'gzip+base64':'base64',
     data:(useGzip?compressed:bytes).toString('base64')}};
}
function prepare(item){
 const raw=Buffer.from(JSON.stringify(item.dossier),'utf8');
 if(raw.length<1||raw.length>MAX)return null;
 const parts=[];
 for(let i=0,at=0;at<raw.length;i++,at+=PART){
   const bytes=raw.subarray(at,at+PART);
   parts.push({sha256:sha(bytes),bytes:bytes.length});
 }
 const manifest={...item,dossier:{snapshot_schema:4,publication_allowed:false,encoding:'segmented-json-v1',
   decoded_bytes:raw.length,raw_sha256:sha(raw),parts}};
 if(wireSize(manifest)>MAX_WIRE)return null;
 return {manifest,raw};
}
const post=(send,settings,table,body)=>send(settings,table,{method:'POST',
 query:'on_conflict=campaign_sha256%2Ccandidate_ref%2Csnapshot_sha256',body,
 prefer:'resolution=ignore-duplicates,return=minimal',timeoutMs:5000});
async function upload(item,{send,settings,table}){
 const p=prepare(item);if(!p)return false;
 for(let i=0,at=0;at<p.raw.length;i++,at+=PART){
   const row=chunkRow(item,p.raw.subarray(at,at+PART),i);
   if(wireSize(row)>MAX_WIRE)throw Error('Private segment exceeds wire ceiling');
   await post(send,settings,table,row);
 }
 // No partial upload becomes visible under the REAL candidate ref.
 await post(send,settings,table,p.manifest);return true;
}
function descriptor(item){
 const d=item?.dossier;
 if(item.publication_allowed!==false||d?.snapshot_schema!==4||d.publication_allowed!==false||
    d.encoding!=='segmented-json-v1'||!digest.test(item.campaign_sha256||'')||
    !digest.test(item.snapshot_sha256||'')||!digest.test(d.raw_sha256||'')||
    !/^[A-Z]{2}$/.test(item.country_code||'')||typeof item.candidate_ref!=='string'||
    !Number.isSafeInteger(d.decoded_bytes)||d.decoded_bytes<1||d.decoded_bytes>MAX||
    !Array.isArray(d.parts)||d.parts.length!==Math.ceil(d.decoded_bytes/PART))return null;
 let left=d.decoded_bytes;
 for(const p of d.parts){const n=Math.min(PART,left);if(p?.bytes!==n||!digest.test(p.sha256||''))return null;left-=n;}
 return d;
}
async function restore(item,{send,settings,table,snapshotHash}){
 const d=descriptor(item);if(!d)return null;
 const raw=Buffer.allocUnsafe(d.decoded_bytes);let at=0;
 for(const [i,p] of d.parts.entries()){
   const candidate=ref(item,i);
   const query='select=campaign_sha256,candidate_ref,snapshot_sha256,country_code,publication_allowed,dossier'
    +'&candidate_ref=eq.'+encodeURIComponent(candidate)+'&campaign_sha256=eq.'+item.campaign_sha256
    +'&snapshot_sha256=eq.'+p.sha256+'&country_code=eq.'+item.country_code+'&publication_allowed=eq.false&limit=2';
   const rows=await send(settings,table,{query,timeoutMs:5000});
   if(!Array.isArray(rows)||rows.length!==1)return null;
   const row=rows[0],part=row.dossier;
   if(row.campaign_sha256!==item.campaign_sha256||row.candidate_ref!==candidate||row.snapshot_sha256!==p.sha256||
     row.country_code!==item.country_code||row.publication_allowed!==false||part?.snapshot_schema!==5||
     part.publication_allowed!==false||part.index!==i||part.parent_snapshot_sha256!==item.snapshot_sha256||
     part.decoded_bytes!==p.bytes||typeof part.data!=='string'||part.data.length>MAX_WIRE||
     !/^[A-Za-z0-9+/]+={0,2}$/u.test(part.data)||!['gzip+base64','base64'].includes(part.encoding))return null;
   let bytes=Buffer.from(part.data,'base64');
   if(part.encoding==='gzip+base64')bytes=zlib.gunzipSync(bytes,{maxOutputLength:p.bytes});
   if(bytes.length!==p.bytes||sha(bytes)!==p.sha256)return null;
   bytes.copy(raw,at);at+=bytes.length;
 }
 if(sha(raw)!==d.raw_sha256)return null;
 const decoded=JSON.parse(raw.toString('utf8'));
 if(decoded?.snapshot_schema!==2||decoded.publication_allowed!==false||snapshotHash(decoded)!==item.snapshot_sha256)return null;
 return {...item,dossier:decoded};
}
module.exports={MAX,PART,prepare,upload,restore};

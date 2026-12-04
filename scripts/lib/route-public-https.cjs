'use strict';
// HTTPS transport for untrusted public web hints. Bind the socket to the
// already checked PUBLIC DNS address (not merely a pre-flight DNS check),
// preventing DNS rebind between validation and actual TCP connection.
// All requests are GET, cookie-free, streamed and size bounded.
const https=require('node:https'),dns=require('node:dns').promises;
const {isPublicIp,cleanUrl}=require('./route-source-research.cjs');
const {Transform,Writable,pipeline}=require('node:stream');
const zlib=require('node:zlib');
const {PAGE_BYTES:LIMIT_PAGE,ROBOTS_BYTES:LIMIT_ROBOTS,pageLimit,sizeError}=require('./route-source-transport-limits.cjs');
async function publicAddress(url,{lookup=dns.lookup}={}){
  const candidate=cleanUrl(url);
  if(!candidate)throw Error('Nur öffentliche HTTPS-Websites erlaubt.');
  const u=new URL(candidate);
  const addresses=await lookup(u.hostname,{all:true,verbatim:true});
  if(!Array.isArray(addresses)||addresses.length===0||
    addresses.some(a=>!isPublicIp(a.address)||![4,6].includes(a.family)))
    throw Error('Nicht öffentliche oder uneindeutige DNS-Adresse blockiert.');
  // IPv4 first only for broad compatibility. Both families were verified.
  return {...addresses.slice().sort((a,b)=>a.family-b.family)[0],host:u.hostname};
}
function headerSubset(h){
  const result={};
  for(const key of ['content-type','content-length','location','content-encoding','retry-after']){
    const val=h[key];
    if(typeof val==='string')result[key]=val;
  }
  return result;
}
async function pinnedFetch(url,options={},{
  lookup=dns.lookup,request=https.request}={}){
  const normalized=cleanUrl(url);
  if(!normalized)throw Error('Ungültige HTTPS-Quelle');
  const u=new URL(normalized),ip=await publicAddress(normalized,{lookup});
  const robots=u.pathname==='/robots.txt';
  const cap=robots?LIMIT_ROBOTS:pageLimit(options.routeSourceMaxBytes);
  const original=options?.signal;
  if(original?.aborted)throw Error('Website-Anfrage abgebrochen.');
  const headers={...(options.headers||{}),
    'Accept-Encoding':'gzip, br, identity'};
  // No cookies, credentials or authorization headers from source websites.
  for(const key of Object.keys(headers))
    if(/^(cookie|authorization|proxy-authorization)$/i.test(key))
      throw Error('Credentials in öffentlicher Quellenanfrage verboten.');
  if(options.method&&options.method!=='GET')
    throw Error('Nur GET für öffentlich lesbare Dokumente.');
  return new Promise((resolve,reject)=>{
    let settled=false,req;
    const finish=(error,response)=>{
      if(settled)return;settled=true;
      if(original)original.removeEventListener('abort',onAbort);
      if(error)reject(error);else resolve(response);
    };
    const onAbort=()=>req?.destroy(Error('Website-Anfrage abgebrochen.'));
    try{
      req=request({
        protocol:'https:',hostname:u.hostname,port:443,
        path:u.pathname+u.search,method:'GET',
        headers,servername:u.hostname,
        // Disable implicit family autoselection. The callback never resolves
        // the name again and may only return the vetted address.
        family:ip.family,
        lookup:(hostname,opts,cb)=>{
          if(hostname!==ip.host)return cb(Error('Unexpected TLS host'));
          if(opts?.all)cb(null,[{address:ip.address,family:ip.family}]);
          else cb(null,ip.address,ip.family);
        },
      },res=>{
        // The HTTP status and Retry-After/location headers are authoritative
        // even when an error page has an oversized or unsupported body.
        const status=res.statusCode||502;
        if(status!==200){
          const headers=headerSubset(res.headers);
          delete headers['content-length'];delete headers['content-encoding'];
          res.destroy();
          try{finish(null,new Response(null,{status,headers}));}catch(e){finish(e);}
          return;
        }
        // For original document GETs, inspect the explicit format before
        // allocating/decompressing a binary body. An absent header still
        // falls through to bounded body inspection in safeFetch.
        const failures=require('./route-source-failure.cjs');
        if(options.routeSourceTextOnly&&!failures.isTextContentType(res.headers['content-type'])&&
          !(options.routeSitemapOnly&&/^(?:application|text)\/xml(?:\s*;|$)/iu.test(res.headers['content-type']||''))){
          res.destroy();finish(failures.error('source_unsupported_format','Keine unterstützte HTML-/Textquelle','SOURCE_UNSUPPORTED_FORMAT'));return;
        }
        const encoding=String(res.headers['content-encoding']||'identity').trim().toLowerCase();
        if(!['identity','','gzip','br'].includes(encoding)){
          res.destroy();finish(Object.assign(Error('Komprimierte Quellenantwort nicht unterstützt.'),{code:'SOURCE_UNSUPPORTED_ENCODING'}));return;
        }
        const size=Number(res.headers['content-length']||0);
        if(size>cap){res.destroy();finish(sizeError());return;}
        // Bound the wire stream AND the decoded stream independently.
        // Never return a truncated page as a successful original. All
        // chunks are request-local and released after extraction.
        let wireBytes=0,decodedBytes=0;const chunks=[];
        const wire=new Transform({transform(chunk,_enc,cb){
          wireBytes+=chunk.length;cb(wireBytes>cap?sizeError():null,chunk);
        }});
        const decoded=new Writable({write(chunk,_enc,cb){
          decodedBytes+=chunk.length;
          if(decodedBytes>cap){cb(sizeError());return;}
          chunks.push(chunk);cb();
        }});
        const stages=[res,wire];
        if(encoding==='gzip')stages.push(zlib.createGunzip());
        if(encoding==='br')stages.push(zlib.createBrotliDecompress());
        stages.push(decoded);
        pipeline(...stages,error=>{
          if(settled)return;
          if(error){finish(error);return;}
          const status=res.statusCode||502;
          const body=[204,205,304].includes(status)?
            null:Buffer.concat(chunks,decodedBytes);
          const headers=headerSubset(res.headers);
          // Response body is now decoded: original wire-length and
          // encoding must not mislead the downstream byte accounting.
          delete headers['content-encoding'];
          if(body!==null)headers['content-length']=String(decodedBytes);
          else delete headers['content-length'];
          try{finish(null,new Response(body,{status,headers}));}
          catch(e){finish(e);}
        });
      });
      req.setTimeout(16000,()=>req.destroy(Error('HTTPS-Zeitlimit überschritten.')));
      req.on('error',e=>finish(e));
      if(original)original.addEventListener('abort',onAbort,{once:true});
      req.end();
    }catch(e){finish(e);}
  });
}
module.exports={LIMIT_PAGE,LIMIT_ROBOTS,publicAddress,pinnedFetch,headerSubset};

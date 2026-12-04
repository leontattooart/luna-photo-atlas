'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const MAX=384*1024*1024,PART=8*1024*1024;
const FILES=new Set(['source-batch-01.json','luna-extra-sources.json','luna-place-workspace.json','luna-draft-staging-outbox.json','luna-private-staging-recovered.json','place-result.json','luna-five-result.json']);
for(const name of ['source-pages-cache-v1.json','luna-free-original-sources.json',
 'luna-free-original-superseded-source-records.json','luna-frozen-free-source-supplement.json'])FILES.add(name);
const enabled=file=>FILES.has(path.basename(file))||/^source-batch-\d{2,3}(?:\.checkpoint)?\.json$/u.test(path.basename(file));
const sha=x=>crypto.createHash('sha256').update(x).digest('hex');
const marker='route_luna_segmented_private_json_v1';
const base=file=>file+'.segments';
function checkedPart(file,n,hash){
 const stat=fs.lstatSync(file);
 if(!stat.isFile()||stat.isSymbolicLink()||stat.size!==n)throw Error('Invalid private checkpoint segment size/type');
 const bytes=fs.readFileSync(file);
 if(bytes.length!==n||sha(bytes)!==hash)throw Error('Private checkpoint segment digest mismatch');
 return bytes;
}
function directory(dir){
 fs.mkdirSync(dir,{recursive:true,mode:0o700});
 const stat=fs.lstatSync(dir);if(!stat.isDirectory()||stat.isSymbolicLink())throw Error('Invalid private checkpoint segment directory');
}
function write(file,serialized){
 if(!enabled(file))throw Error('Segmentation not permitted');
 const raw=Buffer.from(serialized,'utf8');
 if(raw.length>MAX)throw Error('Private research checkpoint exceeds segmented storage ceiling: '+file);
 const digest=sha(raw),dir=path.join(base(file),digest);
 directory(base(file));directory(dir);
 const parts=[];
 for(let i=0,at=0;at<raw.length;i++,at+=PART){
   const bytes=raw.subarray(at,at+PART),hash=sha(bytes),target=path.join(dir,String(i)+'.part');
   if(fs.existsSync(target))checkedPart(target,bytes.length,hash);
   else{
     const tmp=target+'.tmp-'+process.pid;
     try{fs.writeFileSync(tmp,bytes,{flag:'wx',mode:0o600});fs.renameSync(tmp,target);}
     finally{fs.rmSync(tmp,{force:true});}
   }
   parts.push({bytes:bytes.length,sha256:hash});
 }
 // Caller publishes this small manifest atomically only after every segment.
 return {format:marker,bytes:raw.length,sha256:digest,parts,publication_allowed:false};
}
function read(file,manifest){
 if(!enabled(file)||manifest?.format!==marker||manifest.publication_allowed!==false||
    !/^[a-f0-9]{64}$/.test(manifest.sha256||'')||!Number.isSafeInteger(manifest.bytes)||
    manifest.bytes<1||manifest.bytes>MAX||!Array.isArray(manifest.parts)||
    manifest.parts.length!==Math.ceil(manifest.bytes/PART))throw Error('Invalid segmented private checkpoint manifest');
 const dir=path.join(base(file),manifest.sha256);
 for(const d of [base(file),dir]){
   const s=fs.lstatSync(d);if(!s.isDirectory()||s.isSymbolicLink())throw Error('Invalid private checkpoint directory');
 }
 const raw=Buffer.allocUnsafe(manifest.bytes);let at=0;
 for(const [i,p] of manifest.parts.entries()){
   const n=Math.min(PART,manifest.bytes-at);
   if(p?.bytes!==n||!/^[a-f0-9]{64}$/.test(p.sha256||''))throw Error('Invalid checkpoint segment descriptor');
   checkedPart(path.join(dir,String(i)+'.part'),n,p.sha256).copy(raw,at);at+=n;
 }
 if(sha(raw)!==manifest.sha256)throw Error('Private checkpoint full digest mismatch');
 return JSON.parse(raw.toString('utf8'));
}
function cleanup(file,keep){
 // The enclosing research lock is the single-writer boundary. Only prune
 // our own hex generation directories AFTER the new manifest was committed.
 // Never remove any unrelated original, source cache or payment ledger.
 if(!enabled(file)||!fs.existsSync(base(file)))return;
 const s=fs.lstatSync(base(file));if(!s.isDirectory()||s.isSymbolicLink())return;
 for(const entry of fs.readdirSync(base(file),{withFileTypes:true}))
   if(entry.isDirectory()&&/^[a-f0-9]{64}$/.test(entry.name)&&entry.name!==keep)
     fs.rmSync(path.join(base(file),entry.name),{recursive:true,force:true});
 if(!fs.readdirSync(base(file)).length)fs.rmdirSync(base(file));
}
module.exports={MAX,PART,marker,enabled,write,read,cleanup};

#!/usr/bin/env node
'use strict';
// Builds the world tiles of Commons file positions from the public database
// dumps (FREE, no API requests):
//   geo_tags.sql.gz  (~0.8 GB): page number + position
//   page.sql.gz      (~7.4 GB): page number + namespace + title
// Only files (namespace 6) on Earth. Memory: typed arrays, ~13 bytes per
// position (about 0.7 GB for the world). The dumps are streamed, not stored.
//
//   node scripts/route-luna-world-commons-geo.cjs build --geo geo_tags.sql.gz|- --page page.sql.gz|- --out DIR
//        [--bbox s,w,n,e] [--dump-date YYYYMMDD]
//   node scripts/route-luna-world-commons-geo.cjs check --dir DIR --box s,w,n,e   (counts in a box)
// "-" reads the (gzip) dump from stdin, e.g. curl ... | node ... --page -
const fs=require('node:fs'),path=require('node:path'),zlib=require('node:zlib'),readline=require('node:readline');
const W=require('./lib/route-luna-world-geo.cjs');
// One SQL tuple "(1,'a\'b',NULL,2.5)" -> ['1',"a'b",null,'2.5'].
function tuple(line){
 let i=line.indexOf('(');if(i<0)return null;i++;
 const out=[];let cur='',quoted=false,inStr=false;
 for(;i<line.length;i++){
  const c=line[i];
  if(inStr){
   if(c==='\\'){const n=line[++i];cur+=n==='n'?'\n':n==='t'?'\t':n==='0'?'\0':n;continue;}
   if(c==="'"){inStr=false;continue;}
   cur+=c;continue;
  }
  if(c==="'"){inStr=true;quoted=true;continue;}
  if(c===','||c===')'){out.push(!quoted&&cur==='NULL'?null:cur);cur='';quoted=false;if(c===')')return out;continue;}
  cur+=c;
 }
 return null;
}
function lines(input){
 const raw=input==='-'?process.stdin:fs.createReadStream(input);
 return readline.createInterface({input:raw.pipe(zlib.createGunzip()),crlfDelay:Infinity});
}
// Column positions from the CREATE TABLE header of the dump.
function columns(header){const cols=[];for(const m of header.matchAll(/^\s+`([a-z_]+)`/gmu))cols.push(m[1]);return cols;}
class Grow{
 constructor(T,n=1<<20){this.T=T;this.a=new T(n);this.n=0;}
 push(v){if(this.n===this.a.length){const b=new this.T(this.a.length*2);b.set(this.a);this.a=b;}this.a[this.n++]=v;}
 view(){return this.a.subarray(0,this.n);}
}
async function readGeo(input,{bbox=null,log=()=>{}}={}){
 const page=new Grow(Uint32Array),lat=new Grow(Float32Array),lon=new Grow(Float32Array),flags=new Grow(Uint8Array);
 const types=['camera','object','landmark','other'];
 let header='',cols=null,seen=0;
 for await(const line of lines(input)){
  if(!cols){header+=line+'\n';if(/^\)\s*ENGINE/u.test(line))cols=columns(header);continue;}
  if(line[0]!=='(')continue;
  const t=tuple(line);if(!t)continue;seen++;
  const r=Object.fromEntries(cols.map((c,i)=>[c,t[i]]));
  if(r.gt_globe!=='earth'||r.gt_lat===null||r.gt_lon===null)continue;
  const a=Number(r.gt_lat),o=Number(r.gt_lon);
  if(!Number.isFinite(a)||!Number.isFinite(o)||Math.abs(a)>90||Math.abs(o)>180)continue;
  if(bbox&&!(a>=bbox[0]&&a<=bbox[2]&&o>=bbox[1]&&o<=bbox[3]))continue;
  const ti=types.indexOf(String(r.gt_type||'').toLowerCase());
  page.push(Number(r.gt_page_id));lat.push(a);lon.push(o);flags.push((r.gt_primary==='1'?1:0)|((ti<0?(r.gt_type?3:7):ti)<<1));
  if(seen%5e6===0)log('geo_tags '+seen+' rows, kept '+page.n);
 }
 if(!cols)throw Error('geo_tags dump without CREATE TABLE header');
 const p=page.view(),order=new Uint32Array(p.length);for(let i=0;i<order.length;i++)order[i]=i;
 order.sort((x,y)=>p[x]-p[y]);
 return {page:p,lat:lat.view(),lon:lon.view(),flags:flags.view(),order,seen,types};
}
// First sorted position of a page number, or -1.
function find(geo,id){
 let lo=0,hi=geo.order.length;
 while(lo<hi){const m=(lo+hi)>>>1;if(geo.page[geo.order[m]]<id)lo=m+1;else hi=m;}
 return lo<geo.order.length&&geo.page[geo.order[lo]]===id?lo:-1;
}
async function build({geo:geoIn,page:pageIn,out,bbox=null,dumpDate=null,log=()=>{}}){
 const geo=await readGeo(geoIn,{bbox,log});log('positions kept: '+geo.order.length);
 fs.mkdirSync(out,{recursive:true});
 const streams=new Map(),counts={};
 const write=(tile,row)=>{let s=streams.get(tile);if(!s){s=zlib.createGzip({level:9});s.pipe(fs.createWriteStream(path.join(out,W.fileName(tile))));streams.set(tile,s);}
  if(!s.write(row))return new Promise(r=>s.once('drain',r));return null;};
 let header='',cols=null,files=0,matched=0,seen=0;
 for await(const line of lines(pageIn)){
  if(!cols){header+=line+'\n';if(/^\)\s*ENGINE/u.test(line))cols=columns(header);continue;}
  if(line[0]!=='(')continue;
  // Fast path: only namespace 6 rows matter; "(id,6," prefix.
  const c1=line.indexOf(','),c2=line.indexOf(',',c1+1);
  seen++;if(seen%2e7===0)log('page '+seen+' rows, files with position '+matched);
  if(line.slice(c1+1,c2)!=='6')continue;
  const id=Number(line.slice(1,c1));files++;
  const at=find(geo,id);if(at<0)continue;
  const t=tuple(line);const r=Object.fromEntries(cols.map((c,i)=>[c,t[i]]));
  if(r.page_namespace!=='6'||r.page_is_redirect==='1')continue;
  for(let m=at;m<geo.order.length&&geo.page[geo.order[m]]===id;m++){
   const i=geo.order[m],a=+geo.lat[i].toFixed(6),o=+geo.lon[i].toFixed(6),f=geo.flags[i],ti=f>>1;
   const tile=W.superTile(a,o);counts[tile]=(counts[tile]||0)+1;matched++;
   const wait=write(tile,a+'\t'+o+'\t'+(f&1)+'\t'+(ti<4?geo.types[ti]:'')+'\t'+id+'\t'+r.page_title+'\n');if(wait)await wait;
  }
 }
 if(!cols)throw Error('page dump without CREATE TABLE header');
 await Promise.all([...streams.values()].map(s=>new Promise(r=>{s.on('finish',r);s.end();})));
 await new Promise(r=>setTimeout(r,50));
 const manifest={schema:1,kind:'luna_world_commons_geo',dump_date:dumpDate,built_at:new Date().toISOString(),bbox,super_tile_deg:W.SUPER,
  geo_rows:geo.seen,positions_kept:geo.order.length,file_pages:files,positions_written:matched,tiles:counts,
  source:'Wikimedia Commons database dumps geo_tags + page (CC0 metadata)',format:'lat\\tlon\\tprimary\\ttype\\tpage_id\\ttitle'};
 fs.writeFileSync(path.join(out,'world-geo-manifest.json'),JSON.stringify(manifest,null,1)+'\n');
 return manifest;
}
// Probe: compare tiles with the live Commons geosearch in random small cells
// (radius 1 km, below the 500-hit limit). The dump is some days older than
// the live index: files added since are only live, deleted ones only in tiles.
async function compare({dir,boxes,cells=30,seed=1,fetchImpl=fetch,contact=process.env.ROUTE_WIKIMEDIA_CONTACT||'',log=()=>{}}){
 let x=seed>>>0;const rnd=()=>((x=(x*1664525+1013904223)>>>0)/2**32);
 const ua='luna-photo-atlas-world-probe/1.0'+(contact?' ('+contact+')':'');
 const out={cells:[],live_total:0,tile_total:0,both:0,only_live:0,only_tiles:0,errors:0};
 for(let c=0;c<cells;c++){
  const b=boxes[Math.floor(rnd()*boxes.length)],lat=b[0]+rnd()*(b[2]-b[0]),lon=b[1]+rnd()*(b[3]-b[1]),r=1000,d=r/111320;
  const u='https://commons.wikimedia.org/w/api.php?action=query&list=geosearch&format=json&formatversion=2&gsnamespace=6&gsprimary=all&gslimit=500&gsradius='+r+'&gscoord='+lat.toFixed(5)+'|'+lon.toFixed(5);
  let live;
  try{const res=await fetchImpl(u,{headers:{'user-agent':ua}});if(!res.ok)throw Error('HTTP '+res.status);live=(await res.json())?.query?.geosearch||[];}
  catch(e){out.errors++;log('cell '+c+': '+e.message);await new Promise(r=>setTimeout(r,2000));continue;}
  if(live.length>=500){log('cell '+c+' saturated, skipped');continue;}
  const dist=(a,o)=>{const dy=(a-lat)*111320,dx=(o-lon)*111320*Math.cos(lat*Math.PI/180);return Math.hypot(dx,dy);};
  const tiles=W.geoRows(dir,[[lat-d*1.01,lon-d*1.01/Math.cos(lat*Math.PI/180),lat+d*1.01,lon+d*1.01/Math.cos(lat*Math.PI/180)]]).rows.filter(t=>dist(t.lat,t.lon)<=r*0.98);
  const L=new Set(live.filter(t=>t.dist<=r*0.98).map(t=>t.title)),T=new Set(tiles.map(t=>t.title));
  const both=[...L].filter(t=>T.has(t)).length;
  out.cells.push({lat:+lat.toFixed(4),lon:+lon.toFixed(4),live:L.size,tiles:T.size,both,only_live:[...L].filter(t=>!T.has(t)).slice(0,3),only_tiles:[...T].filter(t=>!L.has(t)).slice(0,3)});
  out.live_total+=L.size;out.tile_total+=T.size;out.both+=both;out.only_live+=L.size-both;out.only_tiles+=T.size-both;
  await new Promise(r=>setTimeout(r,1000));
 }
 out.coverage_of_live=out.live_total?+(out.both/out.live_total).toFixed(4):null;
 return out;
}
function arg(a,f,d=null){const i=a.indexOf(f);return i<0?d:a[i+1];}
const box=t=>{const b=String(t).split(',').map(Number);if(b.length!==4||b.some(x=>!Number.isFinite(x)))throw Error('Box: s,w,n,e');return b;};
async function main(args){
 const [cmd]=args;
 if(cmd==='build'){
  const m=await build({geo:arg(args,'--geo'),page:arg(args,'--page'),out:arg(args,'--out'),bbox:arg(args,'--bbox')?box(arg(args,'--bbox')):null,
   dumpDate:arg(args,'--dump-date'),log:x=>console.error(x)});
  console.log(JSON.stringify({positions_written:m.positions_written,tiles:Object.keys(m.tiles).length}));return;
 }
 if(cmd==='check'){
  const r=W.geoRows(arg(args,'--dir'),[box(arg(args,'--box'))]);
  console.log(JSON.stringify({rows:r.rows.length,primary:r.rows.filter(x=>x.primary).length,missing_tiles:r.missing_tiles}));return;
 }
 if(cmd==='compare'){
  const boxes=String(arg(args,'--boxes')).split(';').filter(Boolean).map(box);
  const r=await compare({dir:arg(args,'--dir'),boxes,cells:Number(arg(args,'--cells','30')),log:x=>console.error(x)});
  if(arg(args,'--out'))fs.writeFileSync(arg(args,'--out'),JSON.stringify(r,null,1)+'\n');
  console.log(JSON.stringify({cells:r.cells.length,live:r.live_total,tiles:r.tile_total,both:r.both,coverage_of_live:r.coverage_of_live,errors:r.errors}));return;
 }
 throw Error('Usage: build --geo FILE|- --page FILE|- --out DIR [--bbox s,w,n,e] | check --dir DIR --box s,w,n,e');
}
if(require.main===module)main(process.argv.slice(2)).catch(e=>{console.error(e.stack||e.message);process.exit(1);});
module.exports={tuple,columns,readGeo,build,compare};

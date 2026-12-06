#!/usr/bin/env node
'use strict';
// Builds the world tiles of Commons category contents (FREE, no API request)
// from the public Commons database dumps, see lib/route-luna-world-cats.cjs.
//   linktarget    (~2.2 GB): category number -> category name
//   page          (~7.4 GB): page number -> namespace + name
//   geo_tags      (~0.8 GB): page number -> position
//   categorylinks (~12.5 GB): page number -> category number + type
// Step 1 (this script, streaming): each dump -> a small TSV with only the
// needed columns. Step 2 (route-luna-world-commons-cats.py, DuckDB on disk):
// join, placement in super tiles, member lists, one gzip TSV per tile.
//
//   gzip -dc commonswiki-...-linktarget.sql.gz | node scripts/route-luna-world-commons-cats.cjs convert --table linktarget --out lt.tsv
//   (tables: linktarget, page, geo_tags, categorylinks)
//   node scripts/route-luna-world-commons-cats.cjs check --dir DIR --box s,w,n,e --category NAME   (entry of one category)
//   node scripts/route-luna-world-commons-cats.cjs compare --dir DIR --box s,w,n,e --sample N --out compare.json
//        (live API categorymembers vs tiles for N stored categories)
const fs=require('node:fs'),readline=require('node:readline');
const G=require('./route-luna-world-commons-geo.cjs'),W=require('./lib/route-luna-world-geo.cjs'),C=require('./lib/route-luna-world-cats.cjs');
const TYPES={subcat:'S',file:'F'};
// Last three fields of a categorylinks row "(from,'sortkey',...,'type',coll,target)," -
// parsed from the end, so escapes inside the sort key never matter.
function clTail(line){
 let e=line.length-1;while(e>0&&line[e]!==')')e--;
 const c3=line.lastIndexOf(',',e-1),c2=line.lastIndexOf(',',c3-1),c1=line.lastIndexOf(',',c2-1);
 return {type:line.slice(c1+2,c2-1),target:line.slice(c3+1,e)};
}
const clean=s=>String(s).replace(/[\t\n\r]/gu,' ');
// One dump (uncompressed SQL lines) -> TSV rows.
async function convert({table,input,output,log=()=>{}}){
 let header='',cols=null,seen=0,kept=0;const ix={};
 const rows=[];let buffered=0;
 const flush=()=>{if(rows.length){output.write(rows.join(''));rows.length=0;buffered=0;}};
 const emit=r=>{rows.push(r);kept++;if(++buffered>=20000)flush();};
 for await(const line of input){
  if(!cols){header+=line+'\n';if(/^\)\s*ENGINE/u.test(line)){cols=G.columns(header);cols.forEach((c,i)=>{ix[c]=i;});}continue;}
  if(line[0]!=='(')continue;
  seen++;if(seen%5e7===0)log(table+' '+seen+' rows, kept '+kept);
  if(table==='categorylinks'){
   const {type,target}=clTail(line),k=TYPES[type];if(!k)continue;
   const from=line.slice(1,line.indexOf(','));
   // cl_sortkey is binary (collation key): the input must be read as latin1 so
   // every byte survives (main() does that for categorylinks).
   if(k==='S'){const t=G.tuple(line);emit(from+'\t'+target+'\tS\t'+Buffer.from(t[ix.cl_sortkey],'latin1').toString('hex')+'\n');}
   else emit(from+'\t'+target+'\tF\t\n');
   continue;
  }
  if(table==='page'){
   const c1=line.indexOf(','),c2=line.indexOf(',',c1+1),ns=line.slice(c1+1,c2);
   if(ns!=='6'&&ns!=='14')continue;
   const t=G.tuple(line);if(!t)continue;
   emit(t[ix.page_id]+'\t'+ns+'\t'+clean(t[ix.page_title])+'\n');continue;
  }
  if(table==='linktarget'){
   const c1=line.indexOf(','),c2=line.indexOf(',',c1+1);
   if(line.slice(c1+1,c2)!=='14')continue;
   const t=G.tuple(line);if(!t)continue;
   emit(t[ix.lt_id]+'\t'+clean(t[ix.lt_title])+'\n');continue;
  }
  if(table==='geo_tags'){
   const t=G.tuple(line);if(!t)continue;
   if(t[ix.gt_globe]!=='earth'||t[ix.gt_lat]===null||t[ix.gt_lon]===null)continue;
   const a=Number(t[ix.gt_lat]),o=Number(t[ix.gt_lon]);
   if(!Number.isFinite(a)||!Number.isFinite(o)||Math.abs(a)>90||Math.abs(o)>180)continue;
   emit(t[ix.gt_page_id]+'\t'+W.superTile(a,o)+'\n');continue;
  }
  throw Error('unknown table '+table);
 }
 flush();
 if(!cols)throw Error(table+' dump without CREATE TABLE header');
 await new Promise(r=>output.end(r));
 return {table,rows:seen,kept};
}
// Live comparison: API categorymembers (file|subcat, limit 500) vs tiles.
async function compare({dir,boxes,sample=200,fetchImpl=(...a)=>fetch(...a),sleep=ms=>new Promise(r=>setTimeout(r,ms)),log=()=>{}}){
 const zlib=require('node:zlib'),path=require('node:path'),names=[];
 for(const t of W.tilesFor(boxes)){
  const f=path.join(dir,C.fileName(t));if(!fs.existsSync(f))continue;
  const rl=readline.createInterface({input:fs.createReadStream(f).pipe(zlib.createGunzip()),crlfDelay:Infinity});
  const seen=new Set();let n=0;
  for await(const line of rl){const c=line.slice(0,line.indexOf('\t'));if(!seen.has(c)){seen.add(c);n++;if(n%Math.max(1,Math.floor(2e4/sample))===0&&names.length<sample)names.push(c);if(seen.size>4e5)break;}}
 }
 const {entries}=await C.lookup(dir,boxes,names);
 const out={sample:names.length,large:0,exact:0,differs:0,only_api_files:0,only_tile_files:0,api_files:0,examples:[]};
 const ua='RouteLunaPhotoAtlas/1.0 ('+(process.env.ROUTE_WIKIMEDIA_CONTACT||'https://github.com')+')';
 for(const name of names){
  const mine=C.members(entries,name);if(!mine){out.large++;continue;}
  const u=new URL('https://commons.wikimedia.org/w/api.php');
  for(const [k,v] of Object.entries({action:'query',format:'json',formatversion:'2',list:'categorymembers',cmtitle:'Category:'+name.replace(/_/gu,' '),cmtype:'file|subcat',cmlimit:'500'}))u.searchParams.set(k,v);
  let api=null;
  for(let i=0;i<4&&!api;i++){try{const r=await fetchImpl(u,{headers:{'User-Agent':ua,'Api-User-Agent':ua}});if(r.ok)api=(await r.json())?.query?.categorymembers||[];else await sleep(5000*(i+1));}catch{await sleep(5000*(i+1));}}
  if(!api)continue;
  const a=new Set(api.filter(m=>m.ns===6).map(m=>m.title)),b=new Set(mine.filter(m=>m.ns===6).map(m=>m.title));
  const onlyA=[...a].filter(x=>!b.has(x)),onlyB=[...b].filter(x=>!a.has(x));
  out.api_files+=a.size;out.only_api_files+=onlyA.length;out.only_tile_files+=onlyB.length;
  if(!onlyA.length&&!onlyB.length)out.exact++;else{out.differs++;if(out.examples.length<20)out.examples.push({category:name,only_api:onlyA.slice(0,3),only_tiles:onlyB.slice(0,3)});}
  await sleep(300);
 }
 out.file_coverage_of_api=out.api_files?Math.round((1-out.only_api_files/out.api_files)*1e4)/1e4:null;
 log(JSON.stringify(out));
 return out;
}
function args(argv){const o={};for(let i=0;i<argv.length;i++){if(argv[i].startsWith('--'))o[argv[i].slice(2)]=argv[i+1]?.startsWith('--')||argv[i+1]===undefined?true:argv[++i];}return o;}
const box=s=>String(s).split(';').map(b=>b.split(',').map(Number));
async function main(argv){
 const [cmd,...rest]=argv,o=args(rest),log=m=>console.error('['+new Date().toISOString().slice(11,19)+'] '+m);
 if(cmd==='convert'){
  const raw=o.in&&o.in!=='-'?fs.createReadStream(o.in):process.stdin;
  raw.setEncoding(o.table==='categorylinks'?'latin1':'utf8');  // binary sort keys, numbers only otherwise
  const input=readline.createInterface({input:raw,crlfDelay:Infinity});
  const r=await convert({table:o.table,input,output:fs.createWriteStream(o.out),log});console.log(JSON.stringify(r));return;
 }
 if(cmd==='check'){
  const {entries,missing_tiles}=await C.lookup(o.dir,box(o.box),[o.category]);
  const e=entries.get(C.key(o.category));
  console.log(JSON.stringify({missing_tiles,found:!!e,large:e?.large||false,subcats:e?.subcats.length||0,files:e?.files.length||0,first:(e?.files||[]).slice(0,5)}));return;
 }
 if(cmd==='compare'){
  const r=await compare({dir:o.dir,boxes:box(o.box),sample:Number(o.sample||200),log});
  if(o.out)fs.writeFileSync(o.out,JSON.stringify(r,null,1)+'\n');console.log(JSON.stringify(r));return;
 }
 throw Error('usage: convert --table T --out F | check --dir D --box s,w,n,e --category C | compare --dir D --box s,w,n,e [--sample N] [--out F]');
}
if(require.main===module)main(process.argv.slice(2)).catch(e=>{console.error(e.stack||e);process.exit(1);});
module.exports={clTail,convert,compare};

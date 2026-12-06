'use strict';
// World tiles of Wikimedia Commons category contents (FREE, public data).
// Built from the Commons dumps categorylinks + linktarget + page + geo_tags,
// see scripts/route-luna-world-commons-cats.cjs. A category is stored in every
// 10 x 10 degree super tile where it has its own coordinates or a geotagged
// file; its direct subcategories are stored there too (the atlas reads one
// level of subcategories). One gzip TSV per tile:
//   category \t kind \t member \t rank   (titles with underscores, no namespace;
//   rank = position of a subcategory in the API answer; lines are unordered)
// kind: S subcategory, F file, E category without file/subcategory members,
//       L more than LIMIT members (the API answer would be cut: ask the API).
// Members are exactly what the API "categorymembers" returns for a category
// with at most LIMIT file + subcategory members; subcategories in sort-key
// order. Anything not in the tiles (or L) falls back to the API, so the atlas
// never gets fewer photos than with the API.
const fs=require('node:fs'),path=require('node:path'),zlib=require('node:zlib'),readline=require('node:readline');
const W=require('./route-luna-world-geo.cjs');
const LIMIT=500;
function fileName(tile){return 'world-cats-'+tile+'.tsv.gz';}
// "Category:Lipa noi beach" | "Lipa_noi_beach" -> "Lipa_noi_beach" (first letter upper case like MediaWiki).
function key(name){
 const t=String(name||'').replace(/^category:/iu,'').replace(/ /gu,'_').replace(/^_+|_+$/gu,'');
 return t?t[0].toUpperCase()+t.slice(1):'';
}
const asTitle=(ns,t)=>ns+':'+t.replace(/_/gu,' ');
// Reads the entries of the wanted categories from the tiles of the boxes.
// Returns {entries:Map(key -> {large, subcats:[Category:..], files:[File:..]}), missing_tiles, exact_order}.
// exact_order: the subcategory ranks come from the raw sort-key bytes (manifest
// sortkey_bytes). Tiles built before that read the binary sort keys as UTF-8,
// so their subcategory order is not reliable.
function exactOrder(dir){
 try{return JSON.parse(fs.readFileSync(path.join(dir,'world-cats-manifest.json'),'utf8')).sortkey_bytes===true;}catch{return false;}
}
async function lookup(dir,boxes,names){
 const want=new Set([...names].map(key).filter(Boolean)),entries=new Map(),missing=[];
 for(const t of W.tilesFor(boxes)){
  const file=path.join(dir,fileName(t));
  if(!fs.existsSync(file)){missing.push(t);continue;}
  const rl=readline.createInterface({input:fs.createReadStream(file).pipe(zlib.createGunzip()),crlfDelay:Infinity});
  const local=new Map();
  for await(const line of rl){
   const a=line.indexOf('\t');if(a<0)continue;
   const cat=line.slice(0,a);if(!want.has(cat))continue;
   const [,kind,member='',rank='']=line.split('\t');
   let e=local.get(cat);if(!e){e={large:false,subcats:[],files:[],_ranks:[]};local.set(cat,e);}
   if(kind==='L')e.large=true;else if(kind==='S'){e.subcats.push(asTitle('Category',member));e._ranks.push(Number(rank)||0);}else if(kind==='F')e.files.push(asTitle('File',member));
  }
  for(const e of local.values()){
   const order=e.subcats.map((t,i)=>[e._ranks[i],t]).sort((x,y)=>x[0]-y[0]);e.subcats=order.map(x=>x[1]);
   e.files.sort();delete e._ranks;
  }
  // The same category in two tiles carries the same members: first tile wins.
  for(const [k,e] of local)if(!entries.has(k))entries.set(k,e);
 }
 return {entries,missing_tiles:missing,exact_order:exactOrder(dir)};
}
// The API answer for a category from the tiles, or null (ask the API).
// type 'file|subcat' (subcategories first, like the API) or 'file'.
function members(entries,name,type='file|subcat'){
 const e=entries?.get(key(name));
 if(!e||e.large)return null;
 const subs=type==='file'?[]:e.subcats.map(title=>({ns:14,title}));
 return [...subs,...e.files.map(title=>({ns:6,title}))];
}
module.exports={LIMIT,fileName,key,lookup,members};

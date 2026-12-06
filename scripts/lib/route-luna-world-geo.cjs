'use strict';
// World tiles of Wikimedia Commons file positions (FREE, public data).
// Built from the Commons database dumps geo_tags (positions by page number)
// and page (page number -> file name), see scripts/route-luna-world-commons-geo.cjs.
// Super tiles of 10 x 10 degrees, one gzip TSV per tile:
//   lat \t lon \t primary(1|0) \t type \t page_id \t title (underscores, no "File:")
// geoRows() returns the same rows as the atlas geosearch (geoScan) so the
// atlas can read tiles instead of thousands of API requests.
const fs=require('node:fs'),path=require('node:path'),zlib=require('node:zlib');
const SUPER=10;
function superTile(lat,lon){
 const a=Math.floor(Math.min(89.999999,Math.max(-90,lat))/SUPER)*SUPER,o=Math.floor(Math.min(179.999999,Math.max(-180,lon))/SUPER)*SUPER;
 return (a<0?'s'+(-a):'n'+a)+'_'+(o<0?'w'+(-o):'e'+o);
}
function fileName(tile){return 'world-geo-'+tile+'.tsv.gz';}
// Super tiles touched by boxes [s,w,n,e].
function tilesFor(boxes){
 const out=new Set();
 for(const [s,w,n,e] of boxes)for(let a=Math.floor(s/SUPER)*SUPER;a<n;a+=SUPER)for(let o=Math.floor(w/SUPER)*SUPER;o<e;o+=SUPER)out.add(superTile(a,o));
 return [...out].sort();
}
function parseLine(line){
 const f=line.split('\t');if(f.length<6)return null;
 const lat=Number(f[0]),lon=Number(f[1]),page=Number(f[4]);
 if(!Number.isFinite(lat)||!Number.isFinite(lon)||!Number.isInteger(page)||!f[5])return null;
 return {lat,lon,primary:f[2]==='1',type:f[3]||null,page_id:page,title:f[5]};
}
const inBox=(lat,lon,[s,w,n,e])=>lat>=s&&lat<=n&&lon>=w&&lon<=e;
// Same shape as geoScan rows: {title:'File:...', lat, lon, pageid, primary}.
function geoRows(dir,boxes){
 const found=new Map(),missing=[];
 for(const t of tilesFor(boxes)){
  const file=path.join(dir,fileName(t));
  if(!fs.existsSync(file)){missing.push(t);continue;}
  for(const line of zlib.gunzipSync(fs.readFileSync(file)).toString('utf8').split('\n')){
   const r=line&&parseLine(line);if(!r||!boxes.some(b=>inBox(r.lat,r.lon,b)))continue;
   const title='File:'+r.title.replace(/_/gu,' '),key=title+'|'+(r.primary?'p':'s');
   if(!found.has(key))found.set(key,{title,lat:r.lat,lon:r.lon,pageid:r.page_id,primary:r.primary});
  }
 }
 return {rows:[...found.values()],missing_tiles:missing};
}
module.exports={SUPER,superTile,fileName,tilesFor,parseLine,geoRows};

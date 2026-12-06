#!/usr/bin/env node
'use strict';
// World tiles of Commons category contents: offline check with tiny synthetic
// dumps in the real dump format (no network). Needs python3 with duckdb.
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),readline=require('node:readline'),{Readable}=require('node:stream');
const {execFileSync}=require('node:child_process');
const K=require('./route-luna-world-commons-cats.cjs'),C=require('./lib/route-luna-world-cats.cjs');
assert.deepEqual(K.clTail("(5,'A,B\\'),C','2026-01-01 00:00:00','','file',1,77),"),{type:'file',target:'77'},'sort key with comma, quote and bracket');
assert.deepEqual(K.clTail("(5,'X','2026-01-01 00:00:00','','subcat',1,12345678901);"),{type:'subcat',target:'12345678901'});
assert.equal(C.key('Category:lipa Noi beach'),'Lipa_Noi_beach');assert.equal(C.key('Lipa_Noi_beach'),'Lipa_Noi_beach');
const head=(t,cols)=>'CREATE TABLE `'+t+'` (\n'+cols.map(c=>'  `'+c+'` int,').join('\n')+'\n  PRIMARY KEY (`x`)\n) ENGINE=InnoDB;\nINSERT INTO `'+t+'` VALUES\n';
const dumps={
 linktarget:head('linktarget',['lt_id','lt_namespace','lt_title'])+["(1,14,'Lipa_Noi_Beach'),","(2,14,'Lipa_Noi_Beach_at_night'),","(3,14,'Huge_category'),","(4,14,'Empty_place'),",
  "(5,0,'Not_a_category'),","(6,14,'Far_away'),","(7,14,'Night_subcat_b'),","(8,14,'Ungeotagged');"].join('\n'),
 page:head('page',['page_id','page_namespace','page_title','page_is_redirect'])+["(100,6,'Lipa_noi_1.jpg',0),","(101,6,'Lipa_noi_2.jpg',0),","(102,6,'Night_shore.jpg',0),",
  "(200,14,'Lipa_Noi_Beach',0),","(201,14,'Lipa_Noi_Beach_at_night',0),","(202,14,'Huge_category',0),","(203,14,'Empty_place',0),","(204,14,'Far_away',0),","(205,14,'Night_subcat_b',0),",
  "(206,14,'Ungeotagged',0),","(300,0,'Article',0),","(400,6,'Far_1.jpg',0);"].join('\n'),
 geo_tags:head('geo_tags',['gt_id','gt_page_id','gt_globe','gt_primary','gt_lat','gt_lon'])+["(1,100,'earth',1,9.52,99.93),","(2,203,'earth',1,9.50,99.95),","(3,400,'earth',1,48.1,11.5),",
  "(4,206,'moon',1,9.5,99.9);"].join('\n'),
 categorylinks:head('categorylinks',['cl_from','cl_sortkey','cl_timestamp','cl_sortkey_prefix','cl_type','cl_collation_id','cl_target_id'])+[
  "(100,'LIPA NOI 1','2026-01-01 00:00:00','','file',1,1),","(101,'LIPA, \\'NOI\\' 2)','2026-01-01 00:00:00','','file',1,1),",
  "(205,'\u00e5','2026-01-01 00:00:00','','subcat',1,1),","(201,'\u00e0A','2026-01-01 00:00:00','','subcat',1,1),",
  "(300,'ARTICLE','2026-01-01 00:00:00','','page',1,1),","(102,'NIGHT','2026-01-01 00:00:00','','file',1,2),",
  ...Array.from({length:501},(_,i)=>"("+(100+(i%2))+",'H"+i+"','2026-01-01 00:00:00','','file',1,3),"),"(100,'H','2026-01-01 00:00:00','','file',1,3),",
  "(400,'FAR','2026-01-01 00:00:00','','file',1,6),","(102,'U','2026-01-01 00:00:00','','file',1,8);"].join('\n')
};
const files={linktarget:'lt.tsv',page:'page.tsv',geo_tags:'geo.tsv',categorylinks:'cl.tsv'};
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'luna-world-cats-'));
(async()=>{
 try{
  for(const [table,sql] of Object.entries(dumps)){
   // Like main(): categorylinks as latin1 (binary sort keys), the rest as UTF-8.
   const enc=table==='categorylinks'?'latin1':'utf8',raw=Readable.from([Buffer.from(sql+'\n',enc)]);raw.setEncoding(enc);
   const input=readline.createInterface({input:raw,crlfDelay:Infinity});
   await K.convert({table,input,output:fs.createWriteStream(path.join(tmp,files[table]))});
  }
  assert.equal(fs.readFileSync(path.join(tmp,'lt.tsv'),'utf8').split('\n').filter(Boolean).length,7,'categories only');
  assert(!/Article/.test(fs.readFileSync(path.join(tmp,'page.tsv'),'utf8')),'files and categories only');
  const out=path.join(tmp,'out');
  execFileSync('python3',['-I',path.join(__dirname,'route-luna-world-commons-cats.py'),'--work',tmp,'--out',out,'--memory','1GB','--dump-date','20261001'],{stdio:['ignore','pipe','inherit']});
  const m=JSON.parse(fs.readFileSync(path.join(out,'world-cats-manifest.json'),'utf8'));
  assert.deepEqual(Object.keys(m.tiles).sort(),['n0_e90','n40_e10']);
  assert.equal(m.sortkey_bytes,true,'sort keys from the raw bytes');
  const box=[[9.4,99.9,9.6,100.0]];
  const {entries,missing_tiles}=await C.lookup(out,box,['Category:Lipa Noi Beach','Lipa Noi Beach at night','Night subcat b','Huge category','Empty place','Far away','Ungeotagged']);
  assert.deepEqual(missing_tiles,[]);assert.equal((await C.lookup(out,box,[])).exact_order,true);
  // Placed by a geotagged file: subcategories (sort key order) first, then files; no gallery pages.
  assert.deepEqual(C.members(entries,'Lipa Noi Beach').map(x=>x.title),['Category:Lipa Noi Beach at night','Category:Night subcat b','File:Lipa noi 1.jpg','File:Lipa noi 2.jpg']);
  assert.deepEqual(C.members(entries,'Lipa Noi Beach','file').map(x=>x.title),['File:Lipa noi 1.jpg','File:Lipa noi 2.jpg']);
  // A subcategory travels with its placed parent (the atlas reads one level).
  assert.deepEqual(C.members(entries,'Category:Lipa Noi Beach at night','file').map(x=>x.title),['File:Night shore.jpg']);
  assert.deepEqual(C.members(entries,'Night subcat b'),[],'subcategory without members: empty answer');
  // More than 500 members: the API answer would be cut -> ask the API.
  assert.equal(entries.get('Huge_category').large,true);assert.equal(C.members(entries,'Huge category'),null);
  // Own coordinates without members: an empty answer, no API request.
  assert.deepEqual(C.members(entries,'Empty place'),[]);
  // Elsewhere or never placed (moon coordinates): not here -> ask the API.
  assert.equal(C.members(entries,'Far away'),null);assert.equal(C.members(entries,'Ungeotagged'),null);
  assert.deepEqual((await C.lookup(out,[[48,11,48.2,11.6]],['Far away'])).entries.get('Far_away').files,['File:Far 1.jpg']);
  assert.deepEqual((await C.lookup(out,[[-40,-80,-39,-79]],['X'])).missing_tiles,['s40_w80']);
  console.log('PASS world Commons category tiles: dump rows (sort keys with commas/quotes), categories/files only, placement by own coordinates or geotagged file, subcategories travel with the parent, API order (subcategories by binary sort key first), >500 members -> API, empty categories, missing -> API');
 }finally{fs.rmSync(tmp,{recursive:true,force:true});}
})().catch(e=>{console.error(e.stack||e);process.exitCode=1;});

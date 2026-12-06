#!/usr/bin/env node
'use strict';
// World tiles of Commons file positions: offline check with tiny synthetic
// dumps in the real dump format (no network).
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),zlib=require('node:zlib');
const G=require('./route-luna-world-commons-geo.cjs'),W=require('./lib/route-luna-world-geo.cjs');
assert.deepEqual(G.tuple("(5,6,'It\\'s_a_\\\\_test.jpg',0,NULL,1.5),"),['5','6',"It's_a_\\_test.jpg",'0',null,'1.5']);
assert.deepEqual(G.tuple("(1,'NULL',NULL);"),['1','NULL',null],'quoted NULL stays text');
assert.equal(W.superTile(47.6,9.4),'n40_e0');assert.equal(W.superTile(-0.1,-0.1),'s10_w10');assert.equal(W.superTile(9.5,100),'n0_e100');
assert.deepEqual(W.tilesFor([[47,8,48,11]]),['n40_e0','n40_e10']);
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'luna-world-geo-'));
const geoHead="CREATE TABLE `geo_tags` (\n  `gt_id` int,\n  `gt_page_id` int,\n  `gt_globe` varbinary(32),\n  `gt_primary` tinyint,\n  `gt_lat` decimal,\n  `gt_lon` decimal,\n  `gt_dim` int,\n  `gt_type` varbinary(32),\n  `gt_name` varbinary(255),\n  `gt_country` binary(2),\n  `gt_region` varbinary(3),\n  `gt_lat_int` smallint,\n  `gt_lon_int` smallint,\n  PRIMARY KEY (`gt_id`)\n) ENGINE=InnoDB;\nINSERT INTO `geo_tags` VALUES\n";
const geoRows=["(1,30,'earth',1,47.66000000,9.17500000,NULL,'camera',NULL,'DE',NULL,47,9),","(2,30,'earth',0,47.66100000,9.17600000,NULL,'landmark',NULL,NULL,NULL,47,9),",
 "(3,10,'earth',1,9.53000000,100.06000000,NULL,'camera',NULL,'TH',NULL,9,100),","(4,20,'moon',1,1.0,1.0,NULL,NULL,NULL,NULL,NULL,1,1),",
 "(5,40,'earth',1,47.70000000,9.20000000,NULL,NULL,NULL,NULL,NULL,47,9),","(6,50,'earth',1,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL),","(7,60,'earth',1,47.71,9.21,NULL,NULL,NULL,NULL,NULL,47,9);"];
const pageHead="CREATE TABLE `page` (\n  `page_id` int,\n  `page_namespace` int,\n  `page_title` varbinary(255),\n  `page_is_redirect` tinyint,\n  `page_is_new` tinyint,\n  `page_random` double,\n  `page_touched` binary(14),\n  `page_links_updated` binary(14),\n  `page_latest` int,\n  `page_len` int,\n  `page_content_model` varbinary(32),\n  `page_lang` varbinary(35),\n  PRIMARY KEY (`page_id`)\n) ENGINE=InnoDB;\nINSERT INTO `page` VALUES\n";
const pageRows=["(10,6,'Chaweng_Beach,_Koh_Samui.jpg',0,0,0.1,'20261124020015','20261124132725',1,10,'wikitext',NULL),","(20,6,'Moon.jpg',0,0,0.1,'2','2',1,10,'wikitext',NULL),",
 "(30,6,'Konstanz_Imperia_(2).jpg',0,0,0.1,'2','2',1,10,'wikitext',NULL),","(40,0,'Konstanz',0,0,0.1,'2','2',1,10,'wikitext',NULL),","(60,6,'Old_name.jpg',1,0,0.1,'2','2',1,10,'wikitext',NULL);"];
fs.writeFileSync(path.join(tmp,'geo.sql.gz'),zlib.gzipSync(geoHead+geoRows.join('\n')+'\n'));
fs.writeFileSync(path.join(tmp,'page.sql.gz'),zlib.gzipSync(pageHead+pageRows.join('\n')+'\n'));
(async()=>{
 try{
  const out=path.join(tmp,'tiles');
  const m=await G.build({geo:path.join(tmp,'geo.sql.gz'),page:path.join(tmp,'page.sql.gz'),out,dumpDate:'20261124'});
  assert.equal(m.geo_rows,7);assert.equal(m.positions_kept,5,'moon and empty positions dropped');
  assert.equal(m.positions_written,3,'only files (namespace 6), no redirects');
  assert.deepEqual(m.tiles,{n40_e0:2,n0_e100:1});
  const r=W.geoRows(out,[[47.5,9,47.8,9.3]]);
  assert.deepEqual(r.rows.map(x=>[x.title,x.primary]).sort(),[['File:Konstanz Imperia (2).jpg',false],['File:Konstanz Imperia (2).jpg',true]],'same shape as the atlas geosearch');
  assert.equal(r.rows[0].pageid,30);
  assert.equal(W.geoRows(out,[[9,100,10,101]]).rows[0].title,'File:Chaweng Beach, Koh Samui.jpg');
  assert.deepEqual(W.geoRows(out,[[50,-80,51,-79]]).missing_tiles,['n50_w80']);
  const bb=await G.build({geo:path.join(tmp,'geo.sql.gz'),page:path.join(tmp,'page.sql.gz'),out:path.join(tmp,'bb'),bbox:[47,5,55,15]});
  assert.deepEqual(bb.tiles,{n40_e0:2},'bounding box for a country probe');
  // Live comparison with a mocked geosearch.
  const fetchImpl=async()=>new Response(JSON.stringify({query:{geosearch:[{title:'File:Konstanz Imperia (2).jpg',dist:10},{title:'File:New upload.jpg',dist:20}]}}));
  const cmp=await G.compare({dir:out,boxes:[[47.6599,9.1749,47.6601,9.1751]],cells:1,fetchImpl});
  assert.equal(cmp.live_total,2);assert.equal(cmp.both,1);assert.equal(cmp.only_live,1);assert.equal(cmp.coverage_of_live,0.5);
  console.log('PASS world Commons geo tiles: dump parsing (quotes, NULL, escapes), files only, no redirects/moon, 10-degree tiles, atlas geosearch row shape, country box, live comparison (mocked)');
 }finally{fs.rmSync(tmp,{recursive:true,force:true});}
})().catch(e=>{console.error(e.stack||e);process.exitCode=1;});

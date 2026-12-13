#!/usr/bin/env node
'use strict';
// Offline check of the L43 country-order build: every destination box is cut
// into cells of at most 12 km, part names are safe for artifacts and caches.
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {orderCells}=require('./route-luna-photo-atlas.cjs');
const order={schema:1,kind:'luna_country_order',id:'th-100',cities:[
 {key:'bangkok',boxes:[[13.55,100.3,13.95,100.7]],area_words:['bangkok','thailand']},
 {key:'ko-tao',boxes:[[10.05,99.79,10.14,99.88]],area_words:['ko tao']}]};
const cells=orderCells(order);
assert.equal(cells.filter(c=>c.city.key==='bangkok').length,16,'44 km box -> 4 x 4 cells');
assert.equal(cells.filter(c=>c.city.key==='ko-tao').length,1,'small island: one cell');
for(const c of cells){
 assert.match(c.part,/^[a-z0-9-]+\.\d+$/u,'no ":" or "/" (artifact names)');
 const [s,w,n,e]=c.box,box=c.city.boxes[0];
 assert.ok(s>=box[0]-1e-9&&n<=box[2]+1e-9&&w>=box[1]-1e-9&&e<=box[3]+1e-9&&s<n&&w<e);
}
const area=cells.filter(c=>c.city.key==='bangkok').reduce((a,c)=>a+(c.box[2]-c.box[0])*(c.box[3]-c.box[1]),0);
assert.ok(Math.abs(area-0.4*0.4)<1e-6,'cells cover the whole box');
const f=path.join(fs.mkdtempSync(path.join(os.tmpdir(),'order-')),'o.json');
fs.writeFileSync(f,JSON.stringify({...order,id:'../x'}));
assert.rejects(require('./route-luna-photo-atlas.cjs').main(['order-parts',f]),/country order/).then(()=>console.log('PASS L43 atlas order: '+cells.length+' cells, safe part names, full cover'));

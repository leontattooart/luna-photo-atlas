'use strict';
// Large atlas files (2026-12-31): the line layout round-trips, stays plain JSON,
// and parses piece by piece when a file is too large for one string.
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const LJ=require('./lib/route-luna-large-json.cjs');
const {slim}=require('./route-luna-photo-atlas.cjs');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'large-json-'));
const sorted=o=>JSON.stringify(Object.keys(o).sort().map(k=>[k,o[k]]));
const cases=[
 {schema:1,places:[],photos:{}},
 {schema:1,area_id:'x',places:[{atlas_place_id:'a',label:'A, "B"',links:[{id:'p,1'}]}],photos:{'p,1':{t:'line\nbreak'}},clusters:[1],publication_allowed:false},
];
for(const [i,c] of cases.entries()){
 const f=path.join(dir,i+'.json');LJ.writeAtlas(f,c);
 const plain=JSON.parse(fs.readFileSync(f,'utf8')),lines=LJ.parseLines(fs.readFileSync(f));
 assert.equal(sorted(plain),sorted(c));assert.deepEqual(lines,plain);assert.equal(sorted(LJ.readJson(f)),sorted(c));
}
assert.throws(()=>LJ.parseLines(Buffer.from('{"a":1}')),/line layout/);
const s=slim({schema:1,places:[{links:[{id:'a'}]}],photos:{a:{atlas_visual:{scenic:1,embedding:'xx'}},b:{}},publication_allowed:false});
assert.deepEqual(Object.keys(s.photos),['a']);assert.equal(s.photos.a.atlas_visual.embedding,undefined);assert.equal(s.photos.a.atlas_visual.scenic,1);
assert.deepEqual(s.slim,{photos_without_place:1,embeddings_removed:1});
fs.rmSync(dir,{recursive:true,force:true});
console.log('large-json: ok');

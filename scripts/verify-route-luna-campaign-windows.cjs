#!/usr/bin/env node
'use strict';
// Offline check of the L32 window pre-assignment from the photo atlas
// (no network, no provider call).
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const W=require('./route-luna-campaign-windows.cjs'),A=require('./lib/route-luna-photo-atlas.cjs');
const P=require('./route-luna-campaign-package.cjs');

let n=0;
function place(label,lat,lon,{kind='site',tier='rich',qid=undefined,types=[],sitelinks=3,strong=10}={}){
 n++;return {atlas_place_id:qid?'wd:'+qid:'osm:node/'+n,qid:qid===undefined?'Q'+(1000+n):qid,label,labels:{},aliases:[],latitude:lat,longitude:lon,
  kind,types,sitelinks,wikivoyage:false,heritage:false,files:[],categories:[],links:[],strong_photos:strong,visual_matches:0,distinct_authors:4,pool_photos:0,tier};
}
// Town A in the west (photo-rich), town B in the east (fewer photos).
const places=[place('Westdorf',47.5,9.1,{kind:'settlement'}),place('Ostdorf',47.5,9.9,{kind:'settlement'})];
for(let i=0;i<30;i++)places.push(place('Burg West '+i,47.4+i*0.003,9.05+i*0.004,{strong:20}));
for(let i=0;i<14;i++)places.push(place('Kapelle Ost '+i,47.45+i*0.002,9.85+i*0.003,{tier:i%2?'sufficient':'rich',strong:4}));
// Not leads: thin/none, settlements, admin unit, border, collection category, long river, town echo.
places.push(place('Dünn',47.41,9.06,{tier:'thin'}),place('Leer',47.42,9.07,{tier:'none',strong:0}));
places.push(place('Kanton Test',47.43,9.08,{types:['Q23058'],strong:90}),place('Grenze zwischen A und B',47.44,9.09,{types:['Q12413618'],strong:80}));
places.push(place('Bridges in the canton of Test',47.45,9.1,{qid:null,strong:70}),place('Interior of Burg West 1',47.403,9.054,{qid:null,strong:60}));
places.push(place('Rhein',47.46,9.11,{kind:'nature',types:['Q4022'],sitelinks:190,strong:50}),place('Westdorf',47.47,9.12,{kind:'nature',strong:40}));
// Duplicate entries of one place (Wikidata + OSM, 300 m apart) count once.
places.push(place('Mindelsee',47.6,9.5,{strong:30}),place('Mindelsee',47.6025,9.5,{qid:null,strong:12}),place('Mindelsee',47.9,9.5,{strong:5}));
// Two places on the same spot (castle and hill) at a likely cut line.
places.push(place('Gebhardsberg',47.49,9.7,{strong:8}),place('Burg Hohenbregenz',47.49,9.7,{strong:8}));
const atlas={schema:1,area_id:'de-test-photo-atlas',boxes:[[47.35,9.0,47.65,9.5],[47.35,9.5,47.99,9.99]],places,publication_allowed:false};

// Lead rule.
const sameAsTown=A.townNames(atlas);
const lead=l=>places.filter(p=>p.label===l).some(p=>A.isLead(p,{sameAsTown}));
for(const l of ['Dünn','Leer','Kanton Test','Grenze zwischen A und B','Bridges in the canton of Test','Interior of Burg West 1','Rhein'])assert.equal(lead(l),false,l);
assert.equal(places.filter(p=>p.label==='Westdorf').some(p=>A.isLead(p,{sameAsTown})),false,'town echo');
assert.equal(lead('Burg West 3'),true);assert.equal(lead('Kapelle Ost 1'),true);
// The package prompt uses the same rule.
assert.ok(!A.promptLeads(atlas,{limit:200}).some(l=>/Kanton|Bridges|Interior|^Rhein$|Westdorf/u.test(l.name)));

// Leads: duplicates once, best entry kept, the far namesake stays.
const leads=W.leadsOf([atlas]);
const minds=leads.filter(p=>p.label==='Mindelsee');
assert.equal(minds.length,2);assert.ok(minds.some(p=>p.strong_photos===30)&&!minds.some(p=>p.strong_photos===12));
assert.equal(leads.length,30+14+2+2);
assert.equal(W.leadsOf([atlas],{exclude:['Burg West 0','Q'+places.find(p=>p.label==='Kapelle Ost 0').qid.slice(1)]}).length,leads.length-2);

// Plan.
const out=W.plan([atlas],{maxLeads:8,minLeads:3,target:40});
const s=out.summary;
assert.equal(out.publication_allowed,false);
assert.equal(s.leads,leads.length);
assert.equal(s.leads_in_windows+s.dropped_leads,leads.length);
// Windows below min-leads are dropped and counted.
const strict=W.plan([atlas],{maxLeads:8,minLeads:8}).summary;
assert.ok(strict.dropped_windows>=1&&strict.leads_in_windows+strict.dropped_leads===leads.length);
assert.equal(s.enough_leads_for_target,true);
assert.ok(out.windows.every(w=>w.atlas_leads>=3&&w.atlas_leads<=8),'window sizes');
// Best windows first (the orchestrator takes windows in file order).
assert.ok(out.windows[0].top.some(l=>/^Burg West/u.test(l)));
const scoreOf=w=>leads.filter(p=>inside(p,w)).reduce((x,p)=>x+A.leadScore(p),0);
for(let i=1;i<out.windows.length;i++)assert.ok(scoreOf(out.windows[i-1])>=scoreOf(out.windows[i]),'order');
// Disjoint windows; every kept lead in exactly one window; castle and hill together.
function inside(p,w){return w.boxes.some(([so,we,no,ea])=>p.latitude>=so&&p.latitude<=no&&p.longitude>=we&&p.longitude<=ea);}
const boxes=out.windows.map(w=>w.boxes[0]);
for(let i=0;i<boxes.length;i++)for(let j=i+1;j<boxes.length;j++){
 const a=boxes[i],b=boxes[j];assert.ok(!(a[0]<b[2]&&b[0]<a[2]&&a[1]<b[3]&&b[1]<a[3]),'overlap '+i+'/'+j);
}
for(const p of leads)assert.equal(out.windows.filter(w=>inside(p,w)).length,1,p.label);
const castle=out.windows.find(w=>inside({latitude:47.49,longitude:9.7},w));
assert.ok(castle.top.includes('Gebhardsberg')||castle.atlas_leads>=2);
// City names from the nearest settlement.
assert.ok(out.windows.some(w=>w.city==='Westdorf')&&out.windows.some(w=>w.city==='Ostdorf'));
// Too few leads for the target is reported honestly.
assert.equal(W.plan([atlas],{maxLeads:8,target:500}).summary.enough_leads_for_target,false);
assert.match(W.markdown(W.plan([atlas],{maxLeads:8,target:500})),/Achtung/u);
assert.throws(()=>W.plan([atlas],{maxLeads:3}),/max-leads/);
assert.throws(()=>W.plan([]),/at least one atlas/);

// The windows go straight into a valid campaign file.
const campaign={schema:1,campaign_id:'de-test-2026',authorization:'LUNA_TEST_CAMPAIGN_AUTH',country_code:'DE',target:40,budget_eur:10,package_cap_eur:1,
 inputs:{plan:'p.json',inventory:'i.json',history:'h.json'},atlas:'luna-photo-atlas/luna-photo-atlas-test-1.json',windows:out.windows,publication_allowed:false};
assert.equal(P.checkCampaign(campaign),campaign);
const area=P.area(campaign,out.windows[0]);
assert.deepEqual(area.boxes,out.windows[0].boxes);
assert.ok(area.foreign_package_boxes.length>=1,'neighbour windows are foreign boxes');

// CLI.
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'luna-windows-'));
fs.writeFileSync(path.join(dir,'atlas.json'),JSON.stringify(atlas));
fs.writeFileSync(path.join(dir,'exclude.json'),JSON.stringify(['Burg West 0']));
const cli=W.main(['--atlas',path.join(dir,'atlas.json'),'--out',path.join(dir,'w.json'),'--exclude',path.join(dir,'exclude.json'),'--max-leads','8','--target','40']);
assert.equal(cli.summary.leads,leads.length-1);
assert.equal(JSON.parse(fs.readFileSync(path.join(dir,'w.json'),'utf8')).windows.length,cli.windows.length);
assert.match(fs.readFileSync(path.join(dir,'w.md'),'utf8'),/Suchgebiete aus dem Fotoatlas/u);
fs.rmSync(dir,{recursive:true,force:true});

console.log('L32 window pre-assignment verified: lead rule (shared with the package prompt), duplicates, disjoint windows, every lead in one window, best windows first, campaign file accepted ('+out.windows.length+' windows, no network)');

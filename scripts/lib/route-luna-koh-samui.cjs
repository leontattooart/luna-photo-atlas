'use strict';
// Round 12 (Koh Samui, Thailand): TEN new places as TWO independent fixed-five
// packages on disjoint geographic halves of the island, each with EUR 1 and a
// 40-minute clock, run in parallel with the complete L20-L25 policy set.
// "New" means: not one of the eleven Koh Samui stops the ROUTE app already
// shows (src/data/catalog.ts) and not in the Thailand research history.
// Pure data and validation. No network, no model, no paid request.
const fs=require('node:fs'),path=require('node:path'),{isDeepStrictEqual:eq}=require('node:util');
const {read}=require('../route-area-review.cjs');
const COUNTRY='TH',REGION='Surat Thani',CITY='Koh Samui';
const AREA_IDS=Object.freeze({west:'th-koh-samui-luna-r12-west-20261202',east:'th-koh-samui-luna-r12-east-20261202'});
const AUTH='KOH_SAMUI_R12_TWO_PACKAGES_EUR2_ONCE';
// Round 13 (same island, same halves): the complete L20-L30 system; the ten
// places researched in round 12 are excluded as well (new places only).
const ROUNDS=Object.freeze({12:Object.freeze({area_ids:AREA_IDS,auth:AUTH}),
 13:Object.freeze({area_ids:Object.freeze({west:'th-koh-samui-luna-r13-west-20261202',east:'th-koh-samui-luna-r13-east-20261202'}),auth:'KOH_SAMUI_R13_TWO_PACKAGES_EUR2_ONCE'})});
function roundOf(round){const r=ROUNDS[round];if(!r)throw Error('Unknown Koh Samui round');return r;}
// The ten places researched in round 12 (original archives, run 46890529197).
const R12_RESEARCHED=Object.freeze([
 {name:'Lipa Noi Beach',aliases:['Hat Lipa Noi', 'Lipa Noi'],original_name:'หาดลิปะน้อย',latitude:9.5007,longitude:99.9344,primary_category:'coast_water',candidate_ref:'luna:search/6aec81f9d8e433c78621c248'},
 {name:'Chinese Temple of Maenam',aliases:['Guan Yin Temple Maenam', 'Kuan Yin Shrine Mae Nam', 'Maenam Chinese Temple'],original_name:'ศาลเจ้าแม่กวนอิม แม่น้ำ',latitude:9.573,longitude:99.997,primary_category:'temples_spiritual',candidate_ref:'luna:search/6cf6d7d954c44659874a1fea'},
 {name:'Samui Cultural Center and Fine Art of South East Asia (Dusit Dhewa)',aliases:['Dusit Dhewa Cultural Center', 'Samui Cultural Center', 'Dusit Dhewa'],original_name:'ศูนย์วัฒนธรรมและศิลปะพื้นบ้านภาคใต้ ดุสิตเทวา',latitude:9.483,longitude:99.951,primary_category:'arts_museums',candidate_ref:'luna:search/9efb400ed6f5bac6314b7cf1'},
 {name:'Taling Ngam Beach',aliases:['Hat Taling Ngam', 'Taling Ngam'],original_name:'หาดตลิ่งงาม',latitude:9.4554,longitude:99.9347,primary_category:'coast_water',candidate_ref:'luna:search/116492c5bd7b4636a7bbc0b3'},
 {name:'Thong Yang Bay (Thongyang Beach)',aliases:['Thongyang Beach', 'Ao Thong Yang', 'Thong Yang Beach'],original_name:'อ่าวท้องยาง',latitude:9.493,longitude:99.932,primary_category:'coast_water',candidate_ref:'luna:search/bcadf2db1cacabcdbb851752'},
 {name:'Lad Koh Viewpoint',aliases:['Lat Ko Viewpoint', 'Lad Ko Viewpoint', 'Lat Koh Viewpoint'],original_name:'จุดชมวิวลาดเกาะ',latitude:9.499,longitude:100.06,primary_category:'nature_viewpoints',candidate_ref:'luna:search/1cf16d9d14f1dea79d68f0f4'},
 {name:'Phuttha Chedi Laem So',aliases:['Laem Sor Pagoda', 'Laem So Pagoda', 'Laem Sor Chedi', 'Phra Chedi Laem Sor', 'Laem Sor Temple', 'เจดีย์แหลมสอ'],original_name:'พุทธเจดีย์แหลมสอ',latitude:9.415,longitude:99.934,primary_category:'temples_spiritual',candidate_ref:'luna:search/8d25d8d0f79418479256e3b0',name_decides:true},
 {name:'Coral Cove Beach',aliases:['Coral Cove', 'Hat Coral Cove'],original_name:'หาดคอรัลโคฟ',latitude:9.4906,longitude:100.0613,primary_category:'coast_water',candidate_ref:'luna:search/8f42f75a534295812d5cac15'},
 {name:'Thong Krut fishing village & pier',aliases:['Thong Krut Pier', 'Ban Thong Krut', 'Thong Krut Village', 'Thong Krut'],original_name:'ท้องกรูด',latitude:9.42711,longitude:99.98348,primary_category:'city_life',candidate_ref:'luna:search/33c4609a7f88543e226c6809'},
 {name:'Secret Buddha Garden (Tarnim Magic Garden)',aliases:['Tarnim Magic Garden', 'Magic Garden', 'Secret Buddha Garden'],original_name:'สวนพุทธธรรม (สวนมหัศจรรย์)',latitude:9.47,longitude:100.01,primary_category:'nature_viewpoints',candidate_ref:'luna:search/a749e0da5bd2fe6025850cbf'}
].map(Object.freeze));
// [south, west, north, east]. Disjoint; together they cover the whole island.
// Each window is one discovery subarea with locality hints (not exhaustive).
const SUBAREAS=Object.freeze([
 {key:'north_coast',package:'west',box:[9.545,99.915,9.600,100.095],label:'Nordküste von Koh Samui',localities:['Bang Po','Mae Nam','Bophut','Bang Rak','Plai Laem','Choeng Mon']},
 {key:'west_coast',package:'west',box:[9.455,99.915,9.545,99.985],label:'Westküste von Koh Samui',localities:['Nathon','Lipa Noi','Taling Ngam (Nord)','Khao Hua Jook']},
 {key:'east_coast',package:'east',box:[9.455,100.020,9.545,100.095],label:'Ostküste von Koh Samui',localities:['Chaweng','Chaweng Noi','Coral Cove','Lamai']},
 {key:'south_coast',package:'east',box:[9.395,99.915,9.455,100.060],label:'Südküste von Koh Samui',localities:['Taling Ngam (Süd)','Thong Krut','Bang Kao','Laem Set','Hua Thanon']},
 {key:'interior_highlands',package:'east',box:[9.455,99.985,9.545,100.020],label:'Inselinneres und Berge von Koh Samui',localities:['Na Muang','Khao Pom','Hinterland von Lamai','Hinterland von Maret']}
].map(s=>Object.freeze({...s,box:Object.freeze(s.box),localities:Object.freeze(s.localities)})));
const PACKAGES=Object.freeze(['west','east']);
// The eleven Koh Samui stops already in the app, with the aliases under which
// a model or a source typically names them. They are excluded as known POIs.
const APP_STOPS=Object.freeze([
 {name:'Big Buddha / Wat Phra Yai',aliases:['Big Buddha','Wat Phra Yai','Big Buddha Temple','Wat Phra Yai Big Buddha','Big Buddha Koh Samui','วัดพระใหญ่'],latitude:9.5714,longitude:100.0603,primary_category:'temples_spiritual',app_id:'samui-buddha'},
 {name:'Wat Plai Laem',aliases:['Wat Plai Laem Temple','วัดแหลมสุวรรณาราม','Wat Laem Suwannaram'],latitude:9.5702,longitude:100.0665,primary_category:'temples_spiritual',app_id:'samui-plailaem'},
 {name:'Fisherman’s Village Bophut',aliases:["Fisherman's Village","Fisherman's Village Bophut",'Bophut Fisherman’s Village',"Bophut Fisherman's Village",'Fisherman’s Village Walking Street','Bophut Walking Street'],latitude:9.5617,longitude:100.0277,primary_category:'city_life',app_id:'samui-bophut'},
 {name:'Coco Tam’s',aliases:["Coco Tam's","Coco Tam's Beach Bar",'Coco Tams'],latitude:9.5600,longitude:100.0337,primary_category:'city_life',app_id:'samui-cocotams'},
 {name:'Chaweng Beach',aliases:['Hat Chaweng','Chaweng'],latitude:9.5265,longitude:100.0585,primary_category:'coast_water',app_id:'samui-chaweng'},
 {name:'Mae Nam Beach',aliases:['Maenam Beach','Hat Mae Nam','Mae Nam'],latitude:9.5746,longitude:99.9950,primary_category:'coast_water',app_id:'samui-maenam'},
 {name:'Chaweng Beach Road',aliases:['Chaweng Beach Road nightlife','Chaweng Walking Street'],latitude:9.5330,longitude:100.0610,primary_category:'city_life',app_id:'samui-chawengnight'},
 {name:'Na Muang Waterfall',aliases:['Namuang Waterfall','Na Muang Waterfall 1','Na Muang Waterfall 2','Namtok Na Muang','น้ำตกหน้าเมือง'],latitude:9.4664,longitude:99.9920,primary_category:'nature_viewpoints',app_id:'samui-namuang'},
 {name:'Hin Ta & Hin Yai',aliases:['Hin Ta Hin Yai','Hin Ta and Hin Yai','Grandfather and Grandmother Rocks','Grandfather Grandmother Rocks','หินตาหินยาย'],latitude:9.4525,longitude:100.0395,primary_category:'nature_viewpoints',app_id:'samui-hinta'},
 {name:'Lamai Beach',aliases:['Hat Lamai','Lamai'],latitude:9.4706,longitude:100.0444,primary_category:'coast_water',app_id:'samui-lamai'},
 {name:'Ang Thong Marine National Park',aliases:['Mu Ko Ang Thong National Park','Ang Thong National Marine Park','Ang Thong Marine Park','อุทยานแห่งชาติหมู่เกาะอ่างทอง'],latitude:9.6300,longitude:99.6700,primary_category:'nature_viewpoints',app_id:'samui-angthong'}
].map(Object.freeze));
const boxesOf=partition=>SUBAREAS.filter(s=>s.package===partition).map(s=>[...s.box]);
const strictlyIn=(p,[s,w,n,e])=>p.latitude>=s&&p.latitude<=n&&p.longitude>=w&&p.longitude<=e;
// The first containing window decides; null outside every window.
function partitionOf(p){
 if(!Number.isFinite(p?.latitude)||!Number.isFinite(p?.longitude))return null;
 return SUBAREAS.find(s=>strictlyIn(p,s.box))?.package||null;
}
function area(partition,{round=12}={}){
 if(!PACKAGES.includes(partition))throw Error('Koh Samui package must be west or east');
 const own=SUBAREAS.filter(s=>s.package===partition),foreign=PACKAGES.find(x=>x!==partition);
 return {schema:1,area_id:roundOf(round).area_ids[partition],country_code:COUNTRY,country_name:'Thailand',region:REGION,city:CITY,
  notes:round===12?'Round 12: Koh Samui '+partition+' package; new places only (the eleven app stops are known POIs).':
   'Round '+round+': Koh Samui '+partition+' package; new places only (the eleven app stops and the ten places researched in round 12 are known POIs).',
  boxes:own.map(s=>[...s.box]),expansion_boxes:[],
  subareas:own.map(s=>({key:s.key,label:s.label,municipality_hints:[...s.localities]})),
  partition,package_subareas:own.map(s=>s.key),parallel_packages:[...PACKAGES],foreign_package_boxes:boxesOf(foreign),
  batch_round:round,publication_allowed:false};
}
function assertArea(a){
 const want=area(a?.partition,{round:a?.batch_round});
 if(!eq({...a},want))throw Error('Invalid Koh Samui round-12 package area');
 return true;
}
function appStopInventoryItems(){
 return APP_STOPS.map(s=>({name:s.name,aliases:[...s.aliases],region:REGION,city:CITY,country_code:COUNTRY,latitude:s.latitude,longitude:s.longitude,
  primary_category:s.primary_category,status:'published',source:'route_app_catalog',app_id:s.app_id}));
}
function researchedR12Items(){
 // name_decides: the round-12 coordinate is unreliable (the pagoda was found
 // ~8.7 km away in round 13), so the name/aliases decide, not the distance.
 return R12_RESEARCHED.map(s=>({name:s.name,original_name:s.original_name,aliases:[...(s.aliases||[])],region:REGION,city:CITY,country_code:COUNTRY,
  ...(s.name_decides?{}:{latitude:s.latitude,longitude:s.longitude}),
  // 'draft' = known, researched, not published (the inventory's own status
  // vocabulary); every non-rejected item excludes the place as a duplicate.
  primary_category:s.primary_category,status:'draft',source:'luna_round_12_koh_samui',candidate_ref:s.candidate_ref}));
}
function inputs(partition,{root='.',round=12}={}){
 const base=path.join(root,'editorial');
 const plan=read(path.join(base,'route-thailand-500-category-plan.json'));
 const inventory=read(path.join(base,'route-thailand-known-poi-inventory.json'));
 const history=read(path.join(base,'route-thailand-research-history.json'));
 if(plan.country_code!==COUNTRY||plan.campaign?.target_unique!==5||inventory.country_code!==COUNTRY||history.country_code!==COUNTRY)throw Error('Thailand inputs required');
 const known=new Set(inventory.places.map(p=>p.app_id).filter(Boolean));
 const extra=round>=13?researchedR12Items().filter(p=>!inventory.places.some(q=>q.candidate_ref===p.candidate_ref)):[];
 return {area:area(partition,{round}),plan,inventory:{...inventory,places:[...inventory.places,...appStopInventoryItems().filter(p=>!known.has(p.app_id)),...extra]},history};
}
// Read-only cross-package check after the run (FREE).
function combine(westRoot,eastRoot,{round=12}={}){
 const opt=(f,d=null)=>fs.existsSync(f)?read(f):d;
 const load=(partition,root)=>({partition,root,area:opt(root+'-inputs/area.json'),pool:opt(path.join(root,'luna-ai-candidate-pool.json')),
  found:opt(path.join(root,'luna-ai-discovery-checkpoint.json'),{found:[]}).found||[],result:opt(path.join(root,'luna-regional-run-result.json')),
  cards:opt(path.join(root,'route-ready-cards.json'),{cards:[]}).cards||[]});
 const packs=[load('west',westRoot),load('east',eastRoot)],problems=[],uniq=require('./route-luna-unique-ready.cjs');
 const appItems=appStopInventoryItems();
 for(const p of packs){
  if(!p.result)problems.push(p.partition+': package result missing');
  if(p.area&&p.area.partition!==p.partition)problems.push(p.partition+': wrong package area');
  for(const c of p.pool?.candidates||[]){
   const part=partitionOf(c);if(part&&part!==p.partition)problems.push(p.partition+': selected place in the other package: '+c.name);
   if(appItems.some(a=>uniq.duplicateAssessment(c,a).kind!=='different'))problems.push(p.partition+': selected place is an existing app stop: '+c.name);
  }
  if((p.result?.held_eur||0)>1+1e-9)problems.push(p.partition+': EUR 1 package cap exceeded');
 }
 const [w,e]=packs,duplicates=[];
 for(const a of w.found)for(const b of e.found)if(uniq.duplicateAssessment(a,b).kind!=='different')duplicates.push({west:a.name,east:b.name});
 const refs=new Set(w.cards.map(c=>c.place_ref));for(const c of e.cards)if(refs.has(c.place_ref))duplicates.push({card:c.title});
 if(duplicates.some(d=>d.card)||w.pool&&e.pool&&w.pool.candidates.some(a=>e.pool.candidates.some(b=>uniq.duplicateAssessment(a,b).kind!=='different')))problems.push('the same place was researched in both packages');
 const premium=packs.reduce((n,p)=>n+(p.result?.confirmed_current_premium||0),0);
 const held=Number(packs.reduce((n,p)=>n+(p.result?.held_eur||0),0).toFixed(6));
 const fields=require('../route-luna-bodensee-regional-r11-combine.cjs').fieldCoverage([...w.cards,...e.cards]);
 if(round>=13)for(const p of packs)for(const c of p.pool?.candidates||[])if(researchedR12Items().some(a=>uniq.duplicateAssessment(c,a).kind!=='different'))problems.push(p.partition+': selected place was already researched in round 12: '+c.name);
 return {schema:1,round,destination:'Koh Samui',mode:'TWO_PARALLEL_FIXED_FIVE_PACKAGES',requested:10,confirmed_current_premium:premium,held_eur:held,round_cap_eur:2,
  packages:packs.map(p=>({partition:p.partition,area_id:p.area?.area_id||null,discovered:p.found.length,selected:(p.pool?.candidates||[]).map(x=>x.name),
   confirmed_current_premium:p.result?.confirmed_current_premium??null,held_eur:p.result?.held_eur??null,stop_reason:p.result?.stop_reason||null})),
  cross_package_overlaps_in_discovery:duplicates,card_fields:fields,problems,ok:problems.length===0,publication_allowed:false};
}
module.exports={ROUNDS,R12_RESEARCHED,researchedR12Items,COUNTRY,REGION,CITY,AREA_IDS,AUTH,SUBAREAS,PACKAGES,APP_STOPS,partitionOf,area,assertArea,inputs,appStopInventoryItems,combine};

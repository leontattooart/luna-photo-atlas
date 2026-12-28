#!/usr/bin/env node
'use strict';
// L31 photo atlas: offline acceptance with a simulated Wikimedia (no network,
// no model, no paid call).
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const atlasLib=require('./lib/route-luna-photo-atlas.cjs');
const mode=require('./lib/route-luna-coordinator-mode.cjs');
const proof=require('./lib/route-luna-evidence-proof.cjs');
const screen=require('./lib/route-luna-free-image-screen.cjs');
const budget=require('./lib/route-luna-budget-policy.cjs');
const replay=require('./lib/route-luna-photo-atlas-replay.cjs');

const BOX=[9.44,99.90,9.56,100.08];
const LIPA=[9.5007,99.9344],CHAWENG=[9.5265,100.0585],NOI=[9.4770,100.0550],CORAL=[9.4906,100.0613];
const near=([a,o],m)=>[a+m/111000,o];
const geoFiles=[
 ...Array.from({length:6},(_,i)=>({title:'File:Lipa Noi Beach sunset '+i+'.jpg',at:near(LIPA,100+i*50)})),
 ...Array.from({length:4},(_,i)=>({title:'File:Chaweng Noi Beach view '+i+'.jpg',at:near(NOI,200+i*30)})),
 {title:'File:IMG 4711.jpg',at:near(NOI,60)},
 {title:'File:Chaweng Noi Beach drone.jpg',at:near(CHAWENG,-2000)},  // nearer to Chaweng Beach's radius too
 {title:'File:DSC 0001.jpg',at:near(LIPA,300)},  // unnamed, inside Lipa Noi's location pool
 {title:'File:DSC 0002.jpg',at:near(LIPA,320)},  // unnamed junk (street) in the same pool
 {title:'File:Hidden Falls rocks.jpg',at:[9.5003,100.0]}
];
const entities={
 Q1:{id:'Q1',labels:{en:{value:'Lipa Noi Beach'},th:{value:'หาดลิปะน้อย'}},aliases:{en:[{value:'Hat Lipa Noi'}]},claims:{P31:[{mainsnak:{datavalue:{value:{id:'Q40080'}}}}],P373:[{mainsnak:{datavalue:{value:'Lipa Noi Beach'}}}],P18:[{mainsnak:{datavalue:{value:'Lipa Noi aerial.jpg'}}}]},sitelinks:{enwiki:{title:'Lipa Noi'},enwikivoyage:{title:'x'}}},
 Q2:{id:'Q2',labels:{en:{value:'Chaweng Noi Beach'}},aliases:{},claims:{P31:[{mainsnak:{datavalue:{value:{id:'Q40080'}}}}]},sitelinks:{}},
 Q3:{id:'Q3',labels:{en:{value:'Chaweng Beach'}},aliases:{},claims:{P31:[{mainsnak:{datavalue:{value:{id:'Q40080'}}}}]},sitelinks:{enwiki:{}}},
 Q4:{id:'Q4',labels:{en:{value:'Chaweng Grand Hotel'}},aliases:{},claims:{P31:[{mainsnak:{datavalue:{value:{id:'Q27686'}}}}]},sitelinks:{}}
};
const coords={Q1:LIPA,Q2:NOI,Q3:CHAWENG,Q4:near(CHAWENG,100)};
let geoCalls=0,splitSeen=false;
function page(title,i){
 const author=['Anna','Ben','Chai','Dao'][i%4];
 return {ns:6,title,pageid:1000+i,imageinfo:[{mime:'image/jpeg',width:3000,height:2000,sha1:('a'.repeat(30)+String(1000+i)).slice(-40),
  url:'https://upload.wikimedia.org/x/'+i+'.jpg',thumburl:'https://upload.wikimedia.org/x/720px-'+i+'.jpg',descriptionurl:'https://commons.wikimedia.org/wiki/'+encodeURI(title.replace(/ /g,'_')),
  extmetadata:{LicenseUrl:{value:'https://creativecommons.org/licenses/by-sa/4.0/'},LicenseShortName:{value:'CC BY-SA 4.0'},Artist:{value:author},ImageDescription:{value:'Photo'}}}]};
}
const titleIndex=new Map();
const fake=async url=>{
 const u=new URL(url),q=Object.fromEntries(u.searchParams);
 if(q.list==='geosearch'){
  geoCalls++;
  const [lat,lon]=q.gscoord.split('|').map(Number),r=Number(q.gsradius);
  assert(r<=10000,'radius within GeoData maximum');
  const inside=([a,o])=>atlasLib.km([lat,lon],[a,o])*1000<=r;
  let rows=[];
  if(u.hostname==='commons.wikimedia.org'&&q.gsnamespace==='6')rows=geoFiles.filter(f=>inside(f.at)).map(f=>({title:f.title,lat:f.at[0],lon:f.at[1],primary:''}));
  if(u.hostname==='www.wikidata.org')rows=Object.entries(coords).filter(([,c])=>inside(c)).map(([id,c])=>({title:id,lat:c[0],lon:c[1],primary:''}));
  if(u.hostname==='commons.wikimedia.org'&&q.gsnamespace==='14')rows=inside(CORAL)?[{title:'Category:Coral Cove Beach',lat:CORAL[0],lon:CORAL[1],primary:''}]:[];
  // One oversized first cell forces the quadtree split.
  if(!splitSeen&&q.gsnamespace==='6'&&r>4000&&rows.length){splitSeen=true;return {query:{geosearch:Array.from({length:500},(_,i)=>({title:'File:Filler '+i+'.jpg',lat:lat,lon:lon}))}};}
  return {query:{geosearch:rows}};
 }
 if(u.hostname==='overpass-api.de'){
  assert(/nwr\["name"\]/.test(q.data));
  return {elements:[{type:'way',id:11,tags:{name:'Chaweng Noi Beach',natural:'beach',wikidata:'Q2'},center:{lat:NOI[0],lon:NOI[1]},
   bounds:{minlat:NOI[0]-0.004,minlon:NOI[1]-0.002,maxlat:NOI[0]+0.004,maxlon:NOI[1]+0.002}},
   {type:'node',id:12,lat:9.5,lon:100.0,tags:{name:'Hidden Falls',natural:'waterfall','name:th':'น้ำตกซ่อน'}}]};
 }
 if(q.list==='search'){
  // Commons title search: only files whose title names the place AND the area count.
  assert.equal(q.srnamespace,'6');
  if(q.srsearch==='intitle:"Chaweng Noi Beach"')return {query:{search:[{ns:6,title:'File:Chaweng Noi Beach, Koh Samui (48107254731).jpg'},
   {ns:6,title:'File:Chaweng Noi Beach Florida.jpg'},{ns:6,title:'File:Chaweng Noi Beach drone.jpg'}]}};
  if(q.srsearch==='intitle:"Coral Cove Beach"')throw Error('Coral Cove has 3 named photos: no title search');
  return {query:{search:[]}};
 }
 if(q.action==='wbgetentities')return {entities:Object.fromEntries(q.ids.split('|').map(id=>[id,entities[id]]))};
 if(q.list==='categorymembers'){
  if(q.cmtitle==='Category:Lipa Noi Beach')return {query:{categorymembers:[{ns:6,title:'File:Samui west coast 1.jpg'},{ns:6,title:'File:Samui west coast 2.jpg'},
   {ns:14,title:'Category:Seepark Freiburg'},{ns:14,title:'Category:Lipa Noi Beach at night'}]}};
  if(q.cmtitle==='Category:Lipa Noi Beach at night')return {query:{categorymembers:[{ns:6,title:'File:Night shore.jpg'}]}};
  if(q.cmtitle==='Category:Coral Cove Beach')return {query:{categorymembers:[{ns:6,title:'File:Coral Cove 1.jpg'},{ns:6,title:'File:Coral Cove 2.jpg'},{ns:6,title:'File:Coral Cove 3.jpg'}]}};
  if(q.cmtitle==='Category:Seepark Freiburg')throw Error('foreign subcategory crawled');
  return {query:{categorymembers:[]}};
 }
 if(q.prop==='imageinfo'){
  return {query:{pages:q.titles.split('|').map(t=>{if(!titleIndex.has(t))titleIndex.set(t,titleIndex.size);return page(t,titleIndex.get(t));})}};
 }
 throw Error('unexpected request '+url);
};

(async()=>{
 // geometry
 for(const c of atlasLib.cellsFor([BOX]))assert(atlasLib.circle(c).radius<=10000);
 assert.throws(()=>atlasLib.checkBoxes([[1,2,0,3]]));
 // patient client: waits on 429 (Retry-After) and maxlag, retries the SAME request
 {
  const slept=[];let n=0;
  const replies=[{status:429,headers:{get:k=>k==='retry-after'?'20':null}},{status:200,ok:true,headers:{get:()=>'5'},json:async()=>({error:{code:'maxlag'}})},
   {status:200,ok:true,headers:{get:()=>null},json:async()=>({query:{geosearch:[]}})}];
  const client=atlasLib.makeGetter({fetchImpl:async()=>replies[n++],sleep:async ms=>{slept.push(ms);},gapMs:0});
  assert.deepEqual(await client.get('https://commons.wikimedia.org/w/api.php?x=1'),{query:{geosearch:[]}});
  assert.equal(n,3);assert.equal(client.stats.retries,2);assert(slept[0]>=20000,'Retry-After honoured');
  const dead=atlasLib.makeGetter({fetchImpl:async()=>({status:429,headers:{get:()=>null}}),sleep:async()=>{},gapMs:0,maxAttempts:3});
  await assert.rejects(dead.get('https://commons.wikimedia.org/w/api.php?x=2'),/HTTP 429 after 3/);
 }
 // names
 assert.equal(atlasLib.nameScore({name:'Hat Lipa Noi'},{name:'Lipa Noi Beach'}),1);
 assert.equal(atlasLib.nameScore({name:'Chaweng Beach'},{name:'Chaweng Noi Beach'}),0);
 assert.equal(atlasLib.nameScore({name:'Secret Buddha Garden (Tarnim Magic Garden)'},{name:'Tarnim Magic Garden'}),3);

 const atlas=await atlasLib.build({boxes:[BOX],areaId:'th-test-atlas',get:fake,now:()=>'2026-12-03T00:00:00Z'});
 assert(splitSeen,'quadtree split exercised');
 assert.equal(atlas.complete,true);
 const byId=Object.fromEntries(atlas.places.map(p=>[p.atlas_place_id,p]));
 assert(!byId['wd:Q4'],'hotels are never atlas places');
 assert(byId['cat:Coral Cove Beach'],'Commons place category without Wikidata becomes a place');
 assert.equal(byId['cat:Coral Cove Beach'].strong_photos,3);
 const lipa=byId['wd:Q1'];
 assert.equal(lipa.tier,'rich',JSON.stringify(lipa));
 assert(lipa.links.some(l=>l.link==='wikidata_P18')&&lipa.links.some(l=>l.link==='atlas_category')&&lipa.links.some(l=>l.link==='atlas_geo_name'));
 const titleOf=id=>atlas.photos[id].file_title;
 assert(!byId['wd:Q3'].links.some(l=>/Chaweng Noi/.test(titleOf(l.id))),'Chaweng Noi photos never count for Chaweng Beach');
 assert(byId['wd:Q2'].links.some(l=>l.link==='atlas_geo_anchor'&&/IMG 4711/.test(titleOf(l.id))),'location-only file is an anchor');
 assert(Object.values(atlas.photos).every(p=>p.identity_status===undefined),'no stored identity verdict');

 // lookup + Luna records
 const off=atlasLib.lookup(atlas,{name:'Lipa Noi Beach',latitude:LIPA[0]+0.033,longitude:LIPA[1]});
 assert.equal(off.place.atlas_place_id,'wd:Q1','identical name corrects a 3.6 km coordinate');
 assert.equal(atlasLib.lookup(atlas,{name:'Lipa Noi Beach',latitude:LIPA[0]+0.1,longitude:LIPA[1]}),null,'no match beyond 8 km');
 assert.equal(atlasLib.lookup(atlas,{name:'Chaweng Beach',latitude:NOI[0],longitude:NOI[1]})?.place.atlas_place_id,'wd:Q3');
 const served=atlasLib.photosForCandidate(atlas,{name:'Lipa Noi Beach',original_name:'หาดลิปะน้อย',city:'Koh Samui',latitude:LIPA[0],longitude:LIPA[1]});
 assert(served.photos.length>=9);
 assert.equal(served.photos[0].atlas_link,'wikidata_P18');
 for(const p of served.photos){
  assert(proof.licenseClaim(p),'atlas record passes the unchanged license claim');
  assert(['wikidata_associated_photo_requires_visual_review','name_match_requires_visual_review','anchor_requires_visual_review'].includes(p.identity_status));
  assert.equal(p.place_identity_checked,false);assert.equal(p.publication_allowed,false);
 }
 assert.equal(screen.checkedPhotos(served.photos).length,served.photos.length);
 const leads=atlasLib.promptLeads(atlas,{exclude:['Lipa Noi Beach']});
 assert(!leads.some(l=>l.name==='Lipa Noi Beach'),'known places are no leads');
 assert(leads.some(l=>l.name==='Coral Cove Beach'));

 // L31 marker: only explicit, only on top of L29
 const base={[mode.ENV]:'true',[mode.LIVE_ENV]:mode.LIVE_ADAPTIVE};
 assert.equal(mode.newCampaignFields({env:base}).photo_atlas_policy,undefined,'no atlas without explicit marker');
 const fields=mode.newCampaignFields({env:{...base,[mode.PHOTO_ATLAS_ENV]:mode.PHOTO_ATLAS_POLICY}});
 assert.equal(fields.photo_atlas_policy,mode.PHOTO_ATLAS_POLICY);
 assert.equal(mode.photoAtlas(fields),true);
 assert.throws(()=>mode.photoAtlas({...fields,photo_atlas_policy:'X'}));
 assert.throws(()=>mode.photoAtlas({photo_atlas_policy:mode.PHOTO_ATLAS_POLICY}),'requires L29 chain');
 assert.equal(mode.manifestFields({...fields,resource_policy:budget.RESOURCE_POLICY,fixed_five_eur100:true}).photo_atlas_policy,mode.PHOTO_ATLAS_POLICY);

 // pinned install, fail closed
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'atlas-'));
 const file=path.join(tmp,'atlas.json');fs.writeFileSync(file,JSON.stringify(atlas));
 const root=path.join(tmp,'campaign');
 fs.mkdirSync(root);
 fs.writeFileSync(path.join(root,budget.MANIFEST),JSON.stringify(budget.packageManifest(5,{fixed_five_eur100:true,country_code:'TH',resource_policy:budget.RESOURCE_POLICY,...fields})));
 assert.throws(()=>atlasLib.forCampaign(root),/installed photo atlas/);
 atlasLib.installFromEnv(root,{[mode.PHOTO_ATLAS_ENV]:mode.PHOTO_ATLAS_POLICY,ROUTE_LUNA_PHOTO_ATLAS_FILE:file});
 assert.equal(atlasLib.forCampaign(root).area_id,'th-test-atlas');
 assert(atlasLib.covers(atlas,[[9.45,99.95,9.50,100.0]]));assert(!atlasLib.covers(atlas,[[9.0,99.95,9.50,100.0]]));
 // historical campaign: no marker, no atlas, nothing loaded
 const hist=path.join(tmp,'historic');fs.mkdirSync(hist);
 fs.writeFileSync(path.join(hist,budget.MANIFEST),JSON.stringify(budget.packageManifest(5,{fixed_five_eur100:true,country_code:'TH',resource_policy:budget.RESOURCE_POLICY,...mode.newCampaignFields({env:base})})));
 assert.equal(atlasLib.forCampaign(hist),null);

 // free screen: atlas photos first, provider searches skipped once the buffer is full
 let providerCalls=0;
 const none=async()=>{providerCalls++;return null;};
 const empty=async()=>{providerCalls++;return {query:{pages:[]}};};
 const state=await screen.scanOne({candidate_ref:'luna:search/test',name:'Lipa Noi Beach',original_name:'หาดลิปะน้อย',city:'Koh Samui',region:'Surat Thani',
  country_code:'TH',primary_category:'coast_water',latitude:LIPA[0],longitude:LIPA[1],source_url:'https://example.org/lipa'},
  {root,search:empty,resolveEntity:none,getCommons:empty,getOpenverse:async()=>{providerCalls++;return {results:[]};},getWiki:none,getPixabay:null});
 assert.equal(state.photo_atlas.atlas_place_id,'wd:Q1');
 const all=[...(state.photos||[]),...(state.alternatives||[])];
 assert(all.filter(p=>String(p.discovery_origin).startsWith('photo_atlas_')).length>=9,'atlas photos reach the shortlist and alternatives');
 assert.equal(state.metadata_sufficient,true);
 fs.writeFileSync(file,'{}');fs.writeFileSync(path.join(root,atlasLib.FILE),JSON.stringify({...atlas,area_id:'changed'}));
 assert.throws(()=>atlasLib.load(root),/changed/);

 // OpenStreetMap: footprint attached to the Wikidata beach, OSM-only place added
 assert.deepEqual(byId['wd:Q2'].footprint,[NOI[0]-0.004,NOI[1]-0.002,NOI[0]+0.004,NOI[1]+0.002].map(x=>+x.toFixed(6)));
 assert(byId['osm:node/12']&&byId['osm:node/12'].links.some(l=>l.link==='atlas_geo_name'),'OSM-only waterfall with its named photo');
 // without the visual pass, unnamed pool files beyond 150 m are never served
 assert(byId['wd:Q1'].links.some(l=>l.link==='atlas_geo_pool'));
 assert(!served.photos.some(p=>p.atlas_link==='atlas_geo_pool'));

 // phase 2: local visual pass (simulated model). Named Lipa photos share one
 // scene, Coral/Chaweng Noi others; DSC 0001 looks like Lipa, DSC 0002 is a street.
 const V=require('./lib/route-luna-photo-atlas-vision.cjs');
 assert.equal(V.thumbUrl('https://upload.wikimedia.org/a/b/720px-X.jpg'),'https://upload.wikimedia.org/a/b/500px-X.jpg');
 const rnd=(seed=>()=>{seed=(seed*16807)%2147483647;return seed/2147483647-0.5;})(42);
 const axis=k=>Array.from({length:768},(_,i)=>i===k?1:0);
 const vec=(base)=>{const v=base.map(x=>x*0.85+rnd()*0.06);const n=Math.hypot(...v);return Buffer.from(Int8Array.from(v.map(x=>Math.round(x/n*127)))).toString('base64');};
 const sceneOf=t=>/Coral/.test(t)?1:/Chaweng/.test(t)?2:/Hidden/.test(t)?3:/IMG 4711/.test(t)?4:0;
 const runner=async images=>({results:images.map(im=>{const t=Buffer.from(im.data,'base64').toString();const junk=/DSC 0002/.test(t);
  return {id:im.id,scores:[...V.SCENIC.map(()=>junk?0.02:0.2),...V.JUNK.map((_,i)=>junk&&i===0?0.4:0.01)],embedding:vec(axis(junk?9:sceneOf(t)))};})});
 const thumbs=async(ids,photos)=>({images:ids.map(id=>({id,data:Buffer.from(photos[id].file_title).toString('base64')})),errors:[]});
 const visual=await atlasLib.build({boxes:[BOX],areaId:'th-test-atlas',get:fake,now:()=>'2026-12-03T00:00:00Z',vision:{runner,fetchThumbsImpl:thumbs}});
 assert(visual.vision&&!visual.vision.failed&&visual.vision.embedded>=15,JSON.stringify(visual.vision));
 assert(visual.vision.threshold>=V.MIN_THRESHOLD);
 // Vision cache: a second build reuses every model result (no thumbnail, no
 // model call) and yields the same visual decisions; a changed thumbnail or a
 // foreign cache key is recomputed / ignored.
 {
  const cache=V.emptyCache();let calls=0,fetched=0;
  const countRunner=async im=>{calls+=im.length;return runner(im);};
  const countThumbs=async(ids,ph)=>{fetched+=ids.length;return thumbs(ids,ph);};
  const first=await atlasLib.build({boxes:[BOX],areaId:'th-test-atlas',get:fake,now:()=>'2026-12-03T00:00:00Z',vision:{runner:countRunner,fetchThumbsImpl:countThumbs,cache}});
  assert(calls>=15&&cache.map.size===calls&&first.vision.cache_hits===0);
  const before=calls;fetched=0;
  const file=path.join(os.tmpdir(),'luna-vision-cache-'+process.pid+'.jsonl.gz');
  V.saveCache(file,cache);const loaded=V.loadCache(file);
  assert.equal(loaded.map.size,cache.map.size);
  const second=await atlasLib.build({boxes:[BOX],areaId:'th-test-atlas',get:fake,now:()=>'2026-12-03T00:00:00Z',vision:{runner:countRunner,fetchThumbsImpl:countThumbs,cache:loaded}});
  assert.equal(calls,before,'no model call with a full cache');assert.equal(fetched,0,'no thumbnail with a full cache');
  assert.equal(second.vision.cache_hits,cache.map.size);
  const vis=a=>a.places.map(p=>p.links.filter(l=>l.visual_match).map(l=>l.id).sort().join(',')).join('|');
  assert.equal(vis(second),vis(first));assert.equal(second.vision.threshold,first.vision.threshold);
  const [oneId]=loaded.map.keys();loaded.map.get(oneId).u='https://upload.wikimedia.org/changed/500px-X.jpg';
  await atlasLib.build({boxes:[BOX],areaId:'th-test-atlas',get:fake,now:()=>'2026-12-03T00:00:00Z',vision:{runner:countRunner,fetchThumbsImpl:countThumbs,cache:loaded}});
  assert.equal(calls,before+1,'changed thumbnail is recomputed');
  require('node:fs').writeFileSync(file,require('node:zlib').gzipSync(JSON.stringify({schema:1,key:'other-prompts'})+'\n'+JSON.stringify({id:oneId,u:'x',s:[1],e:'AA=='})+'\n'));
  assert.equal(V.loadCache(file).map.size,0,'foreign key ignored');
  require('node:fs').writeFileSync(file,'not gzip');assert.equal(V.loadCache(file).map.size,0,'broken file ignored');
  require('node:fs').rmSync(file,{force:true});
 }
 const vLipa=visual.places.find(p=>p.atlas_place_id==='wd:Q1');
 const byTitle=t=>Object.keys(visual.photos).find(id=>visual.photos[id].file_title===t);
 const dsc1=vLipa.links.find(l=>l.id===byTitle('File:DSC 0001.jpg')),dsc2=byTitle('File:DSC 0002.jpg');
 assert.equal(dsc1.visual_match,true,'unnamed photo resembling named photos of >=2 contributors');
 assert.equal(visual.photos[dsc2].atlas_visual.junk,true,'street photo recognised as junk');
 assert(vLipa.visual_matches>=1);
 const vServed=atlasLib.photosForCandidate(visual,{name:'Lipa Noi Beach',latitude:LIPA[0],longitude:LIPA[1]});
 assert(vServed.photos.some(p=>p.atlas_link==='atlas_geo_pool'&&p.identity_status==='anchor_requires_visual_review'&&/local_visual_match/.test(p.identity_anchors[0])));
 assert(!vServed.photos.some(p=>p.id===dsc2),'junk never served');
 assert(vServed.photos.every(p=>proof.licenseClaim(p)&&p.atlas_visual===undefined),'no embedding leaks into Luna records');
 assert(!vServed.photos.some(p=>/IMG 4711/.test(p.file_title)),'Chaweng Noi anchor is not served for Lipa Noi');

 // Thumbnail pool: parallel workers, a 429 pauses and retries, order kept.
 {let calls=0,first429=true;const ids=Array.from({length:9},(_,i)=>'commons:'+i);
  const ph=Object.fromEntries(ids.map(id=>[id,{preview_url:'https://upload.wikimedia.org/x/720px-'+id+'.jpg'}]));
  const r=await V.fetchThumbs(ids,ph,{sleep:async()=>{},concurrency:3,fetchImpl:async url=>{calls++;
   if(first429&&/commons:4/.test(url)){first429=false;return {status:429,ok:false};}
   return {status:200,ok:true,arrayBuffer:async()=>Buffer.from(url)};}});
  assert.deepEqual(r.images.map(x=>x.id),ids);assert.equal(r.errors.length,0);assert.equal(calls,10);}
 // Flickr via Openverse (simulated): name in title/tags, licence lane of L28.1,
 // counted only with a local visual match (Commons basis or mutual area basis).
 const F=require('./lib/route-luna-photo-atlas-flickr.cjs');
 assert.equal(V.thumbUrl('https://live.staticflickr.com/65535/1234567_abcdef12_b.jpg'),'https://live.staticflickr.com/65535/1234567_abcdef12_z.jpg');
 let ovn=0;
 const ov=(title,user,{license='by',width=1024,tags=[]}={})=>{const id=String(7000000+(++ovn));return {id:'ov-'+id,title,creator:user,creator_url:'https://www.flickr.com/people/'+user+'/',
  foreign_landing_url:'https://www.flickr.com/photos/'+user+'/'+id+'/',url:'https://live.staticflickr.com/65535/'+id+'_abcdef12_b.jpg',thumbnail:'https://api.openverse.org/v1/images/ov-'+id+'/thumb/',
  license,license_version:'2.0',license_url:'https://creativecommons.org/licenses/'+license+'/2.0/',source:'flickr',provider:'flickr',width,height:683,mature:false,tags:tags.map(name=>({name})),indexed_on:'2025-01-01'};};
 const ovData={'Lipa Noi Beach':[ov('Lipa Noi Beach Samui view','anna'),ov('Lipa Noi Beach evening','ben'),ov('Lipa Noi Beach Hidden bar','carl'),
   ov('Lipa Noi Beach','dora',{license:'by-nd'}),ov('Lipa Noi Beach small','eve',{width:500}),ov('Sunset somewhere','fred')],
  'Chaweng Beach':[ov('Chaweng Beach Koh Samui','gus'),ov('Chaweng Beach','hal',{tags:['samui']}),ov('Chaweng Beach morning Samui','ida'),ov('Chaweng Beach','jon')]};
 const ovQueries=[];
 const ovGet=async url=>{const q=new URL(url).searchParams;ovQueries.push(q.get('q'));assert.equal(q.get('source'),'flickr');assert.equal(q.get('license_type'),'commercial');
  return {result_count:(ovData[q.get('q')]||[]).length,results:ovData[q.get('q')]||[]};};
 const withFlickr=await atlasLib.build({boxes:[BOX],areaId:'th-test-atlas',get:fake,now:()=>'2026-12-03T00:00:00Z',vision:{runner,fetchThumbsImpl:thumbs},
  flickr:{get:ovGet,maxQueries:50,areaWords:['samui']}});
 assert(!ovQueries.includes('Ko Samui')&&ovQueries.includes('Lipa Noi Beach'),'settlements and islands are not searched');
 const fLipa=withFlickr.places.find(p=>p.atlas_place_id==='wd:Q1'),fChaweng=withFlickr.places.find(p=>p.atlas_place_id==='wd:Q3');
 const fl=(pl,t)=>pl.links.find(l=>l.link==='atlas_flickr_name'&&withFlickr.photos[l.id].file_title===t);
 assert.equal(fLipa.links.filter(l=>l.link==='atlas_flickr_name').length,3,'by-nd, small and unnamed results dropped');
 assert.equal(fl(fLipa,'Lipa Noi Beach Samui view').visual_match,true);
 assert.equal(fl(fLipa,'Lipa Noi Beach Samui view').visual_basis,'commons_named_photos');
 assert.equal(fl(fLipa,'Lipa Noi Beach Hidden bar').visual_match,false,'a different scene does not count');
 assert(fLipa.visual_matches>vLipa.visual_matches,'Flickr matches raise the photo count');
 assert.equal(fl(fChaweng,'Chaweng Beach Koh Samui').visual_basis,'flickr_mutual_area_named','Chaweng Beach has no Commons photos');
 {
  assert.equal(fl(fChaweng,'Chaweng Beach Koh Samui').visual_match,true,'mutual basis: three area-named contributors agree');
  assert.equal(fl(fChaweng,'Chaweng Beach').visual_match,true,'area named in the tags');
  assert.equal(fChaweng.links.find(l=>withFlickr.photos[l.id].author==='jon').visual_match,false,'no area word: never on the mutual basis');
 }
 const fServed=atlasLib.photosForCandidate(withFlickr,{name:'Lipa Noi Beach',latitude:LIPA[0],longitude:LIPA[1]});
 const fPhoto=fServed.photos.find(p=>p.provider==='openverse_flickr');
 assert(fPhoto&&fPhoto.identity_status==='name_match_requires_visual_review'&&fPhoto.identity_risk_flags.includes('flickr_licence_from_openverse_index_record'));
 assert(require('./lib/route-luna-openverse-flickr.cjs').eligible(fPhoto),'atlas Flickr record keeps the L28.1 licence evidence');
 assert(!fServed.photos.some(p=>/Hidden bar/.test(p.file_title)),'unmatched Flickr photo not served');
 const noVision=await atlasLib.build({boxes:[BOX],areaId:'th-test-atlas',get:fake,now:()=>'2026-12-03T00:00:00Z',flickr:{get:ovGet,maxQueries:50,areaWords:['samui']}});
 assert(!atlasLib.photosForCandidate(noVision,{name:'Lipa Noi Beach',latitude:LIPA[0],longitude:LIPA[1]}).photos.some(p=>p.provider==='openverse_flickr'),'Flickr never served without the visual pass');
 assert.equal(withFlickr.stats.flickr_photos,7);
 // L52 Flickr fill: after the merge, once, small destinations first, only
 // places still lacking photos, same rules and visual basis as in the build.
 {
  const FF=require('./lib/route-luna-photo-atlas-flickr-fill.cjs');
  const base=JSON.parse(JSON.stringify(visual));
  const cities=[{key:'samui',boxes:[BOX],area_words:['samui']}];
  const {todo}=FF.plan(base.places,cities,{maxPlaces:50});
  assert(todo.every(t=>['none','thin'].includes(t.place.tier)&&!['settlement','area'].includes(t.place.kind)),'fill plans only places lacking photos, no towns');
  const before=base.places.find(p=>p.atlas_place_id==='wd:Q3');
  ovQueries.length=0;
  const sum=await FF.fill(base,cities,{get:ovGet,runner,fetchThumbsImpl:thumbs,now:()=>'2026-12-03T00:00:00Z'});
  const after=base.places.find(p=>p.atlas_place_id==='wd:Q3');
  assert(ovQueries.includes('Chaweng Beach')&&!ovQueries.includes('Ko Samui'),'fill searches Chaweng Beach, never the island');
  assert(sum.photos>0&&base.flickr_fill.policy===FF.VERSION,'fill records its summary');
  assert(after.visual_matches>before.visual_matches,'Chaweng Beach gains visually matched Flickr photos');
  assert.equal(after.links.find(l=>l.link==='atlas_flickr_name'&&base.photos[l.id].author==='jon').visual_match,false,'no area word: never on the mutual basis');
  assert(base.places.every(p=>p.atlas_place_id!=='wd:Q3'||p.tier!==before.tier||p.visual_matches>before.visual_matches));
  atlasLib.verify(base);FF.checkAtlas(base);
  const s2=FF.plan([{atlas_place_id:'x',label:'Xa Chiềng Châu',kind:'site',tier:'none',types:['Q2389082'],links:[],latitude:BOX[0]+0.001,longitude:BOX[1]+0.001}],cities);
  assert.equal(s2.todo.length,0,'communes and other non-visitor types are not searched');
  const two=[{key:'big',boxes:[[0,0,1,1]],area_words:[]},{key:'small',boxes:[[2,2,3,3]],area_words:[]}];
  const mk=(id,lat,tier,sitelinks=0)=>({atlas_place_id:id,label:'Place '+id,kind:'site',tier,types:[],links:[],latitude:lat,longitude:lat,sitelinks});
  const pl=[...Array.from({length:FF.BIG_CITY_READY},(_,i)=>mk('r'+i,0.5,'rich')),mk('b1',0.5,'none',30),mk('b2',0.5,'none',20),mk('s1',2.5,'none',1),mk('s2',2.5,'thin',2)];
  assert.deepEqual(FF.plan(pl,two).todo.map(t=>t.place.atlas_place_id),['s2','s1','b1','b2'],'small destinations first, big cities last, famous first');
  assert.deepEqual(FF.plan(pl,two,{maxPlaces:2}).todo.map(t=>t.place.atlas_place_id),['s2','s1'],'the cap keeps the small destinations');
 }

 // replay on a synthetic archive
 const arch=path.join(tmp,'arch','run','places','001');fs.mkdirSync(arch,{recursive:true});
 const acceptedId=served.photos[1].id;
 fs.writeFileSync(path.join(arch,'pool.json'),JSON.stringify({candidates:[{name:'Lipa Noi Beach',latitude:LIPA[0],longitude:LIPA[1]}]}));
 fs.writeFileSync(path.join(arch,'place-result.json'),JSON.stringify({status:'ready_for_import'}));
 fs.writeFileSync(path.join(arch,'paid-calls.json'),JSON.stringify({entries:{a:{kind:'visual_review',cost_usd:0.005,response:{output:{photos:[{id:acceptedId,identity_likely:true}]}}}}}));
 const r=replay.report([atlas],[path.join(tmp,'arch')]);
 assert.equal(r.places,1);assert.equal(r.criteria_results.K1.pass,true);assert.equal(r.criteria_results.K2.value,1);
 assert.equal(r.rows[0].tier,'rich');
 fs.rmSync(tmp,{recursive:true,force:true});
 // Parallel windows: merging two window atlases unions the links of a shared place.
 {const mk=(links,box)=>({schema:1,version:atlasLib.VERSION,area_id:'x-merge',boxes:[box],built_at:'t',complete:true,stats:{requests:1},publication_allowed:false,clusters:[],
  photos:{'commons:A':{license:'CC-BY-4.0',license_metadata_status:'plausible_license_metadata_needs_human_check',author:'A'},'commons:B':{license:'CC-BY-4.0',license_metadata_status:'plausible_license_metadata_needs_human_check',author:'B'}},
  places:[{atlas_place_id:'wd:Q1',label:'L',labels:{},latitude:1,longitude:1,kind:'site',links}]});
  const m=atlasLib.merge([mk([{id:'commons:A',link:'atlas_category'}],[0,0,2,2]),mk([{id:'commons:B',link:'atlas_geo_name'}],[1,1,3,3])]);
  assert.equal(m.places.length,1);assert.equal(m.places[0].strong_photos,2);assert.equal(m.boxes.length,2);assert.equal(m.complete,true);atlasLib.verify(m);
  assert.equal(atlasLib.merge([mk([],[0,0,1,1]),{...mk([],[1,1,2,2]),complete:false}]).complete,false);}
 {
  // Ways come back with bounds only ('out tags center bb'): the centre comes from the bounds.
  const w=atlasLib.osmFeature({type:'way',id:7,tags:{name:'หาดเฉวงน้อย','name:en':'Chaweng Noi Beach',natural:'beach'},bounds:{minlat:9.50,minlon:100.06,maxlat:9.51,maxlon:100.07}});
  assert(w&&w.latitude===9.505&&w.longitude===100.065&&w.kind==='nature'&&w.labels.en==='Chaweng Noi Beach','an OSM way (beach area) is kept');
  // OSM names complete a Wikidata place that lacks an English label.
  const ps=[{atlas_place_id:'wd:Q1',qid:'Q1',label:'หาดละไม',labels:{th:'หาดละไม'},aliases:[],latitude:9.47,longitude:100.05,kind:'nature',files:[],categories:[]}];
  atlasLib.mergeOsm(ps,[atlasLib.osmFeature({type:'way',id:8,tags:{name:'หาดละไม','name:en':'Lamai Beach',wikidata:'Q1',natural:'beach'},bounds:{minlat:9.46,minlon:100.04,maxlat:9.48,maxlon:100.06}})]);
  assert.equal(ps[0].labels.en,'Lamai Beach');assert.equal(ps[0].labels.th,'หาดละไม');assert.equal(ps.length,1);
  // imageinfo batches stay below the URL limit (HTTP 414 at the Bodensee).
  const long=Array.from({length:50},(_,i)=>'File:'+'Sehr langer Dateiname mit vielen Wörtern über eine Burg am Bodensee '.repeat(3)+i+'.jpg');
  const bs=atlasLib.imageInfoBatches(long);
  assert(bs.length>1&&bs.every(b=>b.length<=50)&&bs.flat().length===50,'long titles split into several requests');
  assert.equal(atlasLib.imageInfoBatches(['File:a.jpg','File:b.jpg']).length,1);
  assert.equal(atlasLib.timeoutFor(atlasLib.overpassUrl([47.6,8.8,47.8,9.25])),190000);assert.equal(atlasLib.timeoutFor('https://commons.wikimedia.org/w/api.php'),45000);
 }
 {
  // Name variants: titles and Flickr say "Chaweng Noi Beach", OSM says "Haad Chaweng Noi".
  assert.deepEqual(atlasLib.searchTerms({label:'Haad Chaweng Noi',labels:{th:'หาดเฉวงน้อย'},aliases:[]}),['Chaweng Noi Beach','Haad Chaweng Noi']);
  assert.deepEqual(atlasLib.searchTerms({label:'Ao Thong Krut',labels:{},aliases:[]}),['Thong Krut Bay','Ao Thong Krut']);
  assert.deepEqual(atlasLib.searchTerms({label:'Wat',labels:{},aliases:[]}),[]);
  // Commons title hits: full multi-word name AND an area word; never a single word ("Seepark").
  const rows=[{title:'File:Chaweng Noi Beach, Koh Samui (1).jpg'},{title:'File:Chaweng Noi Beach Phuket.jpg'},{title:'File:Chaweng Beach, Koh Samui.jpg'}];
  assert.deepEqual(atlasLib.commonsNameHits(rows,'Chaweng Noi Beach',['samui']),['File:Chaweng Noi Beach, Koh Samui (1).jpg']);
  assert.deepEqual(atlasLib.commonsNameHits([{title:'File:Seepark Kressbronn 1.jpg'}],'Seepark',['kressbronn']),[]);
  assert.deepEqual(atlasLib.commonsNameHits(rows,'Chaweng Noi Beach',[]),[]);
  // Built atlas: the coordinate-less title hit joins Chaweng Noi Beach as a strong link
  // (only places with fewer than 3 named photos are searched).
  const cs=await atlasLib.build({boxes:[BOX],areaId:'th-test-atlas',get:fake,now:()=>'2026-12-03T00:00:00Z',areaWords:['samui']});
  const noi=cs.places.find(p=>p.atlas_place_id==='wd:Q2');
  const named=noi.links.filter(l=>l.link==='atlas_commons_name').map(l=>cs.photos[l.id].file_title);
  assert.equal(named.length,1);assert(/Koh Samui/.test(named[0]));
  assert.equal(cs.commons_name_search.files,1);assert.equal(cs.complete,true);
  assert(noi.links.some(l=>l.link==='atlas_geo_name'),'the geotagged drone photo keeps its stronger geo link');
  // Overpass mirrors: the main server failing does not lose the window.
  const tried=[];
  const mirrorGet=async url=>{const h=new URL(url).hostname;if(/overpass/.test(h)){tried.push(h);if(h==='overpass-api.de')throw Error('fetch failed');return fake(url.replace(h,'overpass-api.de'));}return fake(url);};
  const mir=await atlasLib.build({boxes:[BOX],areaId:'th-test-atlas',get:mirrorGet,now:()=>'2026-12-03T00:00:00Z'});
  assert.deepEqual(tried,['overpass-api.de','overpass.private.coffee'],'next mirror after a failure');
  assert.equal(mir.complete,true);assert(mir.places.some(p=>p.atlas_place_id==='osm:node/12'),'OSM place from the mirror');
  const dead=async url=>{if(/overpass/.test(new URL(url).hostname))throw Error('fetch failed');return fake(url);};
  const lost=await atlasLib.build({boxes:[BOX],areaId:'th-test-atlas',get:dead,now:()=>'2026-12-03T00:00:00Z'});
  assert.equal(lost.complete,false);assert(/overpass-api\.de.*private\.coffee.*kumi/.test(lost.stats.errors[0]),'all mirrors named in the error');
  assert.equal(atlasLib.timeoutFor(atlasLib.overpassUrl([47.6,8.8,47.8,9.25],atlasLib.OVERPASS_ENDPOINTS[1])),190000);
  // Wait budget per host: a blocked Overpass never uses up the Commons budget.
  const c=atlasLib.makeGetter({fetchImpl:async u=>/overpass/.test(u)?{status:503,headers:{get:()=>null}}:{status:200,ok:true,headers:{get:()=>null},json:async()=>({ok:1})},
   sleep:async()=>{},gapMs:0,maxWaitTotalMs:60000,maxAttempts:9});
  await assert.rejects(c.get('https://overpass-api.de/api/interpreter?data=x'),/wait budget/);
  let first=true;
  const c2=atlasLib.makeGetter({fetchImpl:async u=>/overpass/.test(u)?{status:503,headers:{get:()=>null}}:(first?(first=false,{status:503,headers:{get:()=>null}}):{status:200,ok:true,headers:{get:()=>null},json:async()=>({ok:1})}),
   sleep:async()=>{},gapMs:0,maxWaitTotalMs:60000,maxAttempts:9});
  await assert.rejects(c2.get('https://overpass-api.de/api/interpreter?data=x'),/wait budget/);
  assert.deepEqual(await c2.get('https://commons.wikimedia.org/w/api.php?x=3'),{ok:1},'Commons still has its own budget');
  // Equal name score: photos beat distance (R13 Choeng Mon Beach).
  const tie={places:[{atlas_place_id:'wd:Q9',label:'Choeng Mon',labels:{th:'หาดเชิงมน'},aliases:[],latitude:9.574,longitude:100.081,kind:'nature',strong_photos:0,visual_matches:0},
   {atlas_place_id:'osm:way/9',label:'Choeng Mon Beach',labels:{},aliases:[],latitude:9.558,longitude:100.084,kind:'nature',strong_photos:2,visual_matches:0}]};
  assert.equal(atlasLib.lookup(tie,{name:'Choeng Mon Beach',original_name:'หาดเชิงมน',latitude:9.574,longitude:100.08}).place.atlas_place_id,'osm:way/9');
  tie.places[1].strong_photos=0;
  assert.equal(atlasLib.lookup(tie,{name:'Choeng Mon Beach',original_name:'หาดเชิงมน',latitude:9.574,longitude:100.08}).place.atlas_place_id,'wd:Q9','photo tie: the nearer place');
  // Names written together ("Samui, ChawengNoi (2014 febr.)") are named geo links.
  const gl=atlasLib.linkGeoFiles([{atlas_place_id:'x:1',label:'Chaweng Noi Beach',labels:{},aliases:[],latitude:9.5,longitude:100.05,kind:'nature'}],
   [{title:'File:Samui, ChawengNoi (2014 febr.) - panoramio (3).jpg',lat:9.501,lon:100.05},{title:'File:Samui 2014 - panoramio.jpg',lat:9.501,lon:100.05}]);
  assert.deepEqual(gl.get('x:1').map(l=>l.link),['atlas_geo_name','atlas_geo_anchor']);
  // Flickr: the next term only when the first found nothing.
  const qs=[];const F=require('./lib/route-luna-photo-atlas-flickr.cjs');
  const pl=[{atlas_place_id:'osm:way/1',label:'Haad Chaweng Noi',labels:{},aliases:[],kind:'nature',tier:'none',links:[]}];
  await F.apply(pl,{},{get:async u=>{qs.push(new URL(u).searchParams.get('q'));return {results:[]};},stubOf:p=>({name:p.label,aliases:[]}),termsOf:p=>atlasLib.searchTerms(p)});
  assert.deepEqual(qs,['Chaweng Noi Beach','Haad Chaweng Noi']);
  // Openverse wait budget: a rate-limited Openverse ends the Flickr step after
  // the budget instead of holding the window for hours (GE 2026-12-19).
  {
   let calls=0;const slept=[];
   const g=F.makeGetter({getImpl:async()=>{calls++;throw Object.assign(Error('Openverse HTTP 429'),{http_status:429});},sleep:async ms=>{slept.push(ms);},gapMs:0,waitBudgetMs:60000});
   const many=Array.from({length:30},(_,i)=>({atlas_place_id:'osm:node/'+i,label:'Place number '+i,labels:{},aliases:[],kind:'nature',tier:'none',links:[]}));
   const sum=await F.apply(many,{},{get:g.get,stubOf:p=>({name:p.label,aliases:[]})});
   assert.equal(sum.stopped,'wait_budget','budget ends the Flickr step');
   assert.ok(g.stats.waited_ms<=60000,'never waits past the budget');
   assert.ok(calls<=4,'a handful of requests, not 30 places x 5 attempts');
   const far=F.makeGetter({getImpl:async()=>{throw Object.assign(Error('backoff'),{code:'FREE_IMAGE_PROVIDER_BACKOFF',free_image_retry_at:Date.now()+3600000});},sleep:async()=>{},gapMs:0,waitBudgetMs:120000});
   await assert.rejects(far.get('https://api.openverse.org/v1/images/?q=x'),e=>e.code==='OPENVERSE_WAIT_BUDGET');
   assert.equal(far.stats.waited_ms,0,'a backoff beyond the budget is not waited for');
   assert.equal(F.DEFAULT_WAIT_BUDGET_MS,600000);
  }
 }
 // World tiles (release world-commons-geo) replace the Commons file geosearch:
 // same places and photo counts, no file geosearch; a missing tile falls back.
 {
  const W=require('./lib/route-luna-world-geo.cjs'),zlib=require('node:zlib');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'luna-atlas-world-'));
  try{
   const byTile=new Map();
   geoFiles.forEach((f,i)=>{const t=W.superTile(...f.at);byTile.set(t,[...(byTile.get(t)||[]),[f.at[0],f.at[1],'1','',5000+i,f.title.replace(/^File:/u,'').replace(/ /gu,'_')].join('\t')]);});
   assert.deepEqual(W.tilesFor([BOX]),['n0_e100','n0_e90'],'the test window spans two tiles');
   for(const t of W.tilesFor([BOX]))fs.writeFileSync(path.join(dir,W.fileName(t)),zlib.gzipSync((byTile.get(t)||[]).join('\n')+'\n'));
   const noFileGeo=async url=>{const q=new URL(url).searchParams;if(q.get('list')==='geosearch'&&q.get('gsnamespace')==='6')throw Error('file geosearch with world tiles');return fake(url);};
   const tiles=await atlasLib.build({boxes:[BOX],areaId:'th-test-atlas',get:noFileGeo,now:()=>'2026-12-03T00:00:00Z',worldGeo:dir});
   const counts=a=>Object.fromEntries(a.places.map(p=>[p.atlas_place_id,p.strong_photos]));
   assert.deepEqual(counts(tiles),counts(atlas),'world tiles give the same places and photos as the geosearch');
   assert.equal(tiles.stats.world_geo.rows,geoFiles.length);
   // Order independence: the same rows in reverse order give the same links.
   for(const t of W.tilesFor([BOX]))fs.writeFileSync(path.join(dir,W.fileName(t)),zlib.gzipSync([...(byTile.get(t)||[])].reverse().join('\n')+'\n'));
   const reversed=await atlasLib.build({boxes:[BOX],areaId:'th-test-atlas',get:noFileGeo,now:()=>'2026-12-03T00:00:00Z',worldGeo:dir});
   const linkSet=a=>JSON.stringify(a.places.map(p=>[p.atlas_place_id,p.links.map(l=>l.id+':'+l.link)]));
   assert.equal(linkSet(reversed),linkSet(tiles),'atlas links do not depend on the order of the position rows');
   const before=geoCalls;
   const empty=fs.mkdtempSync(path.join(os.tmpdir(),'luna-atlas-world-empty-'));
   fs.copyFileSync(path.join(dir,W.fileName('n0_e90')),path.join(empty,W.fileName('n0_e90')));  // one of two tiles only
   const fallback=await atlasLib.build({boxes:[BOX],areaId:'th-test-atlas',get:fake,now:()=>'2026-12-03T00:00:00Z',worldGeo:empty});
   fs.rmSync(empty,{recursive:true,force:true});
   assert(geoCalls>before,'missing tile: geosearch fallback');assert.equal(fallback.stats.world_geo,undefined);
   assert.deepEqual(counts(fallback),counts(atlas));
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
 }
 // Category tiles (release world-commons-cats) replace the category member
 // requests: same places and photos, no categorymembers request; a category
 // not in the tiles (or larger than 500) is still asked from the API.
 {
  const zlib=require('node:zlib'),WC=require('./lib/route-luna-world-cats.cjs');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'luna-atlas-cats-'));
  try{
   const rows=['Lipa_Noi_Beach\tS\tSeepark_Freiburg','Lipa_Noi_Beach\tS\tLipa_Noi_Beach_at_night','Lipa_Noi_Beach\tF\tSamui_west_coast_1.jpg','Lipa_Noi_Beach\tF\tSamui_west_coast_2.jpg',
    'Lipa_Noi_Beach_at_night\tF\tNight_shore.jpg','Coral_Cove_Beach\tF\tCoral_Cove_1.jpg','Coral_Cove_Beach\tF\tCoral_Cove_2.jpg','Coral_Cove_Beach\tF\tCoral_Cove_3.jpg'];
   fs.writeFileSync(path.join(dir,WC.fileName('n0_e90')),zlib.gzipSync(rows.join('\n')+'\n'));
   fs.writeFileSync(path.join(dir,WC.fileName('n0_e100')),zlib.gzipSync(''));
   let members=0;
   const noMembers=async url=>{const q=new URL(url).searchParams;if(q.get('list')==='categorymembers'){members++;if(q.get('cmtitle')!=='Category:Chaweng Noi Beach')throw Error('category request with tiles: '+q.get('cmtitle'));}return fake(url);};
   const counts=a=>Object.fromEntries(a.places.map(p=>[p.atlas_place_id,p.strong_photos]));
   const withCats=await atlasLib.build({boxes:[BOX],areaId:'th-test-atlas',get:noMembers,now:()=>'2026-12-03T00:00:00Z',worldCats:dir});
   assert.deepEqual(counts(withCats),counts(atlas),'category tiles give the same places and photos');
   assert(withCats.stats.world_cats.answers_from_tiles>=3);
   // Large category marker -> API.
   fs.writeFileSync(path.join(dir,WC.fileName('n0_e90')),zlib.gzipSync(rows.filter(r=>!r.startsWith('Coral')).concat('Coral_Cove_Beach\tL\t').join('\n')+'\n'));
   let asked=[];
   const track=async url=>{const q=new URL(url).searchParams;if(q.get('list')==='categorymembers')asked.push(q.get('cmtitle'));return fake(url);};
   const large=await atlasLib.build({boxes:[BOX],areaId:'th-test-atlas',get:track,now:()=>'2026-12-03T00:00:00Z',worldCats:dir});
   assert(asked.includes('Category:Coral Cove Beach')&&!asked.includes('Category:Lipa Noi Beach'),'only the large category goes to the API');
   assert.deepEqual(counts(large),counts(atlas));
   // Tiles without exact subcategory order (built before sortkey_bytes): a
   // category with more qualifying subcategories than are read goes to the API.
   const five=['Lipa_Noi_Beach_north','Lipa_Noi_Beach_south','Lipa_Noi_Beach_pier','Lipa_Noi_Beach_temple'].map(t=>'Lipa_Noi_Beach\tS\t'+t);
   fs.writeFileSync(path.join(dir,WC.fileName('n0_e90')),zlib.gzipSync(rows.concat(five).join('\n')+'\n'));asked=[];
   const unordered=await atlasLib.build({boxes:[BOX],areaId:'th-test-atlas',get:track,now:()=>'2026-12-03T00:00:00Z',worldCats:dir});
   assert(asked.includes('Category:Lipa Noi Beach')&&!asked.includes('Category:Coral Cove Beach'),'unreliable order + more than 4 subcategories -> API');
   assert.equal(unordered.stats.world_cats.api_for_subcategory_order,1);assert.deepEqual(counts(unordered),counts(atlas));
   fs.writeFileSync(path.join(dir,'world-cats-manifest.json'),JSON.stringify({sortkey_bytes:true}));asked=[];
   const ordered=await atlasLib.build({boxes:[BOX],areaId:'th-test-atlas',get:track,now:()=>'2026-12-03T00:00:00Z',worldCats:dir});
   assert(!asked.includes('Category:Lipa Noi Beach'),'exact order: answered from the tiles');assert.equal(ordered.stats.world_cats.exact_order,true);
   fs.writeFileSync(path.join(dir,WC.fileName('n0_e90')),zlib.gzipSync(rows.join('\n')+'\n'));
   fs.rmSync(path.join(dir,WC.fileName('n0_e100')));asked=[];
   const missing=await atlasLib.build({boxes:[BOX],areaId:'th-test-atlas',get:track,now:()=>'2026-12-03T00:00:00Z',worldCats:dir});
   assert(asked.includes('Category:Lipa Noi Beach'),'missing tile: API for all');assert.equal(missing.stats.world_cats,undefined);
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
 }
 // L41 inside Luna: activities are ordinary atlas places with a fixed lead share.
 {
  const X=atlasLib;
  assert.equal(X.experienceOf({name:'Boulderwelt Ost',sport:'climbing',leisure:'sports_centre'}),'climbing');
  assert.equal(X.experienceOf({name:'Tierpark Hellabrunn',tourism:'zoo'}),'zoo');
  assert.equal(X.experienceOf({name:'Kanu-Club Turngemeinde e.V.',sport:'canoe'}),false,'member club dropped');
  assert.equal(X.experienceOf({name:'Karate Team Bodensee',sport:'climbing',leisure:'sports_centre'}),false);
  assert.equal(X.experienceOf({name:'Halle',sport:'karting',access:'members'}),false);
  assert.equal(X.experienceOf({name:'Dom',amenity:'place_of_worship'}),null,'ordinary places unchanged');
  assert.equal(X.experienceOf({name:'Café',amenity:'cafe'}),null,'cafés stay out');
  assert.equal(X.osmFeature({type:'node',id:1,lat:48.1,lon:11.5,tags:{name:'Kanu-Club Turngemeinde e.V.',sport:'canoe'}}),null);
  const f=X.osmFeature({type:'node',id:2,lat:48.1,lon:11.5,tags:{name:'Kartbahn Alemannenring',sport:'karting',wikimedia_commons:'File:Kart.jpg'}});
  assert.equal(f.experience,'karting'); assert.deepEqual(f.files,['File:Kart.jpg']);
  assert.equal(X.osmFeature({type:'node',id:3,lat:48.1,lon:11.5,tags:{name:'Schloss',historic:'castle'}}).experience,undefined);
  const url=decodeURIComponent(X.overpassUrl([47,9,48,10]));
  assert.match(url,/nwr\["name"\]\["leisure"="escape_game"\]\(47,9,48,10\);/); assert.doesNotMatch(url,/amenity"="cafe/);
  const places=[]; X.mergeOsm(places,[f]); assert.equal(places[0].experience,'karting');
  const host=[{atlas_place_id:'wd:Q9',qid:'Q9',label:'Bodensee-Therme',labels:{},aliases:[],latitude:47.6,longitude:9.4,kind:'site',files:[],categories:[]}];
  X.mergeOsm(host,[{...f,name:'Bodensee-Therme',wikidata:'Q9',experience:'water_park',latitude:47.6,longitude:9.4}]);
  assert.equal(host[0].experience,'water_park','activity marker attaches to the Wikidata place');
  // Lead share: 25 sights outrank 6 activities; 4 of 20 leads are activities, no more.
  const mk=(i,exp,strong)=>({atlas_place_id:'p'+i,qid:null,label:'Ort Nummer '+i,labels:{},kind:'site',tier:X.TIERS.RICH,strong_photos:strong,sitelinks:exp?0:30,latitude:47.6,longitude:9.4,...(exp?{experience:'climbing'}:{})});
  const plain={places:Array.from({length:25},(_,i)=>mk(i,false,20))};
  const before=X.promptLeads(plain);
  assert.equal(before.length,20); assert(before.every(l=>!l.experience));
  const mixed={places:[...plain.places,...Array.from({length:6},(_,i)=>mk(100+i,true,8))]};
  const leadsMixed=X.promptLeads(mixed);
  assert.equal(leadsMixed.length,20); assert.equal(leadsMixed.filter(l=>l.experience).length,4);
  assert.deepEqual(leadsMixed.filter(l=>!l.experience).map(l=>l.name),before.slice(0,16).map(l=>l.name),'the best sights keep their places');
  const thin={places:[...plain.places,{...mk(200,true,1),tier:X.TIERS.THIN}]};
  assert.deepEqual(X.promptLeads(thin),before,'an activity without enough free photos is never a lead');
 }
 console.log('L31 photo atlas verified: geometry, quadtree, Wikidata/Commons places, linking, lookup, Luna records, marker, pinning, free screen, activities (L41), replay ('+geoCalls+' simulated geosearch calls, '+providerCalls+' provider calls in screen)');
})().catch(e=>{console.error(e.stack||e);process.exitCode=1;});

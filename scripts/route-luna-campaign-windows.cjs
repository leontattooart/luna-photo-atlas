#!/usr/bin/env node
'use strict';
// L32 window pre-assignment from the L31 photo atlas (FREE: no provider call,
// no AI, no network). Cuts the atlas area into campaign windows so that every
// fixed-five package gets its own area with enough photo-ready places, and the
// campaign starts where the free photos are.
//
//   node scripts/route-luna-campaign-windows.cjs --atlas A.json [--atlas B.json]
//     --out windows.json [--region NAME] [--exclude names.json]
//     [--max-leads 12] [--min-leads 3] [--target 500]
//
// Method: the photo-ready places (same rule as the package prompt leads,
// lib isLead) are split recursively along the longer side at the median until
// a cell holds at most --max-leads places. Cells are disjoint by construction;
// each window box is the leads' bounding box plus a small margin, clipped to
// its cell, so no place can lie in two windows. Windows with fewer than
// --min-leads places are dropped (reported), the rest are ordered by their
// free photos, so the orchestrator (which takes windows in file order) starts
// with the best areas. Output: windows for the campaign approval file plus a
// German summary (<out>.md). publication_allowed stays false.
const fs=require('node:fs'),path=require('node:path');
const A=require('./lib/route-luna-photo-atlas.cjs');
const MAX_WINDOWS=400,MAX_DEPTH=24,MIN_CELL_KM=1;
const KM_PER_DEG=111.32;
function metres(lat1,lon1,lat2,lon2){
 const r=Math.PI/180,a=Math.sin((lat2-lat1)*r/2)**2+Math.cos(lat1*r)*Math.cos(lat2*r)*Math.sin((lon2-lon1)*r/2)**2;
 return 2*6371000*Math.asin(Math.sqrt(a));
}
const widthKm=([s,w,n,e])=>(e-w)*KM_PER_DEG*Math.cos((s+n)/2*Math.PI/180),heightKm=([s,,n])=>(n-s)*KM_PER_DEG;
function extentOf(boxes){
 return [Math.min(...boxes.map(b=>b[0])),Math.min(...boxes.map(b=>b[1])),Math.max(...boxes.map(b=>b[2])),Math.max(...boxes.map(b=>b[3]))];
}
// Leads of one or more atlases. One place often has several atlas entries
// (Wikidata, OSM, Commons category): the same name within 1.5 km counts once,
// the entry with the most photos wins.
const plain=x=>String(x||'').normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();
function leadsOf(atlases,{exclude=[]}={}){
 const all=[];
 for(const atlas of atlases){const sameAsTown=A.townNames(atlas);
  for(const p of atlas.places)if(A.isLead(p,{sameAsTown})&&!A.isExcluded(exclude,p))all.push(p);}
 all.sort((a,b)=>A.leadScore(b)-A.leadScore(a));
 const seen=new Set(),byName=new Map(),out=[];
 for(const p of all){
  const key=p.qid||p.atlas_place_id;if(seen.has(key))continue;seen.add(key);
  const name=plain(p.label),same=byName.get(name)||[];
  if(same.some(q=>metres(p.latitude,p.longitude,q.latitude,q.longitude)<=1500))continue;
  byName.set(name,[...same,p]);out.push(p);
 }
 return out;
}
// Recursive median split of a cell; returns [{cell,leads}] with disjoint cells.
function splitCells(cell,leads,{maxLeads=12,depth=0}={}){
 if(leads.length<=maxLeads||depth>=MAX_DEPTH)return [{cell,leads}];
 const lonAxis=widthKm(cell)>=heightKm(cell);
 if(Math.max(widthKm(cell),heightKm(cell))<MIN_CELL_KM*2)return [{cell,leads}];
 const coord=p=>lonAxis?p.longitude:p.latitude;
 const sorted=[...leads].sort((a,b)=>coord(a)-coord(b));
 // Cut between two DIFFERENT coordinates nearest the median, so no lead lies on
 // the cut line (two places on one spot, e.g. castle and hill, stay together).
 const mid=Math.floor(sorted.length/2);
 let at=-1;
 for(let d=0;d<sorted.length&&at<0;d++)for(const i of [mid-d,mid+d])
  if(at<0&&i>=1&&i<sorted.length&&coord(sorted[i-1])<coord(sorted[i]))at=i;
 if(at<0)return [{cell,leads}];
 const cut=(coord(sorted[at-1])+coord(sorted[at]))/2;
 const lo=lonAxis?[cell[0],cell[1],cell[2],cut]:[cell[0],cell[1],cut,cell[3]];
 const hi=lonAxis?[cell[0],cut,cell[2],cell[3]]:[cut,cell[1],cell[2],cell[3]];
 const a=leads.filter(p=>coord(p)<cut),b=leads.filter(p=>coord(p)>=cut);
 if(!a.length||!b.length)return [{cell,leads}];
 return [...splitCells(lo,a,{maxLeads,depth:depth+1}),...splitCells(hi,b,{maxLeads,depth:depth+1})];
}
// Leads' bounding box plus margin (about 1 km), never beyond the own cell.
function windowBox(cell,leads,marginDeg=0.01){
 const s=Math.min(...leads.map(p=>p.latitude)),n=Math.max(...leads.map(p=>p.latitude));
 const w=Math.min(...leads.map(p=>p.longitude)),e=Math.max(...leads.map(p=>p.longitude));
 // Exact cell edges (no rounding): a lead on a cut line stays in its own window.
 const box=[Math.max(cell[0],s-marginDeg),Math.max(cell[1],w-marginDeg),Math.min(cell[2],n+marginDeg),Math.min(cell[3],e+marginDeg)];
 return box;
}
// Name of the window: the nearest settlement of the atlas (any tier).
function cityOf(atlases,box,fallback){
 const lat=(box[0]+box[2])/2,lon=(box[1]+box[3])/2;
 let best=null,bestD=Infinity;
 for(const atlas of atlases)for(const p of atlas.places){
  if(p.kind!=='settlement')continue;
  const d=metres(lat,lon,p.latitude,p.longitude);
  if(d<bestD){bestD=d;best=p;}
 }
 return best&&bestD<=25000?best.label:fallback;
}
function plan(atlases,{region=null,exclude=[],maxLeads=12,minLeads=3,target=null}={}){
 if(!atlases.length)throw Error('Window pre-assignment needs at least one atlas');
 for(const a of atlases)if(!Array.isArray(a?.places)||!Array.isArray(a?.boxes))throw Error('Not a photo atlas: '+(a?.area_id||'?'));
 if(!(Number.isInteger(maxLeads)&&maxLeads>=5&&maxLeads<=40))throw Error('--max-leads must be 5..40');
 if(!(Number.isInteger(minLeads)&&minLeads>=1&&minLeads<=maxLeads))throw Error('--min-leads must be 1..max-leads');
 const boxes=atlases.flatMap(a=>a.boxes),leads=leadsOf(atlases,{exclude});
 const regionName=region||atlases.map(a=>a.area_id.replace(/-photo-atlas$/u,'')).join('+');
 const cells=leads.length?splitCells(extentOf(boxes),leads,{maxLeads}):[];
 const scored=cells.map(c=>({...c,score:c.leads.reduce((s,p)=>s+A.leadScore(p),0)}));
 const kept=scored.filter(c=>c.leads.length>=minLeads).sort((a,b)=>b.score-a.score||b.leads.length-a.leads.length);
 const dropped=scored.filter(c=>c.leads.length<minLeads);
 const over=kept.splice(MAX_WINDOWS);
 const windows=kept.map((c,i)=>{
  const box=windowBox(c.cell,c.leads),id='w'+String(i+1).padStart(3,'0');
  return {id,region:regionName,city:cityOf(atlases,box,regionName+' '+id),boxes:[box],
   atlas_leads:c.leads.length,rich:c.leads.filter(p=>p.tier===A.TIERS.RICH).length,
   free_photos:c.leads.reduce((s,p)=>s+p.strong_photos+(p.visual_matches||0),0),
   top:c.leads.sort((a,b)=>A.leadScore(b)-A.leadScore(a)).slice(0,5).map(p=>p.label)};
 });
 const inWindows=windows.reduce((s,w)=>s+w.atlas_leads,0);
 const summary={atlases:atlases.map(a=>a.area_id),leads:leads.length,leads_in_windows:inWindows,windows:windows.length,
  dropped_windows:dropped.length,dropped_leads:dropped.reduce((s,c)=>s+c.leads.length,0)+over.reduce((s,c)=>s+c.leads.length,0),
  over_limit_windows:over.length,max_leads:maxLeads,min_leads:minLeads,excluded_names:exclude.length,
  target,enough_leads_for_target:target?inWindows>=target:null};
 return {schema:1,kind:'luna_campaign_windows',built_at:new Date().toISOString(),summary,windows,publication_allowed:false};
}
function markdown(out){
 const s=out.summary,lines=['# Suchgebiete aus dem Fotoatlas','',
  '| | |','|---|---|','| Atlas | '+s.atlases.join(', ')+' |','| Fotoreife Orte | '+s.leads+' |',
  '| Davon in Suchgebieten | '+s.leads_in_windows+' |','| Suchgebiete | '+s.windows+' |',
  '| Verworfen (zu wenige Orte) | '+s.dropped_windows+' Gebiete, '+s.dropped_leads+' Orte |',''];
 if(s.target)lines.push(s.enough_leads_for_target?'Genug fotoreife Orte für das Ziel von '+s.target+' Karten.'
  :'**Achtung:** nur '+s.leads_in_windows+' fotoreife Orte für ein Ziel von '+s.target+' Karten. Ein größeres Gebiet oder ein Atlas mehr ist nötig.','');
 lines.push('| Gebiet | Ort | Fotoreife Orte | davon reich | freie Fotos | Beispiele |','|---|---|---|---|---|---|');
 for(const w of out.windows)lines.push('| '+w.id+' | '+w.city+' | '+w.atlas_leads+' | '+w.rich+' | '+w.free_photos+' | '+w.top.slice(0,3).join(', ')+' |');
 return lines.join('\n')+'\n';
}
function arg(args,flag,def){const i=args.indexOf(flag);return i<0?def:args[i+1];}
function main(args){
 const files=args.flatMap((a,i)=>a==='--atlas'?[args[i+1]]:[]),out=arg(args,'--out');
 if(!files.length||!out)throw Error('Usage: --atlas FILE [--atlas FILE] --out FILE [--region NAME] [--exclude names.json] [--max-leads N] [--min-leads N] [--target N]');
 const exclude=arg(args,'--exclude')?JSON.parse(fs.readFileSync(arg(args,'--exclude'),'utf8')):[];
 if(!Array.isArray(exclude))throw Error('--exclude must be a JSON array of names or QIDs');
 const result=plan(files.map(f=>JSON.parse(fs.readFileSync(f,'utf8'))),{region:arg(args,'--region',null),exclude,
  maxLeads:Number(arg(args,'--max-leads','12')),minLeads:Number(arg(args,'--min-leads','3')),target:arg(args,'--target')?Number(arg(args,'--target')):null});
 fs.mkdirSync(path.dirname(path.resolve(out)),{recursive:true});
 fs.writeFileSync(out,JSON.stringify(result,null,1)+'\n');
 fs.writeFileSync(out.replace(/\.json$/u,'')+'.md',markdown(result));
 console.log(JSON.stringify(result.summary));
 return result;
}
if(require.main===module){try{main(process.argv.slice(2));}catch(e){console.error(e.message);process.exit(1);}}
module.exports={leadsOf,splitCells,windowBox,cityOf,plan,markdown,main};

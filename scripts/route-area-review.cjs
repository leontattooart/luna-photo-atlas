#!/usr/bin/env node
'use strict';
// Offline area research workbench. Nothing here makes paid requests or writes to Supabase.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),os=require('node:os');
const core=require('./lib/route-area-review.cjs');
const {tasksFor}=require('./lib/route-source-media-targets.cjs');
const MAX_FILE=24*1024*1024;
const large=require('./lib/route-luna-large-checkpoint.cjs');
// Local research evidence is not an arbitrary imported JSON document.
// A single semantic source may already contain 32 MiB of serialized
// evidence. Preserve the plain JSON schema (including evidence/receipt IDs)
// and use compact serialization for these explicit private checkpoints.
// Keep the normal import/ledger limit unchanged. These are bounded local
// compatibility budgets, not network or AI payload limits.
const LARGE_RESEARCH_FILES=new Map([
  ['source-batch-01.json',64*1024*1024],
  ['luna-extra-sources.json',128*1024*1024],
  ['luna-place-workspace.json',128*1024*1024],
  ['luna-original-source-cache.json',128*1024*1024],
  ['luna-original-source-record.json',64*1024*1024],
  ['luna-search-operation.json',64*1024*1024],
  // These contain the full knowledge bank and (for the report) several
  // place results, not only the compact factual draft.
  ['place-result.json',128*1024*1024],
  ['luna-five-result.json',128*1024*1024],
  ['luna-draft-staging-outbox.json',128*1024*1024],
  ['luna-private-staging-recovered.json',128*1024*1024]
]);
function researchFileLimit(file){return LARGE_RESEARCH_FILES.get(path.basename(file))||(large.enabled(file)?MAX_FILE:undefined);}
function args(argv){
  const command=argv[0],out={run:[],existing:[]};
  if(!['init','record','report'].includes(command))throw Error(
    'Usage: node scripts/route-area-review.cjs init|record|report --workdir DIR [--area FILE --run FILE ... --existing FILE ... | --dossier FILE]');
  for(let i=1;i<argv.length;i++){
    const key=argv[i],value=argv[++i];
    if(!['--area','--run','--existing','--workdir','--dossier'].includes(key)||
       !value||value.startsWith('--'))throw Error('Unbekannte oder unvollständige Option: '+key);
    if(key==='--run')out.run.push(value);
    else if(key==='--existing')out.existing.push(value);
    else out[key.slice(2)]=value;
  }
  if(!out.workdir)throw Error('--workdir ist Pflicht: separater lokaler Rechercheordner.');
  if(command==='init'&&(!out.area||!out.run.length||out.dossier))
    throw Error('init benötigt --area und mindestens eine --run-Datei.');
  if(command==='record'&&(!out.dossier||out.area||out.run.length||out.existing.length))
    throw Error('record benötigt nur --workdir und --dossier.');
  if(command==='report'&&(out.area||out.run.length||out.existing.length||out.dossier))
    throw Error('report benötigt nur --workdir.');
  return {command,...out};
}
function read(file){
  const limit=researchFileLimit(file)||MAX_FILE;
  const stat=fs.statSync(file);
  if(!stat.isFile()||stat.size>limit)throw Error('Datei zu groß oder kein File: '+file);
  const raw=fs.readFileSync(file);
  if(raw.length>limit)throw Error('Datei zu groß oder kein File: '+file);
  const decoded=JSON.parse(raw.toString('utf8'));
  return large.enabled(file)&&decoded?.format===large.marker?large.read(file,decoded):decoded;
}
function atomic(file,data){
  fs.mkdirSync(path.dirname(file),{recursive:true});
  const temp=file+'.tmp-'+process.pid;
  try{
    const limit=researchFileLimit(file);
    let serialized=JSON.stringify(data,null,limit?0:2)+'\n',manifest=null;
    // Preserve the old small-file format. For specifically allowed large
    // research checkpoints, publish verified lossless parts before pointer.
    if(limit&&Buffer.byteLength(serialized,'utf8')>limit){
      if(!large.enabled(file))throw Error('Private research checkpoint exceeds local storage limit: '+file);
      manifest=large.write(file,serialized);
      serialized=JSON.stringify(manifest)+'\n';
    }
    fs.writeFileSync(temp,serialized,{flag:'wx',mode:0o600});
    fs.renameSync(temp,file);
    try{large.cleanup(file,manifest?.sha256);}catch(error){console.warn('ROUTE: committed checkpoint; segment cleanup deferred');}
  }finally{fs.rmSync(temp,{force:true});}
}
function linuxProcessStartId(pid){
  // Linux kernel starttime is different even if an old PID is recycled.
  // This is supplemental evidence only; unavailable /proc never permits
  // stealing a possibly active lock.
  try{
    const stat=fs.readFileSync('/proc/'+pid+'/stat','utf8');
    const close=stat.lastIndexOf(')');
    if(close<0)return null;
    const fields=stat.slice(close+2).trim().split(/\s+/u);
    return /^\d+$/u.test(fields[19]||'')?fields[19]:null;
  }catch{return null;}
}
function deadSameHostLock(file){
  // Legacy PID-only locks and cross-machine locks remain MANUAL: their
  // provenance is insufficient to prove that an active paid run has ended.
  let owner;
  try{owner=JSON.parse(fs.readFileSync(file,'utf8'));}catch{return false;}
  if(owner?.schema!==2||owner.hostname!==os.hostname()||
     !Number.isSafeInteger(owner.pid)||owner.pid<1||
     typeof owner.token!=='string'||owner.token.length<16)return false;
  try{
    process.kill(owner.pid,0);
    const current=linuxProcessStartId(owner.pid);
    return Boolean(owner.process_start_id&&current&&
      owner.process_start_id!==current);
  }catch(error){return error?.code==='ESRCH';}
}
function lock(dir){
  fs.mkdirSync(dir,{recursive:true});
  const file=path.join(dir,'.review.lock');
  const owner={schema:2,pid:process.pid,hostname:os.hostname(),
    created_at:new Date().toISOString(),token:crypto.randomUUID(),
    process_start_id:linuxProcessStartId(process.pid)};
  let fd;
  try{fd=fs.openSync(file,'wx',0o600);}
  catch(error){
    if(error?.code!=='EEXIST'||!deadSameHostLock(file))throw error;
    // Exclusive recovery gate prevents two resumptions reclaiming the same
    // abandoned lock. Never steal a live, legacy or other-host lock.
    const gate=file+'.reclaim';
    const g=fs.openSync(gate,'wx',0o600);
    try{
      if(!deadSameHostLock(file))throw Error('Run lock not safely abandoned');
      const stale=file+'.stale-'+crypto.randomUUID();
      fs.renameSync(file,stale); // Keep the forensic lock for diagnosis.
      fd=fs.openSync(file,'wx',0o600);
    }finally{fs.closeSync(g);fs.rmSync(gate,{force:true});}
  }
  try{fs.writeSync(fd,JSON.stringify(owner)+'\n');}
  catch(error){fs.closeSync(fd);fs.rmSync(file,{force:true});throw error;}
  return ()=>{
    fs.closeSync(fd);
    // Never remove another worker's lock even if filesystem state changed.
    try{
      const current=JSON.parse(fs.readFileSync(file,'utf8'));
      if(current.token===owner.token)fs.rmSync(file,{force:true});
    }catch{}
  };
}
function journal(dir){
  const file=path.join(dir,'dossier-events.jsonl');
  if(!fs.existsSync(file))return [];
  const raw=fs.readFileSync(file,'utf8');
  if(raw.length>MAX_FILE)throw Error('Journal zu groß.');
  if(raw&&!raw.endsWith('\n'))throw Error('Journal unvollständig: letzte Zeile nicht abgeschlossen.');
  let previous='GENESIS';
  return raw.split('\n').filter(Boolean).map((line,index)=>{
    const e=JSON.parse(line),hash=e.hash;
    if(e.schema!==1||e.previous_hash!==previous||e.sequence!==index+1||
       hash!==core.sha(JSON.stringify({...e,hash:undefined})))
      throw Error('Journal-Kette unterbrochen bei Eintrag '+(index+1));
    previous=hash;return e;
  });
}
function dossiersFrom(events){
  const result={};
  for(const e of events)result[e.candidate_ref]=e.dossier;
  return result;
}
function shaFile(file){
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}
function readExisting(files,country){
  const places=[],coverage=new Set();
  for(const file of files){
    const d=read(file);
    if(!d||d.schema!==1||d.country_code!==country||
       !['app_catalog','staging_editorial'].includes(d.source)||
       d.complete!==true||!Array.isArray(d.places)||
       !Number.isInteger(d.record_count)||d.record_count!==d.places.length||
       !core.validDate(d.exported_at,Date.now(),90))
      throw Error('Bestandsdatei benötigt schema=1, Quelle, vollständigen/frischen Export und passende record_count: '+file);
    if(coverage.has(d.source))throw Error('Doppelter Bestands-Export: '+d.source);
    coverage.add(d.source);
    if(d.places.length>50000||d.places.some(p=>p.country_code!==country))
      throw Error('Bestandsvergleich zu groß oder falsches Land.');
    places.push(...d.places);
  }
  return {places,coverage:[...coverage]};
}
function writeWorkReports(dir,pool,events){
  const output=core.queue(pool,dossiersFrom(events));
  const byId=new Map(pool.candidates.map(p=>[p.candidate_ref,p]));
  const tasks=output.active_candidate_refs.map(ref=>{
    const p=byId.get(ref);
    return tasksFor({...p,external_id:ref},pool.country_code);
  });
  const batches=[];
  for(let offset=0;offset<tasks.length;offset+=20){
    const portion=tasks.slice(offset,offset+20);
    batches.push({batch_id:'batch-'+core.sha(JSON.stringify(
        portion.map(p=>p.place_ref))).slice(0,12),
      number:batches.length+1,place_refs:portion.map(p=>p.place_ref),
      status:'research_not_executed'});
  }
  const backlog={schema:1,area_id:pool.area_id,
    queued_count:tasks.length,batch_size:20,batches,tasks,
    internet_queries_executed:0,verified_images:0,api_cost_usd:0,
    publication_allowed:false,
    note:'Offline task plans only; no original pages opened and no images licensed.'};
  atomic(path.join(dir,'quality-report.json'),output);
  atomic(path.join(dir,'research-backlog.json'),backlog);
  return output;
}
function init(opt,dir){
  const area=read(opt.area);
  const previousPath=path.join(dir,'pool.json');
  const previous=fs.existsSync(previousPath)?read(previousPath):null;
  const reports=opt.run.map(file=>({file:path.resolve(file),data:read(file),
    sha256:shaFile(file)}));
  const snapshot=readExisting(opt.existing,area.country_code);
  const pool=core.buildPool(area,reports,{previous,existing:snapshot.places,
    existingChecked:['app_catalog','staging_editorial'].every(x=>
      snapshot.coverage.includes(x))});
  const events=journal(dir);
  for(const e of events)if(!pool.candidates.some(p=>p.candidate_ref===e.candidate_ref))
    throw Error('Journal enthält Ort außerhalb des neuen Pools: '+e.candidate_ref);
  atomic(previousPath,pool);
  return writeWorkReports(dir,pool,events);
}
function record(opt,dir){
  const pool=read(path.join(dir,'pool.json'));
  const dossier=read(opt.dossier);
  const p=pool.candidates.find(p=>p.candidate_ref===dossier.candidate_ref);
  const result=core.evaluate(p,dossier,{existingChecked:pool.existing_checked,
    hasPoolDuplicate:(pool.possible_duplicates||[]).some(pair=>
      pair.includes(dossier.candidate_ref))});
  const events=journal(dir),prior=events.at(-1);
  const event={schema:1,sequence:events.length+1,previous_hash:prior?.hash||'GENESIS',
    recorded_at:new Date().toISOString(),candidate_ref:dossier.candidate_ref,
    dossier,computed_state:result.state};
  event.hash=core.sha(JSON.stringify(event));
  const fd=fs.openSync(path.join(dir,'dossier-events.jsonl'),'a',0o600);
  try{fs.writeSync(fd,JSON.stringify(event)+'\n');fs.fsyncSync(fd);}
  finally{fs.closeSync(fd);}
  const output=writeWorkReports(dir,pool,[...events,event]);
  return {candidate_ref:dossier.candidate_ref,review:result,counts:output.counts};
}
function report(dir){
  const pool=read(path.join(dir,'pool.json'));
  return writeWorkReports(dir,pool,journal(dir));
}
function main(argv=process.argv.slice(2)){
  const opt=args(argv),dir=path.resolve(opt.workdir);
  const release=lock(dir);
  try{
    const result=opt.command==='init'?init(opt,dir):
      opt.command==='record'?record(opt,dir):report(dir);
    console.log(JSON.stringify({area_workdir:dir,command:opt.command,...result},null,2));
    console.log('ROUTE. Keine Veröffentlichung, kein API-Aufruf, keine Supabase-Änderung.');
    return result;
  }finally{release();}
}
if(require.main===module){
  try{main();}catch(e){console.error('ROUTE Area Review: '+e.message);process.exitCode=1;}
}
module.exports={args,read,atomic,lock,journal,dossiersFrom,writeWorkReports,init,record,report,main};

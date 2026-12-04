'use strict';
// B12: soft ranking only. The paid visual model remains final motif reviewer.
// No new remote inference, no secrets or photo bytes in persistent journals.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const memory=require('./route-luna-place-search-memory.cjs');
const hashes=require('./route-luna-photo-fingerprint.cjs');
const time=require('./route-luna-time-budget.cjs');
const motif=require('./route-luna-image-motif.cjs');
const VERSION='B12_LOCAL_RANK_V1',MODEL='google/siglip2-base-patch16-224',REVISION='02c35f2c035e0ed4a367fb10a892c1fe2a3f364e';
const MAX_POOL=12,MAX_WORK_MS=18000,SCORE_REV="B12_SCORE_V2",MODEL_RESERVE_MS=10500;
const clamp=n=>Math.max(0,Math.min(1,n)),digest=x=>crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex');
function profile(p={}){
 const kind=String([p.primary_category,p.experience?.main,p.experience?.sub,p.name].filter(Boolean).join(' ')).toLowerCase();
 const name=String(p.name||'').slice(0,100);
 let good=['a photograph of a distinctive tourist attraction and its surroundings','a characteristic view of a place visitors can explore','an informative photograph of the visitor experience'];
 let weak=['a generic close-up without recognizable surroundings','a map, diagram, advertisement or unrelated object'];
 if(motif.kind(p)==='market'){
  good=['a photograph of an active weekly market with food produce stalls, vendors and shoppers','a market square during market hours showing several actual stalls','a characteristic scene of the named street market, market stands and customers'];
  weak=['an empty ordinary street or square without market stalls','a nearby landmark, church, town hall, waterfront or fountain unrelated to the market','a generic isolated object or product without market context'];
 }else if(motif.kind(p)==='viewpoint'){
  good=['a wide panoramic view FROM the named viewpoint with the distinctive landscape','a recognizable scenic overlook or observation platform with its view','a visitor view looking out over the landscape from the named vantage point'];
  weak=['a nearby building or ordinary street without the view','an isolated animal or plant or tight close-up unrelated to the overlook'];
 }else if(/aquarium|sea_life|sea life/u.test(kind+' '+name.toLowerCase())){
  good=['an aquarium visitor tunnel with fish and visitors','an identifiable aquarium entrance or exhibit hall','a distinctive aquarium exhibit with its surroundings'];
  weak=['a generic close-up of a single fish in a tank','an isolated aquarium animal without context'];
 }else if(/park|garden|nature_reserve|lake|landscape/u.test(kind)&&!/waterfall|beach|mountain/u.test(kind)){
  good=['a wide scenic view of a landscaped park or nature reserve with paths and trees','an open landscape with a lake shoreline, distant scenery or mountains','a contextual photograph of a natural attraction or historic garden structure among trees'];
  weak=['a close-up of swans or other birds on water without recognizable landscape','an isolated animal or plant without landscape context','a tight close-up of a stone wall, opening or other generic small detail without recognizable setting'];
 }else if(/waterfall|nature|beach|mountain|trail|viewpoint/u.test(kind)){
  good=['a recognizable natural landscape, scenic trail or view of the destination','a wide scenic view of a park, garden, waterfall or natural attraction','a characteristic natural feature with its surroundings'];
  weak=['a close-up of an isolated animal or plant without landscape context','a generic small detail without recognizable setting'];
 }else if(/museum|castle|temple|church|palace|historic|culture|cultural|monument/u.test(kind)){
  good=['a distinctive historic building or cultural landmark','a characteristic museum exhibition or decorated historic interior','an informative entrance, architecture or visitor view of the attraction'];
  weak=['a generic isolated object or wall without contextual features','an unrelated close crop with no distinctive surroundings'];
 }else if(/market|food|shopping/u.test(kind)){
  good=['a characteristic market street or indoor market hall','a distinctive scene of stalls, food and visitors at a market','a recognizable entrance or market surroundings'];
  weak=['a generic isolated product without visitor context','an unrelated object close-up'];
 }
 const positive=[...good,...(name?['a photograph of '+name+' and its distinctive surroundings']:[])];
 return {positive,negative:weak,prompts:[...positive,...weak],key:digest([SCORE_REV,positive,weak])};
}
function localRuntime(){
 const home=process.env.ROUTE_B12_HOME||path.join(os.homedir(),'.cache','route-b12');
 const python=path.join(home,'venv','bin','python'),modelDir=path.join(home,'model');
 try{
  const m=JSON.parse(fs.readFileSync(path.join(modelDir,'route-model.json'),'utf8'));
  if(m.model!==MODEL||m.revision!==REVISION||!fs.existsSync(python)||!fs.existsSync(path.join(modelDir,'model.safetensors')))return null;
  return {python,modelDir};
 }catch{return null;}
}
const childEnv=()=>({PATH:process.env.PATH||'/usr/bin:/bin',LANG:'C.UTF-8',HOME:os.homedir(),
 HF_HUB_OFFLINE:'1',TRANSFORMERS_OFFLINE:'1',HF_HUB_DISABLE_TELEMETRY:'1',TOKENIZERS_PARALLELISM:'false',
 OMP_NUM_THREADS:'2',MKL_NUM_THREADS:'2'});
function modelScores(items,prof,{runtime=localRuntime(),timeout=12000,spawn=spawnSync,diagnostics=()=>{}}={}){
 if(!runtime||!items.length||timeout<1000){diagnostics({status:"not_started"});return null;}
 const started=Date.now();
 try{
  const input=JSON.stringify({prompts:prof.prompts,budget_ms:Math.max(1,timeout-750),images:items.map(x=>({id:x.id,data:x.visual_input_data_url.split(',')[1]}))});
  if(Buffer.byteLength(input)>52*1024*1024)return null;
  const r=spawn(runtime.python,[path.resolve(__dirname,'..','route-luna-local-vision.py'),'--model-dir',runtime.modelDir,'score-stream'],
    {input,timeout,maxBuffer:65536,windowsHide:true,env:childEnv(),killSignal:'SIGKILL'});
  // On a timeout the OS kills the worker but complete flushed JSON lines survive.
  const frames=String(r.stdout||'').split(/\r?\n/u).flatMap(line=>{try{return [JSON.parse(line)];}catch{return [];}});
  const valid=frames.filter(x=>x?.model===MODEL&&x.revision===REVISION&&Array.isArray(x.results));
  const out=valid.at(-1);
  const timedOut=r.error?.code==="ETIMEDOUT";
  if(!out){diagnostics({status:timedOut?"timeout":r.status!==0?"worker_failed":"worker_output_invalid",elapsed_ms:Date.now()-started,timeout_ms:timeout});return null;}
  const result={};
  for(const x of out.results){
   if(!items.some(i=>i.id===x.id)||!Array.isArray(x.scores)||x.scores.length!==prof.prompts.length||
     !x.scores.every(v=>Number.isFinite(v)&&v>=0&&v<=1))continue;
   const positive=Math.max(...x.scores.slice(0,prof.positive.length)),negative=Math.max(...x.scores.slice(prof.positive.length));
   result[x.id]=clamp(.5+(positive-negative)/2);
  }
  const count=Object.keys(result).length;
  diagnostics({status:timedOut?(count?"partial_timeout":"timeout"):r.status!==0?"partial_worker_failed":count<items.length?"partial_budget_or_decode":"ok",
   requested:items.length,scored:count,elapsed_ms:Date.now()-started,load_ms:out.load_ms??null,inference_ms:out.inference_ms??null,peak_rss_kib:out.peak_rss_kib??null,timeout_ms:timeout});
  return result;
 }catch{diagnostics({status:"worker_output_invalid",elapsed_ms:Date.now()-started});return null;}
}
function technicalBatch(items,{runtime=localRuntime(),timeout=3500,spawn=spawnSync}={}){
 if(!runtime||!items.length||timeout<500)return {};
 try{
  const input=JSON.stringify({images:items.map(x=>({id:x.id,data:x.visual_input_data_url.split(",")[1]}))});
  if(Buffer.byteLength(input)>52*1024*1024)return {};
  const r=spawn(runtime.python,[path.resolve(__dirname,"..","route-luna-local-vision.py"),"--model-dir",runtime.modelDir,"technical"],
    {input,timeout,maxBuffer:65536,windowsHide:true,env:childEnv(),killSignal:"SIGKILL"});
  if(r.status!==0)return {};
  const out=JSON.parse(String(r.stdout)),result={};
  for(const x of out.results||[]){
   if(!items.some(i=>i.id===x.id))continue;
   const q=quality(Buffer.from(x.gray||"","base64")),dh=hashes.fromPixels(Buffer.from(x.hash_pixels||"","base64"));
   if(q||dh)result[x.id]={quality:q,dhash:dh};
  }
  return result;
 }catch{return {};}
}
let imageDecoder;
function grayPixels(bytes,mime,{spawn=spawnSync}={}){
 const coder={'image/jpeg':'jpeg','image/png':'png','image/webp':'webp'}[mime];
 if(!coder||!Buffer.isBuffer(bytes)||bytes.length>3*1024*1024||imageDecoder===false)return null;
 for(const bin of imageDecoder?[imageDecoder]:['magick','convert']){
  try{
   const r=spawn(bin,['-limit','memory','64MiB','-limit','map','64MiB','-limit','disk','0','-limit','width','4096','-limit','height','4096','-limit','time','2',
     coder+':-','-auto-orient','-colorspace','Gray','-resize','48x48!','-depth','8','gray:-'],
    {input:bytes,timeout:1200,maxBuffer:8192,windowsHide:true,env:childEnv(),killSignal:'SIGKILL'});
   if(r.error?.code==='ENOENT')continue;
   imageDecoder=bin;
   return r.status===0&&r.stdout?.length===2304?r.stdout:null;
  }catch{return null;}
 }
 imageDecoder=false;return null;
}
// OCR only supplies a positive venue-name hint; never persist text.
let ocrMissing=false;
function ocrHint(bytes,mime,p,{spawn=spawnSync}={}){
 const coder={'image/jpeg':'jpeg','image/png':'png','image/webp':'webp'}[mime];
 if(!coder||ocrMissing||!imageDecoder||!Buffer.isBuffer(bytes)||bytes.length>3*1024*1024)return null;
 try{
  const img=spawn(imageDecoder,['-limit','memory','64MiB','-limit','map','64MiB','-limit','disk','0',
   '-limit','width','4096','-limit','height','4096','-limit','time','2',coder+':-','-auto-orient',
   '-resize','640x640>','-colorspace','Gray','-depth','8','pgm:-'],
   {input:bytes,timeout:1000,maxBuffer:450000,env:childEnv(),killSignal:'SIGKILL'});
  if(img.status!==0||!img.stdout?.length)return null;
  const text=spawn('tesseract',['stdin','stdout','--psm','11','-l','eng'],
    {input:img.stdout,timeout:1000,maxBuffer:8192,env:childEnv(),killSignal:'SIGKILL'});
  if(text.error?.code==='ENOENT')ocrMissing=true;
  if(text.status!==0)return null;
  const norm=v=>String(v||'').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}\p{M}]+/gu,' ').trim();
  const found=' '+norm(text.stdout)+' ';
  return [p.name,p.original_name,...(p.aliases||[])].map(norm).filter(x=>x.length>=5).some(n=>found.includes(' '+n+' '));
 }catch{return null;}
}
function quality(gray){
 if(!Buffer.isBuffer(gray)||gray.length!==2304)return null;
 let sum=0,sum2=0,clipped=0,lap=0,n=0;
 for(const v of gray){sum+=v;sum2+=v*v;if(v<=8||v>=247)clipped++;}
 const mean=sum/gray.length,contrast=Math.sqrt(Math.max(0,sum2/gray.length-mean*mean));
 for(let y=1;y<47;y++)for(let x=1;x<47;x++){const i=y*48+x;const v=4*gray[i]-gray[i-1]-gray[i+1]-gray[i-48]-gray[i+48];lap+=v*v;n++;}
 const exposure=clamp(1-Math.abs(mean-127)/127),sharpness=clamp(Math.sqrt(lap/n)/65);
 const score=.40*exposure+.30*clamp(contrast/58)+.30*sharpness-.18*clipped/gray.length;
 return {score:clamp(score),brightness:Math.round(mean),contrast:Math.round(contrast),edge_strength:Math.round(Math.sqrt(lap/n))};
}
function metadataScore(photo,p){
 const focused=motif.score(photo,p);if(focused!==null)return focused;
 const raw=[photo.file_title,photo.description_hint,photo.object_name_hint].join(' ').normalize('NFKC').toLowerCase().replace(/\bpanoramio\b/giu,' ');
 const kind=String([p.primary_category,p.experience?.sub,p.name].join(' ')).toLowerCase();
 let pos=/overview|panorama\b|panoramic|panoramablick|exterior|entrance|eingang|ansicht|aerial|interior|innen|visitor|ausstellung|exhibit|\bview\b|gallery|galerie|trail|ufer|landscape|scenic|\bblick\b|aussicht|weitblick|spazierweg|seeblick/iu;
 let neg=/close.?up|macro|detail|nahaufnahme|specimen/iu;
 if(/aquarium|sea life|sea_life/u.test(kind)){pos=/tunnel|aquarium hall|entrance|eingang|exterior|exhibit|visitor|interior|innen/iu;neg=/close.?up|macro|specimen|stingray|flatfish|anemone|rochen|flunder/iu;}
 if(/nature|park|garden|lake|landscape/u.test(kind)){neg=/close.?up|macro|nahaufnahme|specimen|\bswans?\b|\bschw[aä]ne?\b|\bwaterfowl\b/iu;}
 const view=neg.test(raw)&&!pos.test(raw)?0:pos.test(raw)?1:.5;
 return view;
}
function scoreCache(root,p,key,value){
 if(!root||!p)return null;
 try{
  const prior=memory.lookup(root,p,'image',key);
  if(prior?.status==='settled'&&prior.result)return prior.result;
  if(value!==undefined&&memory.reserve(root,p,'image',key,{kind:'local_visual_score'}))
   memory.finish(root,p,'image',key,'settled',{result:value});
 }catch{/* optional rank cache; old photo path remains available */}
 return null;
}
async function rank(items,{root,place,fetchOne,fetchImpl,maxImages=5,priorFingerprints=[],fingerprint=hashes.fingerprint,
  model=modelScores,technical=grayPixels,ocr=ocrHint,runtime=localRuntime(),now=Date.now}={}){
 const start=now(),p=place||{},prof=profile(p),errors=[],loaded=[],seen=new Set(),exact=new Set();
 let modelDiagnostics={status:runtime?'not_started':'runtime_unavailable'};
 const hard=time.deadline();
 const optionalEnd=Math.min(start+MAX_WORK_MS,hard===null?Infinity:hard-30000);
 const remaining=()=>optionalEnd-now();
 const candidates=motif.prioritize(items.filter(x=>x?.id&&!seen.has(x.id)&&seen.add(x.id)),p);
 const target=Math.min(MAX_POOL,candidates.length);
 let at=0;
 // Existing five-image input is the mandatory baseline. Extra candidates
 // are optional; a tight time window does not reduce the old gallery path.
 while(at<candidates.length&&(loaded.length<maxImages||at<target&&remaining()>(runtime?MODEL_RESERVE_MS+2000:4500))){
  const count=loaded.length<maxImages?Math.min(3,candidates.length-at):Math.min(3,target-at);
  if(count<=0)break;
  const group=candidates.slice(at,at+count);at+=count;
  const optional=loaded.length>=maxImages;
  const timeoutMs=optional?Math.max(1000,Math.min(3500,remaining()-(runtime?MODEL_RESERVE_MS:1500))):remaining()>4500?Math.min(6000,remaining()-500):12000;
  const results=await Promise.all(group.map(photo=>fetchOne(photo,{fetchImpl,timeoutMs})));
  for(let i=0;i<group.length;i++){
   const photo=group[i],res=results[i];
   if(res.status!=='verified_image_bytes'){errors.push({photo_id:photo.id,status:res.status});continue;}
   if(exact.has(res.sha256)){errors.push({photo_id:photo.id,status:'identical_preview_in_batch'});continue;}
   exact.add(res.sha256);
   loaded.push({...photo,visual_input_data_url:res.input_image_url,visual_input_sha256:res.sha256,visual_input_mime:res.mime});
  }
 }
 const previewMs=Math.max(0,now()-start),technicalStart=now();
 const scores=new Map(),uncached=[];
 const technicalKey=x=>'b12:technical:'+SCORE_REV+':'+x.visual_input_sha256;
 const batchItems=loaded.filter(x=>!scoreCache(root,p,technicalKey(x)));
 const techBudget=Math.min(3500,remaining()-(runtime?MODEL_RESERVE_MS:1000));
 const batch=technical===grayPixels&&techBudget>=500?technicalBatch(batchItems,{timeout:techBudget}):{};
 for(const [i,x] of loaded.entries()){
  const key=technicalKey(x);
  let q=scoreCache(root,p,key)||batch[x.id];
  if(q)scoreCache(root,p,key,q);
  if(!q&&remaining()>(runtime?MODEL_RESERVE_MS+1500:1500)){
   try{const bytes=Buffer.from(x.visual_input_data_url.split(',')[1],'base64'),v=quality(technical(bytes,x.visual_input_mime));
    let dh=null;try{dh=fingerprint(bytes,x.visual_input_mime);}catch{}
    if(v||dh){q={quality:v,dhash:dh};scoreCache(root,p,key,q);}
   }catch{}
  }
  if(q?.dhash)x.local_visual_dhash=q.dhash;
  const modelKey='b12:model:'+REVISION+':'+prof.key+':'+x.visual_input_sha256;
  const stored=runtime?scoreCache(root,p,modelKey):null;
  if(runtime&&!Number.isFinite(stored?.semantic))uncached.push(x);
  scores.set(x.id,{id:x.id,index:i,technical:q?.quality||null,semantic:Number.isFinite(stored?.semantic)?stored.semantic:null,modelKey,
    metadata:metadataScore(x,p)});
 }
 const technicalMs=Math.max(0,now()-technicalStart);
 const fallbackScore=s=>.62*(s.technical?.score??.5)+.30*s.metadata+.08*(1-s.index/Math.max(1,loaded.length));
 // Spend the first inference batches on the most promising technical/metadata leads.
 uncached.sort((a,b)=>fallbackScore(scores.get(b.id))-fallbackScore(scores.get(a.id))||scores.get(a.id).index-scores.get(b.id).index);
 let provider=runtime?'siglip2_cached_or_local':'technical_fallback';
 if(runtime&&!uncached.length&&loaded.length)modelDiagnostics={status:'cached'};
 if(runtime&&uncached.length&&remaining()>1500){
  try{
   const r=model(uncached,prof,{runtime,timeout:Math.min(14000,remaining()),diagnostics:d=>{modelDiagnostics=d;}});
   for(const x of uncached){
    const value=r?.[x.id];if(!Number.isFinite(value)||value<0||value>1)continue;
    const score=scores.get(x.id);score.semantic=value;scoreCache(root,p,score.modelKey,{semantic:value});
   }
  }catch{}
 }
 let ocrAttempts=0;
 for(const x of loaded){
  if(remaining()<2500||ocrAttempts>=3)break;
  const key='b12:ocr:'+VERSION+':'+prof.key+':'+x.visual_input_sha256;
  let stored=scoreCache(root,p,key);
  if(!stored){
   ocrAttempts++;
   try{const matched=ocr(Buffer.from(x.visual_input_data_url.split(',')[1],'base64'),x.visual_input_mime,p);
    if(typeof matched==='boolean'){stored={matched};scoreCache(root,p,key,stored);}
   }catch{}
  }
  if(stored?.matched===true)scores.get(x.id).ocr_name_hint=true;
 }
 const semanticCount=[...scores.values()].filter(x=>x.semantic!==null).length;
 // Complete scores share one ranking. Partial results reorder only the
 // scored positions of the technical ranking, preserving unscored positions.
 const fullSemantic=loaded.length>0&&semanticCount===loaded.length;
 if(!fullSemantic)provider=semanticCount>0?'siglip2_partial_local':'technical_fallback';
 const semanticRank=s=>clamp(.70*s.semantic+.17*(s.technical?.score??.5)+.10*s.metadata+.03*(1-s.index/Math.max(1,loaded.length))+(s.ocr_name_hint===true?.08:0));
 for(const s of scores.values())s.rank=fullSemantic?semanticRank(s):clamp(fallbackScore(s)+(s.ocr_name_hint===true?.08:0));
 const sorted=[...loaded].sort((a,b)=>scores.get(b.id).rank-scores.get(a.id).rank||scores.get(a.id).index-scores.get(b.id).index);
 if(!fullSemantic&&semanticCount>0){
  const evaluated=sorted.filter(x=>scores.get(x.id).semantic!==null).sort((a,b)=>semanticRank(scores.get(b.id))-semanticRank(scores.get(a.id))||scores.get(a.id).index-scores.get(b.id).index);
  let i=0;
  for(let j=0;j<sorted.length;j++)if(scores.get(sorted[j].id).semantic!==null)sorted[j]=evaluated[i++];
 }
 sorted.forEach((x,i)=>{scores.get(x.id).selection_order=i;});
 const ready=[],deferred=[];
 for(const x of sorted){
  if([...ready,...priorFingerprints].some(y=>hashes.similar(x,y))){deferred.push(x);continue;}
  if(ready.length<maxImages)ready.push(x);
 }
 if(!ready.length&&deferred.length)ready.push(deferred.shift());
 // Preserve every remaining candidate in the existing metadata pool;
 // no score is an eligibility criterion or a permanent rejection.
 return {photos:ready,errors,near_duplicate_deferred_ids:deferred.map(x=>x.id),paid_calls:0,
  external_image_rights_approved:false,visual_identity_approved:false,
  local_ranking:{version:VERSION,provider,model_revision:runtime?REVISION:null,preview_attempts:at,
   previews_read:loaded.length,semantic_scored:semanticCount,technical_scored:[...scores.values()].filter(x=>x.technical).length,
   chosen_ids:ready.map(x=>x.id),candidate_scores:[...scores.values()].map(({modelKey,...s})=>({...s,rank:Number(s.rank.toFixed(5))})),
   preview_ms:previewMs,technical_ms:technicalMs,model_diagnostics:modelDiagnostics,fingerprint_scored:loaded.filter(x=>x.local_visual_dhash).length,
   elapsed_ms:Math.max(0,now()-start),paid_api_calls:0}};
}
module.exports={VERSION,MODEL,REVISION,MAX_POOL,profile,localRuntime,modelScores,technicalBatch,grayPixels,quality,ocrHint,metadataScore,rank};

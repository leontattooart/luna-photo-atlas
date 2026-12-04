'use strict';
// ROUTE country planner v1. Pure, offline, provider-free, non-publishing.
// A planning quota is a SOFT search preference, never a candidate rejection.
const VERSION='route-luna-country-planner-v1';
const CATEGORIES=Object.freeze([
 {key:'nature_landscape_water',label_de:'Natur, Landschaft & Wasser',share:25,
  legacy:['nature_viewpoints','coast_water']},
 {key:'culture_history_spiritual',label_de:'Kultur, Geschichte & Religion',share:25,
  legacy:['culture_history','temples_spiritual','arts_museums']},
 {key:'activities_experiences',label_de:'Aktivitäten & Erlebnisse',share:20,
  legacy:['activities']},
 {key:'food_markets',label_de:'Essen, Genuss & Märkte',share:15,
  legacy:['food_markets']},
 {key:'urban_entertainment',label_de:'Stadtleben & Unterhaltung',share:15,
  legacy:['city_life']}
]);
const LEGACY=Object.freeze(Object.fromEntries(CATEGORIES.flatMap(c=>c.legacy.map(k=>[k,c.key]))));
const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
const rounded=x=>Number(x.toFixed(6));
function categoryOf(value){
  const key=typeof value==='string'?value:(value?.primary_category||value?.category||'');
  return CATEGORIES.some(c=>c.key===key)?key:LEGACY[key]||null;
}
function makeShares(input){
  const items=CATEGORIES.map(c=>({key:c.key,label_de:c.label_de,
    share:Number(input?.[c.key]??c.share)}));
  if(items.some(c=>!Number.isFinite(c.share)||c.share<0))
    throw Error('Category weights must be finite and nonnegative');
  const total=items.reduce((a,x)=>a+x.share,0);
  if(total<=0)throw Error('At least one positive category weight required');
  return items.map(c=>({...c,share:c.share/total}));
}
function largestRemainder(amount,weights){
  if(!Number.isInteger(amount)||amount<0||!weights.length||
     weights.some(x=>!Number.isFinite(x)||x<0)||weights.every(x=>x===0))
    throw Error('Invalid allocation inputs');
  const sum=weights.reduce((a,x)=>a+x,0);
  const raw=weights.map(x=>amount*x/sum),out=raw.map(Math.floor);
  const order=raw.map((n,i)=>({i,frac:n-out[i]}))
    .sort((a,b)=>b.frac-a.frac||a.i-b.i);
  let left=amount-out.reduce((a,x)=>a+x,0);
  for(let k=0;k<left;k++)out[order[k].i]++;
  return out;
}
function numberOrNull(x){
  if(x===null||x===undefined||x==='')return null;
  const n=typeof x==='string'?Number(x.replace(/[,_\s]/g,'')):Number(x);
  return Number.isFinite(n)&&n>=0?n:null;
}
function regionId(row){
  return String(row?.id||row?.region_id||row?.name||'').trim()
    .toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu,'-').replace(/^-|-$/g,'').slice(0,95);
}
function normalizeRegions(rows){
  if(!Array.isArray(rows))throw Error('Region candidates must be an array');
  const seen=new Set(),out=[];
  for(const x of rows){
    const rawLat=x?.lat??x?.latitude,rawLon=x?.lon??x?.longitude;
    if(rawLat===undefined||rawLat===null||rawLat===''||
       rawLon===undefined||rawLon===null||rawLon==='')continue;
    const lat=Number(rawLat),lon=Number(rawLon);
    const id=regionId(x),name=String(x?.name||'').trim();
    if(!name||!id||seen.has(id)||!Number.isFinite(lat)||lat < -90||lat>90||
      !Number.isFinite(lon)||lon < -180||lon>180)continue;
    seen.add(id);
    const population=numberOrNull(x.population);
    const tourism=numberOrNull(x.annual_visitors??x.tourism_arrivals??x.tourism_nights);
    const attractions=numberOrNull(x.attraction_count??x.poi_count);
    const affinity={};
    const regionType=String(x.region_type||x.locality_type||'unspecified');
    const defaultAffinity=regionType==='national_park'?{
      nature_landscape_water:3.2,culture_history_spiritual:0.75,
      activities_experiences:1.5}:regionType==='island'?{
      nature_landscape_water:2.6,activities_experiences:1.5,
      urban_entertainment:0.8}:{};
    const raw=x.category_affinity||x.category_supply||{};
    for(const c of CATEGORIES){
      const v=numberOrNull(raw[c.key]);
      affinity[c.key]=v===null?(defaultAffinity[c.key]||1):clamp(v,0.15,4);
    }
    const searchBoxes=Array.isArray(x.search_boxes)&&x.search_boxes.length<=8&&
      x.search_boxes.every(b=>Array.isArray(b)&&b.length===4&&
        b.every(Number.isFinite)&&b[0]>=-90&&b[2]<=90&&
        b[1]>=-180&&b[3]<=180&&b[0]<b[2]&&b[1]<b[3])?
      x.search_boxes:null;
    out.push({id,name,lat,lon,region_type:regionType,search_boxes:searchBoxes,
      region_group:String(x.region_group||x.province||'').slice(0,100),
      population,annual_tourism_metric:tourism,attraction_count:attractions,
      category_affinity:affinity,source_url:x.source_url||null,
      metric_quality:tourism!==null?'observed_tourism_metric':
        population!==null?'population_proxy_not_tourism':'geographic_fallback'});
  }
  return out;
}
function demandScores(regions){
  function normalize(key){
    const logs=regions.map(r=>r[key]===null?null:Math.log1p(r[key]));
    const nums=logs.filter(x=>x!==null);
    if(!nums.length)return regions.map(()=>null);
    const max=Math.max(...nums,1);
    return logs.map(x=>x===null?null:x/max);
  }
  const pop=normalize('population'),tourism=normalize('annual_tourism_metric'),
    poi=normalize('attraction_count');
  return regions.map((r,i)=>{
    const parts=[];
    if(tourism[i]!==null)parts.push([tourism[i],0.6]);
    if(pop[i]!==null)parts.push([pop[i],tourism[i]===null?0.85:0.3]);
    if(poi[i]!==null)parts.push([poi[i],tourism[i]===null?0.15:0.1]);
    if(!parts.length)return 0.35;
    return clamp(parts.reduce((s,[v,w])=>s+v*w,0)/
      parts.reduce((s,[,w])=>s+w,0),0.05,1);
  });
}
function haversine(a,b){
  const rad=Math.PI/180,la=(b.lat-a.lat)*rad,lo=(b.lon-a.lon)*rad;
  const h=Math.sin(la/2)**2+
    Math.cos(a.lat*rad)*Math.cos(b.lat*rad)*Math.sin(lo/2)**2;
  return 12742*Math.asin(Math.sqrt(Math.min(1,h)));
}
function targetRegionCount(count,regions,areaKm2){
  const base=clamp(Math.round(1.08*Math.sqrt(count)+0.5),1,160);
  const geographicCap=areaKm2!==null?
    clamp(Math.round(2+Math.sqrt(areaKm2/700)*
      Math.sqrt(Math.max(1,count/500))),4,160):160;
  return Math.min(count,regions.length,base,geographicCap);
}
function selectRegions(regions,count){
  if(count>=regions.length)return [...regions];
  const scores=demandScores(regions);
  const maxSpan=Math.max(100,...regions.map((r,i)=>Math.max(...regions.slice(i+1).map(q=>haversine(r,q)),0)));
  const picked=[],remaining=new Set(regions.map((_,i)=>i));
  while(picked.length<count){
    const existingGroups=new Set(picked.map(i=>regions[i].region_group).filter(Boolean));
    const order=[...remaining].map(i=>{
      const nearest=picked.length?Math.min(...picked.map(j=>haversine(regions[i],regions[j]))):maxSpan;
      const spread=picked.length?clamp(nearest/(maxSpan/2),0,1):0;
      const newGroup=regions[i].region_group&&!existingGroups.has(regions[i].region_group)?0.08:0;
      return {i,score:picked.length?
        0.42*scores[i]+0.50*spread+newGroup:scores[i]};
    }).sort((a,b)=>b.score-a.score||
      regions[a.i].name.localeCompare(regions[b.i].name));
    const id=order[0].i;
    picked.push(id);remaining.delete(id);
  }
  return picked.map(i=>regions[i]);
}
function allocateMatrix(selected,quota,categoryCounts,shares){
  const keys=shares.map(c=>c.key),globalTotal=categoryCounts.reduce((a,x)=>a+x,0);
  const matrix=selected.map((r,i)=>{
    const weights=shares.map(c=>c.share*r.category_affinity[c.key]);
    return largestRemainder(quota[i],weights);
  });
  const wants=selected.map((r,i)=>{
    const weights=shares.map(c=>c.share*r.category_affinity[c.key]);
    const sum=weights.reduce((a,b)=>a+b,0);
    return weights.map(w=>quota[i]*w/sum);
  });
  const colTotals=()=>keys.map((_,j)=>matrix.reduce((a,row)=>a+row[j],0));
  let columns=colTotals(),moves=0;
  // Keep each region's total exact; match national category targets with
  // minimum local deviation, rather than allocating all temples to one city.
  while(columns.some((x,j)=>x!==categoryCounts[j])){
    const missing=columns.map((v,j)=>categoryCounts[j]-v);
    let choice=null;
    for(let i=0;i<matrix.length;i++)for(let from=0;from<keys.length;from++){
      if(missing[from]>=0||matrix[i][from]<=0)continue;
      for(let to=0;to<keys.length;to++){
        if(missing[to]<=0)continue;
        const cost=Math.abs(matrix[i][from]-1-wants[i][from])+
          Math.abs(matrix[i][to]+1-wants[i][to])-
          Math.abs(matrix[i][from]-wants[i][from])-
          Math.abs(matrix[i][to]-wants[i][to]);
        if(!choice||cost<choice.cost-1e-10)
          choice={i,from,to,cost};
      }
    }
    if(!choice)throw Error('Internal category allocation failure');
    matrix[choice.i][choice.from]--;
    matrix[choice.i][choice.to]++;
    columns[choice.from]--;columns[choice.to]++;
    if(++moves>globalTotal+keys.length*selected.length)throw Error('Allocation did not converge');
  }
  return matrix;
}
function batchesFor(plan,{batchSize=5}={}){
  if(!Number.isInteger(batchSize)||batchSize<1||batchSize>5)
    throw Error('Only 1..5 place chunks supported for legacy planning');
  const pending=plan.regions.flatMap(r=>CATEGORIES.map(c=>({
    region_id:r.id,region_name:r.name,category_key:c.key,
    left:r.category_targets[c.key]||0
  }))).filter(x=>x.left>0);
  const batches=[];
  let index=0;
  // Build a mixed package; work items are targets, not fake place records.
  while(pending.some(x=>x.left>0)){
    const items=[],size=Math.min(batchSize,pending.reduce((a,x)=>a+x.left,0));
    for(let slot=0;slot<size;slot++){
      const byRegion=new Map();
      for(const item of items)byRegion.set(item.region_id,(byRegion.get(item.region_id)||0)+1);
      const ranked=pending.filter(x=>x.left>0).sort((a,b)=>{
        const countA=byRegion.get(a.region_id)||0,countB=byRegion.get(b.region_id)||0;
        return countA-countB||b.left-a.left||
          a.region_id.localeCompare(b.region_id)||a.category_key.localeCompare(b.category_key);
      });
      const next=ranked[0];
      next.left--;
      const same=items.find(x=>x.region_id===next.region_id&&x.category_key===next.category_key);
      if(same)same.target_count++;
      else items.push({region_id:next.region_id,region_name:next.region_name,
        category_key:next.category_key,target_count:1});
    }
    batches.push({batch_id:'planning-batch-'+String(++index).padStart(3,'0'),
      target_count:size,items,status:'unstarted_no_paid_work',requires_separate_paid_approval:true});
  }
  return batches;
}
function regionalPackages(plan){
  const packages=[];
  for(const region of plan.regions){
    const pending=CATEGORIES.map(c=>({
      category_key:c.key,left:region.category_targets[c.key]||0
    }));
    let ordinal=0;
    while(pending.some(x=>x.left>0)){
      const size=Math.min(5,pending.reduce((sum,x)=>sum+x.left,0));
      const parts=[];
      for(let i=0;i<size;i++){
        const viable=pending.filter(x=>x.left>0).sort((a,b)=>{
          const used=x=>parts.find(p=>p.category_key===x.category_key)?.target_count||0;
          return used(a)-used(b)||b.left-a.left||
            a.category_key.localeCompare(b.category_key);
        });
        const next=viable[0];
        next.left--;
        const prior=parts.find(p=>p.category_key===next.category_key);
        if(prior)prior.target_count++;
        else parts.push({category_key:next.category_key,target_count:1});
      }
      packages.push({package_id:region.id+'-'+String(++ordinal).padStart(3,'0'),
        region_id:region.id,region_name:region.name,
        approximate_center:{lat:region.lat,lon:region.lon},
        target_count:size,category_hints:parts,
        quotas_are_soft:true,source_region_url:region.source_url,
        status:'unstarted_no_paid_work',requires_separate_paid_approval:true,
        area_window_not_yet_verified:true,
        note:'One-region discovery specification; not a finished card and not an authorized paid run'});
    }
  }
  return packages;
}
function planCountry({country_code,country_name,target_count,regions,
  area_km2=null,category_weights=null,region_count=null}={}){
  if(!/^[A-Z]{2}$/.test(String(country_code||''))||
    !Number.isSafeInteger(target_count)||target_count<1||target_count>50000)
    throw Error('Country ISO2 and a target of 1..50000 required');
  const all=normalizeRegions(regions);
  if(!all.length)throw Error('No genuine geolocated region candidates: first collect city/region evidence');
  const size=numberOrNull(area_km2);
  const suggested=targetRegionCount(target_count,all,size);
  if(region_count!==null&&( !Number.isInteger(region_count)||region_count<1||
      region_count>Math.min(5000,all.length,target_count)))
    throw Error('Requested region_count exceeds available grounded regions or total');
  const selected=selectRegions(all,region_count??suggested);
  const demand=demandScores(selected);
  const weights=demand.map(x=>0.3/selected.length+0.7*(0.15+x)/
    demand.reduce((a,y)=>a+0.15+y,0));
  const quotas=largestRemainder(target_count,weights);
  const categories=makeShares(category_weights),categoryCounts=
    largestRemainder(target_count,categories.map(c=>c.share));
  const matrix=allocateMatrix(selected,quotas,categoryCounts,categories);
  const output={
    schema:1,engine:VERSION,mode:'NEW_PLACES_BY_DEFAULT',
    country_code,country_name:String(country_name||country_code),
    requested_places:target_count,area_km2:size,
    available_region_candidates:all.length,
    selected_region_count:selected.length,region_selection_method:
      'population_or_measured_tourism_demand_plus_greedy_geographic_spacing',
    geographic_weight_policy:{baseline_share:0.30,demand_share:0.70,
      note:'Regional population is a proxy, not asserted tourist visits. Tourism signal wins when measured.'},
    categories:categories.map((c,j)=>({key:c.key,label_de:c.label_de,
      target_share:rounded(c.share),target_count:categoryCounts[j],
      legacy_categories:CATEGORIES[j].legacy})),
    regions:selected.map((r,i)=>({
      ...r,demand_proxy_score:rounded(demand[i]),
      target_places:quotas[i],
      category_targets:Object.fromEntries(categories.map((c,j)=>[c.key,matrix[i][j]])),
      completed_places:0,
      note:'Advisory allocation, not a hard search or stop rule; local supply may differ'
    })),
    quota_enforcement:'SOFT_REBALANCING_NO_CATEGORY_OR_REGION_ABORT',
    unknown_tourism_data_is_not_failure:true,
    no_automatic_historical_recovery:true,
    human_review_before_publication:true,
    total_paid_eur:0,paid_api_calls:0,
    publication_allowed:false,
    batch_size:5,
    execution_limitation:'Only the dedicated country executor can prepare these packages. Paid research always requires explicit authorization, budget control and independent media/source release gates.'
  };
  output.batches=batchesFor(output);
  output.batch_count=output.batches.length;
  output.regional_work_packages=regionalPackages(output);
  output.regional_package_count=output.regional_work_packages.length;
  return output;
}
function recommendNext(plan,observations=[],{limit=5}={}){
  if(plan?.engine!==VERSION||!Number.isInteger(limit)||limit<1||limit>5000)
    throw Error('Invalid saved country plan or next-task limit');
  const known=new Set(),facts=[],counts={regions:{},categories:{},cells:{}};
  let total=0;
  for(const event of observations){
    if(!event||!event.event_id||known.has(event.event_id))continue;
    const region=plan.regions.find(x=>x.id===event.region_id);
    const category=categoryOf(event.category_key);
    if(!region||!category)continue;
    known.add(event.event_id);
    const found=Number(event.found_count),attempted=Number(event.attempted_count||0);
    if(!Number.isInteger(found)||found<0||found>plan.requested_places||
      !Number.isInteger(attempted)||attempted<0)continue;
    // Valid counts are inputs from deduped, accepted candidate IDs,
    // not a re-count of potentially duplicated search hits.
    total+=found;
    counts.regions[region.id]=(counts.regions[region.id]||0)+found;
    counts.categories[category]=(counts.categories[category]||0)+found;
    const id=region.id+'|'+category,cell=counts.cells[id]||{found:0,attempted:0,empty_rounds:0};
    cell.found+=found;cell.attempted+=attempted;
    if(found===0)cell.empty_rounds++;
    counts.cells[id]=cell;
    facts.push({...event,category_key:category});
  }
  const left=Math.max(0,plan.requested_places-total);
  if(!left)return {finished:true,accepted_places:total,remaining:0,
    next:[],category_counts:counts.categories,region_counts:counts.regions};
  const maxTarget=Math.min(limit,left);
  const best=[];
  for(const region of plan.regions){
    const rf=counts.regions[region.id]||0;
    for(const cat of plan.categories){
      const cf=counts.categories[cat.key]||0,
        cell=counts.cells[region.id+'|'+cat.key]||{found:0,attempted:0,empty_rounds:0};
      const rt=region.category_targets[cat.key]||0;
      const globalGap=cat.target_count-cf,regionalGap=rt-cell.found;
      const regionGap=region.target_places-rf;
      const penalize=Math.min(0.8,cell.empty_rounds*0.16);
      const score=
        2.4*clamp(globalGap/Math.max(1,cat.target_count),-2,1)+
        1.7*clamp(regionGap/Math.max(1,region.target_places),-2,1)+
        1.3*clamp(regionalGap/Math.max(1,rt),-2,1)+
        0.4*region.category_affinity[cat.key]-penalize;
      best.push({region_id:region.id,region_name:region.name,
        category_key:cat.key,score:rounded(score),
        completed_in_region:rf,completed_in_category:cf,
        cell_found:cell.found,requested_places:maxTarget});
    }
  }
  best.sort((a,b)=>b.score-a.score||a.region_name.localeCompare(b.region_name)||
    a.category_key.localeCompare(b.category_key));
  return {finished:false,accepted_places:total,remaining:left,
    next:best.slice(0,Math.min(6,best.length)),category_counts:counts.categories,
    region_counts:counts.regions,
    note:'Recommendations only; never halt a productive research batch because soft shares are exceeded. Prefer unused cells when measured yield is weak.'};
}
module.exports={VERSION,CATEGORIES,LEGACY,categoryOf,makeShares,largestRemainder,
  normalizeRegions,demandScores,haversine,targetRegionCount,selectRegions,
  allocateMatrix,planCountry,batchesFor,regionalPackages,recommendNext};

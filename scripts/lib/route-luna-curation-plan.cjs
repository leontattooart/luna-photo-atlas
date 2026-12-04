'use strict';
// ROUTE 500: a single defensible main category per POI, while tags may overlap.
// Luna suggests classifications; this code enforces taxonomy and inventory limits.
const crypto=require('node:crypto');
const taxonomy=require('./route-category-taxonomy.cjs');
const unique=require('./route-luna-unique-ready.cjs');
const prior=require('./route-luna-research-history.cjs');
function norm(s){return String(s||'').normalize('NFKC').toLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu,' ').trim();}
function approximateStraightLineKm(a,b){
  const y1=Number(a?.latitude),y2=Number(b?.latitude),
    x1=Number(a?.longitude),x2=Number(b?.longitude);
  if(![y1,y2,x1,x2].every(Number.isFinite))return Infinity;
  const mean=((y1+y2)/2)*Math.PI/180;
  return 111.2*Math.hypot(y1-y2,(x1-x2)*Math.cos(mean));
}
function verifyPlan(plan){
  if(plan?.schema!==1||!/^[A-Z]{2}$/.test(plan.country_code)||
     !Number.isSafeInteger(plan.goal)||plan.goal<1||
     !Array.isArray(plan.categories)||!plan.campaign)throw Error('Invalid ROUTE category plan');
  const ids=new Set(),subs=new Set();
  let sum=0;
  for(const c of plan.categories){
    if(!/^[a-z_]+$/.test(c.key)||ids.has(c.key)||
      !Number.isSafeInteger(c.target)||c.target<1||
      !Array.isArray(c.subcategories)||!c.subcategories.length)
      throw Error('Invalid or duplicate category');
    ids.add(c.key);sum+=c.target;
    for(const sub of c.subcategories){
      const owners=Object.entries(taxonomy.CATEGORIES).filter(([,v])=>v.includes(sub));
      if(owners.length!==1||subs.has(sub))throw Error('Ambiguous or unknown subcategory: '+sub);
      subs.add(sub);
    }
  }
  if(sum!==plan.goal||!ids.has('temples_spiritual'))
    throw Error('Category targets must sum to the declared planning goal');
  const x=plan.campaign;
  if(!Number.isInteger(x.target_unique)||x.target_unique<1||x.target_unique>5||
    !Number.isInteger(x.discovery_target)||x.discovery_target<x.target_unique||
    x.discovery_target>10||
    !Number.isInteger(x.preferred_qualified_candidates)||
    x.preferred_qualified_candidates<x.target_unique||
    x.preferred_qualified_candidates>x.discovery_target||
    x.minimum_distinct_categories_among_ten<4||
    x.minimum_distinct_categories_among_first_five<3||
    x.maximum_temples_among_ten>2||x.maximum_temples_among_first_five>1)
    throw Error('Unsafe planning limits');
  return plan;
}
function verifyInventory(data,plan){
  if(data?.schema!==1||data.country_code!==plan.country_code||!Array.isArray(data.places)||
     typeof data.complete!=='boolean')throw Error('Invalid national inventory');
  const allowed=new Set(plan.categories.map(c=>c.key));
  for(const p of data.places){
    if(!p?.name||!p.region||!allowed.has(p.primary_category)||
       !['draft','published','rejected'].includes(p.status))
      throw Error('Inventory item has no editorial status/category/region');
  }
  return data;
}
function countByCategory(plan,inventory){
  verifyPlan(plan);verifyInventory(inventory,plan);
  const counts=Object.fromEntries(plan.categories.map(c=>[c.key,0]));
  for(const p of inventory.places)if(p.status!=='rejected')counts[p.primary_category]++;
  return plan.categories.map(c=>({...c,current:counts[c.key],
    remaining:Math.max(0,c.target-counts[c.key])}));
}
function subPair(plan,bucket,sub){
  const c=plan.categories.find(x=>x.key===bucket);
  if(!c||!c.subcategories.includes(sub))return null;
  const entry=Object.entries(taxonomy.CATEGORIES).find(([,types])=>types.includes(sub));
  return entry?{main:entry[0],sub}:null;
}
function inArea(p,area){
  if(!Number.isFinite(p.latitude)||!Number.isFinite(p.longitude))return false;
  if(!/^[A-Z]{2}$/.test(area.country_code||'')||
     !Array.isArray(area.boxes)||!area.boxes.length)return false;
  const bounds=[...area.boxes,...(Array.isArray(area.expansion_boxes)?
    area.expansion_boxes:[])];
  return bounds.some(([s,w,n,e])=>p.latitude>=s-0.025&&p.latitude<=n+0.025&&
    p.longitude>=w-0.025&&p.longitude<=e+0.025);
}
// Round 12 (country areas split into parallel packages): a package owns a
// point inside its own windows; never one inside the other package's windows;
// in the shared tolerance margin the nearest window decides. Areas without
// foreign_package_boxes are unchanged.
function ownsPackagePoint(p,area){
  if(!Array.isArray(area?.foreign_package_boxes))return true;
  const lat=p.latitude,lon=p.longitude,inside=([s,w,n,e])=>lat>=s&&lat<=n&&lon>=w&&lon<=e;
  if(area.boxes.some(inside))return true;
  if(area.foreign_package_boxes.some(inside))return false;
  const gap=([s,w,n,e])=>Math.hypot(Math.max(s-lat,0,lat-n),Math.max(w-lon,0,lon-e));
  return Math.min(...area.boxes.map(gap))<=Math.min(...area.foreign_package_boxes.map(gap));
}
function httpsUrl(value){
  try{const u=new URL(String(value||''));return u.protocol==='https:'&&
    u.hostname.includes('.')&&!/\s/.test(value)?u.toString():null;}catch{return null;}
}
function sourceKey(value){
  const u=new URL(value);u.hash='';u.searchParams.delete('utm_source');
  u.searchParams.delete('utm_medium');u.searchParams.delete('utm_campaign');
  return u.toString().replace(/\/$/,'');
}
function witnessedUrl(value,citations){
  const url=httpsUrl(value);
  if(!url||!Array.isArray(citations))return null;
  return citations.some(s=>{
    const cited=httpsUrl(s);
    return cited&&sourceKey(cited)===sourceKey(url);
  })?url:null;
}
function looksDuplicate(a,b){
  const identity=unique.duplicateAssessment(a,b);
  if(identity.kind!=='different')return true; // ambiguous must get human review
  return norm(a.name)===norm(b.name)&&norm(a.region)===norm(b.region);
}
function normalize(raw,{area,plan,inventory,citations,history=null,openSources=false}){
  if(!raw||typeof raw!=='object')return {error:'invalid_candidate'};
  const name=String(raw.name||'').trim().slice(0,140);
  const local=String(raw.local_name||'').trim().slice(0,140);
  const latitude=Number(raw.latitude),longitude=Number(raw.longitude);
  const bucket=String(raw.primary_category||''),subcategory=String(raw.subcategory||'');
  const pair=subPair(plan,bucket,subcategory),url=witnessedUrl(raw.source_url,citations);
  const reason=String(raw.reason_de||'').trim().slice(0,300);
  const appeal=Number(raw.appeal_score);
  // Only provider-cited additional URLs become leads. A model assertion
  // never becomes source proof; free source/image scouts must verify them.
  const extraUrls=Array.isArray(raw.source_lead_urls)?
    raw.source_lead_urls.slice(0,4).map(x=>witnessedUrl(x,citations)).filter(Boolean):[];
  const photoTerms=Array.isArray(raw.photo_search_terms)?
    raw.photo_search_terms.slice(0,4).map(x=>String(x||'').trim().slice(0,100))
      .filter(x=>x.length>=3&&!/^https?:/iu.test(x)):[];
  const regional=require('./route-luna-bodensee-regional.cjs'),mixed=regional.assertEnvelope(area);
  const p={name,original_name:local||name,city:mixed?String(raw.city||'').trim().slice(0,100):area.city,region:mixed?String(raw.region||'').trim().slice(0,100):area.region,
    country_code:mixed?String(raw.country_code||''):area.country_code,latitude,longitude,primary_category:bucket,experience:pair,
    source_url:url,lead_source_urls:[...new Set([url,...extraUrls].filter(Boolean))],
    photo_search_terms:[...new Set(photoTerms)].slice(0,3),source_tags:{},
    candidate_evidence_hypothesis:{
      basis_de:String(raw.evidence_basis_de||'').trim().slice(0,350),
      uncertainty_de:String(raw.evidence_uncertainty_de||'').trim().slice(0,350),
      original_urls_unverified:true,photo_count_unverified:true,
      rights_unverified:true,publication_allowed:false},
    source_provenance:'luna_web_search_citation_unverified',why_visit_de:reason,
    appeal_score:Number.isFinite(appeal)?Math.max(1,Math.min(5,appeal)):1,
    publication_allowed:false};
  // L30.2 (open discovery, new campaigns): the cited page may be a blog/list
  // that introduces several different places; it is never a duplicate signal
  // in ANY identity check (names, aliases, coordinates, stable IDs decide).
  if(openSources)p.discovery_listing_source=true;
  if(name.length<4||!pair||!url||reason.length<25||!inArea(p,area))
    return {error:!url?'missing_real_provider_citation':!pair?'category_invalid':
      !inArea(p,area)?'outside_province_boxes':'candidate_missing_fields'};
  if(mixed&&(!regional.candidate(p)||regional.duplicate(p,[...inventory.places,...(history?.history||[])])))return {error:'regional_country_scope_or_historical_duplicate'};
  if(mixed&&!regional.inPartition(p,area))return {error:'regional_other_package_partition'};
  if(!mixed&&!ownsPackagePoint(p,area))return {error:'other_package_partition'};
  if(inventory.places.some(old=>old.status!=='rejected'&&looksDuplicate(p,old)))
    return {error:'already_in_inventory'};
  if(history){
    const earlier=prior.excluded(history,p);
    if(earlier.excluded)return {error:earlier.reason,previous:earlier.prior_name};
  }
  p.candidate_ref='luna:search/'+crypto.createHash('sha256')
    .update(norm(name)+'|'+norm(area.region)+'|'+latitude.toFixed(4)+'|'+longitude.toFixed(4))
    .digest('hex').slice(0,24);
  return {candidate:p};
}
function select(items,plan,inventory,{minimumReady=plan.campaign.discovery_target,
  history=null,learned=null,softTargets=false,diversityWeight=1.6,evidencePreference=null,balancedForecast=null,imageAware=false}={}){
  if(!Number.isInteger(minimumReady)||minimumReady<1||
     minimumReady>plan.campaign.discovery_target)throw Error('Invalid photo-screened minimum');
  const deficits=countByCategory(plan,inventory);
  const remain=Object.fromEntries(deficits.map(c=>[c.key,c.remaining]));
  const base=inventory.places.filter(p=>p.status!=='rejected');
  const seen=[],rejected=[];
  const candidates=[];
  for(const p of items){
    const previous=history?.history?.find(x=>x.candidate_ref===p.candidate_ref);
    const authorizedFreeRecheck=p.free_recheck_of_history===true&&
      previous?.source_url===p.source_url&&prior.freeRecheckAllowed(previous);
    if(base.some(old=>looksDuplicate(p,old)&&
      !(authorizedFreeRecheck&&old.candidate_ref===p.candidate_ref&&
        old.status!=='published'))||seen.some(x=>looksDuplicate(x,p))||
      (history&&prior.excluded(history,p).excluded&&!authorizedFreeRecheck)){
      rejected.push({name:p.name,reason:'duplicate_or_historical_attempt'});continue;
    }
    seen.push(p);
    if(!softTargets&&!remain[p.primary_category]){
      rejected.push({name:p.name,reason:'category_target_full'});continue;
    }
    candidates.push(p);
  }
  if(softTargets){
    // Five-card work packages remain compatible with the existing engine,
    // but category/temple quotas are preferences, NOT stopping conditions.
    // User-valuable overrepresented experiences are retained, never rejected.
    const chosen=[],used=new Set(),byBucket={};
    const availableCategories=new Set(candidates.map(x=>x.primary_category)).size;
    const diversityGoal=Math.min(3,availableCategories,plan.campaign.discovery_target);
    const targetShare=Object.fromEntries(plan.categories.map(c=>[c.key,c.target/plan.goal]));
    while(chosen.length<plan.campaign.discovery_target){
      let rest=candidates.filter(p=>!used.has(p.candidate_ref));
      if(!rest.length)break;
      // L25.3: a place whose completed free image screen found no viable
      // lead is chosen only when no place with an image chance is left.
      if(imageAware&&balancedForecast){
        const seeing=rest.filter(p=>balancedForecast[p.candidate_ref]?.selection_components?.no_viable_image_lead!==true);
        if(seeing.length)rest=seeing;
      }
      const rank=p=>{
        const target=(targetShare[p.primary_category]||0)*Math.max(1,chosen.length+1);
        const surplus=(byBucket[p.primary_category]||0)-target;
        // Avoid concentrating otherwise comparable places in one city.
        const closeBy=diversityWeight>=6?
          chosen.filter(q=>approximateStraightLineKm(p,q)<5).length:0;
        if(balancedForecast)return 15*(balancedForecast[p.candidate_ref]?.relative_priority_score||0)-diversityWeight*surplus-2.4*closeBy;
        return p.appeal_score*3-diversityWeight*surplus-
          2.4*closeBy+0.4*(learned?.[p.candidate_ref]||0)+(evidencePreference?.[p.candidate_ref]||0);
      };
      const compare=(a,b)=>rank(b)-rank(a)||a.name.localeCompare(b.name);
      rest.sort(compare);
      let pick=rest[0];
      // For a five-card batch, prefer a genuinely different category when
      // it is nearly as attractive as the current top candidate. This is a
      // quality-preserving preference, never a mandatory low-quality filler.
      if(diversityWeight>=6&&chosen.length<3&&
         Object.keys(byBucket).length<diversityGoal){
        const different=rest.filter(x=>!byBucket[x.primary_category])
          .sort(balancedForecast?compare:(a,b)=>b.appeal_score-a.appeal_score||
            (evidencePreference?.[b.candidate_ref]||0)-(evidencePreference?.[a.candidate_ref]||0)||a.name.localeCompare(b.name));
        if(different.length&&
           Number(different[0].appeal_score)>=Number(pick.appeal_score)-2)
          pick=different[0];
      }
      // Give one highly attractive place with a difficult evidence path a
      // chance even in a strong batch, provided category diversity fits.
      if(balancedForecast&&chosen.length===plan.campaign.discovery_target-1){
        const challenging=p=>balancedForecast[p.candidate_ref]?.selection_components?.high_appeal_research_challenge===true;
        if(!chosen.some(challenging)){
          const categoryCount=Object.keys(byBucket).length;
          pick=rest.find(p=>challenging(p)&&categoryCount+Number(!byBucket[p.primary_category])>=diversityGoal)||pick;
        }
      }
      chosen.push(pick);used.add(pick.candidate_ref);
      byBucket[pick.primary_category]=(byBucket[pick.primary_category]||0)+1;
    }
    return {selected:chosen,rejected,ready:chosen.length>=minimumReady,
      reason:chosen.length<minimumReady?'fewer_than_required_evidence_ready_places':
        'ready_soft_diversity',
      category_counts:byBucket,
      distinct_selected_categories:Object.keys(byBucket).length,
      distinct_available_categories:availableCategories,
      preferred_distinct_categories:diversityGoal,
      diversity_preference_satisfied:Object.keys(byBucket).length>=diversityGoal,
      near_duplicate_location_pairs_under_5km:chosen.reduce((n,p,i)=>n+
        chosen.slice(0,i).filter(q=>approximateStraightLineKm(p,q)<5).length,0),
      geographic_diversity_is_soft_never_a_reason_to_reject_attraction:true,
      category_policy:'soft_targets_no_temple_category_or_subcategory_abort'};
  }
  candidates.sort((a,b)=>b.appeal_score-a.appeal_score||
    (learned?(learned[b.candidate_ref]||0)-(learned[a.candidate_ref]||0):0)||
    remain[b.primary_category]-remain[a.primary_category]||a.name.localeCompare(b.name));
  const chosen=[],used=new Set(),byBucket={},bySub={};
  const cap=plan.campaign;
  function add(p,phase){
    if(used.has(p.candidate_ref))return false;
    const b=p.primary_category,sub=p.experience.sub;
    if((byBucket[b]||0)>=remain[b]||
       (bySub[sub]||0)>=cap.maximum_same_subcategory_among_ten)return false;
    if(b==='temples_spiritual'&&
       (byBucket[b]||0)>=(phase==='first'?cap.maximum_temples_among_first_five:
       cap.maximum_temples_among_ten))return false;
    used.add(p.candidate_ref);chosen.push(p);byBucket[b]=(byBucket[b]||0)+1;
    bySub[sub]=(bySub[sub]||0)+1;return true;
  }
  // First five deliberately cover different kinds of experiences.
  for(const p of candidates)if(chosen.length<cap.target_unique&&
    !(byBucket[p.primary_category]||0))add(p,'first');
  for(const p of candidates)if(chosen.length<cap.target_unique)add(p,'first');
  if(chosen.length<cap.target_unique)return {selected:chosen,rejected,
    ready:false,reason:'fewer_than_five_cross_category_places'};
  const firstCats=new Set(chosen.map(p=>p.primary_category)).size;
  if(firstCats<cap.minimum_distinct_categories_among_first_five)return {
    selected:chosen,rejected,ready:false,reason:'first_five_not_diverse'};
  for(const p of candidates)if(chosen.length<cap.discovery_target&&
    !(byBucket[p.primary_category]||0))add(p,'rest');
  for(const p of candidates)if(chosen.length<cap.discovery_target)add(p,'rest');
  const cats=new Set(chosen.map(p=>p.primary_category)).size;
  const requiredCats=chosen.length>=cap.discovery_target?
    cap.minimum_distinct_categories_among_ten:
    cap.minimum_distinct_categories_among_first_five;
  const ready=chosen.length>=minimumReady&&cats>=requiredCats;
  return {selected:chosen,rejected,ready,
    reason:chosen.length<minimumReady?'fewer_than_required_qualified_places':
      cats<requiredCats?'category_diversity_missing':'ready',
    category_counts:byBucket};
}
module.exports={verifyPlan,verifyInventory,countByCategory,subPair,inArea,
  httpsUrl,witnessedUrl,looksDuplicate,normalize,select};

'use strict';
// ROUTE. Discovery Engine v1: pure offline classification, duplicate screening,
// cumulative diversity selection. Produces UNVERIFIED candidates only.
const { detectExperience, candidateResearchBrief } = require('./route-paid-experiences.cjs');
const {validDecision,reviewedExperience}=require('./route-category-taxonomy.cjs');
const qv2=require('./route-discovery-quality-v2.cjs');
const qv3=require('./route-selection-v3.cjs');
const COUNTRY_PROFILES = Object.freeze({
  TH: { temple: 0.10, religious: 0.10, waterfall: 0.10, market: 0.14, beach: 0.16,
    skybar: 0.07, combat_sports: 0.07, theatre: 0.08, event_venue: 0.08 },
  VN: { temple: 0.12, religious: 0.12, waterfall: 0.10, market: 0.14, beach: 0.16 },
  ID: { temple: 0.12, religious: 0.12, waterfall: 0.12, market: 0.14, beach: 0.16 },
  MY: { temple: 0.12, religious: 0.12, waterfall: 0.10, market: 0.14, beach: 0.16 },
  JP: { temple: 0.14, religious: 0.14, waterfall: 0.10, market: 0.14, beach: 0.16,
    sumo: 0.06, theatre: 0.08, skybar: 0.07 },
});
const DEFAULT_SUBCAP = 0.16;
const DEFAULT_MAINCAP = 0.34;
const REPEATABLE = new Set(['temple', 'religious', 'waterfall', 'market', 'beach', 'park', 'museum', 'viewpoint',
  'sumo', 'combat_sports', 'sports_venue', 'skybar', 'nightclub', 'theatre', 'arts_centre', 'live_music', 'event_venue']);
const TWO_PI = Math.PI * 2;

function normalizeName(value) {
  return String(value ?? '').normalize('NFKD').toLocaleLowerCase('und')
    .replace(/\p{M}/gu, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/\s+/g, ' ');
}
function coordinates(place) {
  const latitude = Number(place.latitude ?? place.lat);
  const longitude = Number(place.longitude ?? place.lon);
  return Number.isFinite(latitude) && Math.abs(latitude) <= 85 &&
    Number.isFinite(longitude) && Math.abs(longitude) <= 180 ? { latitude, longitude } : null;
}
function meters(a, b) {
  const r = Math.PI / 180, lat1 = a.latitude * r, lat2 = b.latitude * r;
  const dlat = (b.latitude - a.latitude) * r;
  let dlon = (b.longitude - a.longitude) * r;
  if (dlon > Math.PI) dlon -= TWO_PI;
  if (dlon < -Math.PI) dlon += TWO_PI;
  const h = Math.sin(dlat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dlon / 2) ** 2;
  return 6371000 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(Math.max(0, 1 - h)));
}
function classification(place) {
  const t = place.source_tags || {};
  const kind = String(place.kind || '').toLowerCase();
  const amenity = String(t.amenity || '');
  const natural = String(t.natural || '');
  const historic = String(t.historic || '');
  const special = detectExperience(t, place.name, kind);
  if (special) return special;
  if(place.lead_experience_type && place.source_kind==='editorial_experience_lead' &&
    qv3.ACTIVITY_TYPES[place.lead_experience_type]){
    const [main,sub]=qv3.ACTIVITY_TYPES[place.lead_experience_type];
    return {main,sub,experience_type:'unverified_editorial_experience_lead',
      access_hint:'unknown',schedule_type:'session_dependent',
      category_source:'independent_sources_require_recheck'};
  }
  if(amenity==='bar'&&t.tourism==='viewpoint')
    return {main:'nightlife',sub:'scenic_bar',
      experience_type:'scenic_bar_venue',schedule_type:'venue_hours',
      access_hint:'minimum_spend_possible'};
  const sports=String(t.sport||'').toLowerCase();
  const label=String(place.name||'');
  if(/(?:cooking\s+(?:class|school)|thai\s+cooking|โรงเรียนสอนทำอาหาร)/i.test(label) &&
    (t.amenity==='school'||t.craft==='cooking'||/cooking/i.test(label)))
    return {main:'activities',sub:'cooking_class',schedule_type:'session_dependent',
      experience_type:'class_or_workshop_unverified'};
  if(/(?:diving|scuba)/i.test(label)&&/(?:diving|scuba)/.test(sports))
    return {main:'activities',sub:'diving_trip',schedule_type:'session_dependent',
      experience_type:'activity_operator_unverified'};
  if(/(?:kayak|canoe|rafting)/i.test(label)&&
     /(?:kayaking|canoe|rafting)/.test(sports))
    return {main:'activities',sub:/rafting/i.test(label)?'rafting':'kayaking',
      schedule_type:'session_dependent',experience_type:'activity_operator_unverified'};
  if(amenity==='boat_rental'&&/(?:boat|kayak|canoe|longtail)/i.test(label))
    return {main:'activities',sub:'boat_tour',
      experience_type:'boat_rental_not_a_verified_guided_tour',
      schedule_type:'session_dependent'};
  if(t.leisure==='water_park')
    return {main:'activities',sub:'water_park',
      experience_type:'water_park_venue',schedule_type:'venue_hours'};
  if (kind === 'temple' || historic === 'temple' ||
      amenity === 'place_of_worship' && t.religion === 'buddhist' ||
      /(?:^wat(?:\s|[-–(]|$)|^วัด)/iu.test(String(place.name || '')))
    return { main: 'culture', sub: 'temple' };
  if (amenity === 'place_of_worship' || kind === 'religious')
    return { main: 'culture', sub: 'religious' };
  if(kind==='beach'||natural==='beach')
    return qv3.isInlandRiverBeach({...place,source_tags:t})?
      {main:'nature',sub:'river_beach',category_uncertainty:'inland_sandbank_seasonal_access_unverified'}:
      {main:'coast',sub:'beach'};
  if (natural === 'waterfall' || t.waterway === 'waterfall')
    return { main: 'nature', sub: 'waterfall' };
  if (natural === 'peak') return { main: 'nature', sub: 'mountain' };
  if (natural === 'cave_entrance') return { main: 'nature', sub: 'cave' };
  if (kind === 'nature' || ['park', 'garden', 'nature_reserve'].includes(t.leisure))
    return { main: 'nature', sub: 'park' };
  const website=[t.website,t['contact:website'],t['operator:website'],t.shop]
    .filter(Boolean).join(' ').toLowerCase();
  if((t.shop==='mall'||t.shop==='department_store'||
      /(?:shoppingcenter|shopping-centre|centralpattana)/.test(website)||
      /(?:\bshopping\s+(?:mall|center|centre)\b|\bdepartment\s+store\b)/i.test(place.name)) &&
      (amenity==='marketplace'||t.shop))
    return {main:'shopping',sub:'shopping_mall'};
  if(/(?:floating\s+market|ตลาดน้ำ)/iu.test(String(place.name||'')))
    return {main:'markets_food',sub:'floating_market'};
  if(amenity==='marketplace'||t.shop==='market')
    return {main:'markets_food',sub:'market'};
  if(t.tourism==='theme_park')return {main:'activities',sub:'theme_park'};
  if(t.tourism==='zoo')return {main:'activities',sub:'zoo'};
  if (kind === 'food_drink') return { main: 'markets_food', sub: 'culinary' };
  if (kind === 'nightlife') return { main: 'nightlife', sub: 'nightlife' };
  if (kind === 'museum' || ['museum', 'gallery'].includes(t.tourism))
    return { main: 'museums_art', sub: t.tourism === 'gallery' ? 'gallery' : 'museum' };
  if (kind === 'viewpoint' || t.tourism === 'viewpoint')
    return { main: 'viewpoints', sub: 'viewpoint' };
  if (kind === 'neighborhood') return { main: 'neighborhoods', sub: 'district' };
  if (kind === 'activity' || kind === 'event') return { main: 'activities', sub: kind };
  if (historic) return { main: 'culture', sub: historic };
  if (t.tourism === 'artwork') return { main: 'museums_art', sub: 'artwork' };
  return { main: 'other_sights', sub: 'sight' };
}
function normalizePlace(input, countryCode, cityFallback) {
  if (!input || typeof input !== 'object' || input.record_type === 'event_occurrence') return null;
  const pos = coordinates(input);
  const country = String(input.country_code || countryCode || '').toUpperCase();
  if (!pos || !/^[A-Z]{2}$/.test(country) || country !== countryCode) return null;
  const name = String(input.name || '').trim();
  if (name.length < 2) return null;
  const externalId = String(input.external_id || '').trim();
  const id = String(input.id || '').trim();
  const aliases = [input.original_name, ...(Array.isArray(input.aliases) ? input.aliases : [])]
    .filter(x => typeof x === 'string' && x.trim().length >= 2);
  const sourceTags = input.source_tags && typeof input.source_tags === 'object' ? input.source_tags : {};
  const ids = new Set([externalId, ...(Array.isArray(input.external_ids) ? input.external_ids : [])]
    .filter(Boolean).map(String));
  // Existing ROUTE. IDs may encode the original OSM object.
  const osm = id.match(/^osm-(node|way|relation)-(\d+)$/);
  if (osm) ids.add('osm:' + osm[1] + '/' + osm[2]);
  if (id) ids.add('route:' + id);
  if (input.source_url && /^https:\/\/www\.openstreetmap\.org\/(node|way|relation)\/\d+$/.test(input.source_url)) {
    ids.add('osm:' + input.source_url.replace('https://www.openstreetmap.org/', ''));
  }
  const wikidata = String(sourceTags.wikidata || input.wikidata || '').toUpperCase();
  const result = {
    id: id || null, external_id: externalId || null, external_ids: [...ids],
    name, original_name: input.original_name || null, aliases,
    city: String(input.city || cityFallback || 'Unbekannt').trim(),
    region: input.region || null,
    region_id:input.region_id||null,
    region_source:input.region_source||null,
    source_kind:input.source_kind||null,
    lead_experience_type:input.lead_experience_type||null,
    lead_status:input.lead_status||null,
    lead_source_urls:Array.isArray(input.lead_source_urls)?input.lead_source_urls.slice(0,5):[],
    province_verified:input.province_verified===true,
    country_code: country,
    kind: input.kind || 'sight', ...pos, source_tags: sourceTags,
    source_url: input.source_url || null,
    wikidata: /^Q\d+$/.test(wikidata) ? wikidata : null,
    editorial_status: input.editorial_status || 'candidate',
    location_approximate: Boolean(input.location_approximate),
  };
  const review=validDecision(input.category_review)?input.category_review:null;
  result.category_review=review;
  result.experience = reviewedExperience(review,classification(result));
  result.access_hint = result.experience.access_hint || 'unknown';
  result.schedule_type = result.experience.schedule_type || 'none_or_venue_hours';
  return result;
}
function hasSameName(a, b) {
  const x = new Set([a.name, ...a.aliases].map(normalizeName).filter(Boolean));
  return [b.name, ...b.aliases].some(y => x.has(normalizeName(y)));
}
function matchAgainst(candidate, existing) {
  let uncertain = null;
  for (const old of existing) {
    if (candidate.country_code !== old.country_code) continue;
    const distance = meters(candidate, old);
    const sameId = candidate.external_ids.some(id => old.external_ids.includes(id));
    const sameQ = candidate.wikidata && old.wikidata && candidate.wikidata === old.wikidata;
    const sameName = hasSameName(candidate, old);
    if (sameId || sameQ) {
      if (distance <= 1500) return { status: 'duplicate', of: old.id || old.external_id || old.name, reason: sameId ? 'external_id' : 'wikidata' };
      uncertain ??= { status: 'needs_review', of: old.id || old.external_id || old.name, reason: 'id_coordinate_conflict' };
      continue;
    }
    if (sameName && distance <= 175) {
      return { status: 'duplicate', of: old.id || old.external_id || old.name, reason: 'same_name_nearby' };
    }
    // Nearby but distinct places (e.g. neighboring temples) must not be auto-merged.
    if ((sameName && distance <= 1200) ||
        (distance <= 35 && candidate.experience.main === old.experience.main &&
        normalizeName(candidate.name).includes(normalizeName(old.name).slice(0, 8)) &&
        normalizeName(old.name).length >= 8)) {
      uncertain ??= { status: 'needs_review', of: old.id || old.external_id || old.name, reason: 'possible_nearby_duplicate' };
    }
  }
  return uncertain || { status: 'new', of: null, reason: 'no_match' };
}
// 2.2-km spatial cells + exact-ID index: avoids O(N²) comparisons on country extracts.
const CELL = 0.02;
function makeIndex() { return { spatial:new Map(), external:new Map(), wikidata:new Map() }; }
function spatialKey(lat, lon) {
  return Math.floor((lat + 90) / CELL) + ':' + Math.floor((lon + 180) / CELL);
}
function appendMap(map, key, place) {
  const list = map.get(key);
  if (list) list.push(place); else map.set(key,[place]);
}
function addToIndex(index, p) {
  appendMap(index.spatial, spatialKey(p.latitude,p.longitude),p);
  for (const id of p.external_ids) appendMap(index.external, p.country_code+'|'+id,p);
  if (p.wikidata) appendMap(index.wikidata,p.country_code+'|'+p.wikidata,p);
}
function matchIndexed(p, index) {
  const candidates = new Set();
  for (const id of p.external_ids) {
    for (const old of index.external.get(p.country_code+'|'+id) || []) candidates.add(old);
  }
  if (p.wikidata) for (const old of index.wikidata.get(p.country_code+'|'+p.wikidata) || []) candidates.add(old);
  const latIndex = Math.floor((p.latitude + 90) / CELL);
  const lonIndex = Math.floor((p.longitude + 180) / CELL);
  for (let y=-1;y<=1;y++) for (let x=-1;x<=1;x++) {
    const key=(latIndex+y)+':'+(lonIndex+x);
    for (const old of index.spatial.get(key) || []) candidates.add(old);
  }
  return matchAgainst(p,[...candidates]);
}
function tally(items) {
  const main = {}, sub = {}, city = {}, cityMain = {};
  for (const p of items) {
    const m = p.experience.main, s = p.experience.sub, c = p.city || 'Unbekannt';
    main[m] = (main[m] || 0) + 1;
    sub[s] = (sub[s] || 0) + 1;
    city[c] = (city[c] || 0) + 1;
    cityMain[c + '|' + m] = (cityMain[c + '|' + m] || 0) + 1;
  }
  return { total: items.length, main, sub, city, cityMain };
}
function signalScore(p) {
  return (p.wikidata ? 3 : 0) + (p.source_tags.wikipedia ? 2 : 0) +
    (p.source_url ? 1 : 0) + (p.original_name ? 0.5 : 0) -
    (p.location_approximate ? 0.6 : 0) +
    (p.experience.experience_type ? 1 : 0);
}
function selectBalanced(newCandidates, existing, { limit, countryCode, mainCap = DEFAULT_MAINCAP, qualityV2=false,qualityV3=false }) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 20000) throw Error('limit muss zwischen 1 und 20000 liegen.');
  const profile = COUNTRY_PROFILES[countryCode] || {};
  const desiredTotal = existing.length + limit;
  const counts = tally(existing), selected = [], queue = [...newCandidates];
  const additions=qv2.initialCounts(),caps=qv2.runCaps(limit);
  const assessments=new WeakMap();
  function assess(p){
    let item=assessments.get(p);
    if(!item){
      const base=qv2.visitAssessment(p);
      const guarded=qualityV3?qv3.safeScore(p,base.score):null;
      item=guarded?{...base,score:guarded.score,
        signals:[...base.signals,...guarded.risk.warnings],
        risk_assessment:guarded.risk}:base;
      assessments.set(p,item);
    }
    return item;
  }
  // Pre-existing excess is not deleted: restrict the additions instead.
  while (selected.length < limit && queue.length > 0) {
    let bestIndex = -1, bestScore = -Infinity;
    for (let i = 0; i < queue.length; i++) {
      const p = queue[i], m = p.experience.main, s = p.experience.sub, c = p.city;
      const maxMain = Math.max(1, Math.floor(desiredTotal * mainCap));
      const subShare = profile[s] || DEFAULT_SUBCAP;
      const maxSub = Math.max(1, Math.floor(desiredTotal * subShare));
      if ((counts.main[m] || 0) >= maxMain) continue;
      if(qualityV3&&assess(p).risk_assessment?.hard_reject)continue;
      if(qualityV2&&assess(p).score < -1.0)continue;
      if(qualityV3&&!qv3.allowedBySubCap(p,additions,limit))continue;
      if(qualityV2&&!qv2.permitted(p,additions,caps,{countryCode}))continue;
      if (REPEATABLE.has(s) && (counts.sub[s] || 0) >= maxSub) continue;
      // Prioritize scarce experiences and regions without inventing "quality" scores.
      const mainNeed = 1 - (counts.main[m] || 0) / Math.max(1, desiredTotal);
      const subNeed = 1 - (counts.sub[s] || 0) / Math.max(1, desiredTotal);
      const cityNeed = 1 / Math.sqrt(1 + (counts.city[c] || 0));
      const cityMainNeed = 1 / Math.sqrt(1 + (counts.cityMain[c + '|' + m] || 0));
      const region=qv2.provinceKey(p);
      const score=qualityV3?
        assess(p).score+qv3.rankingBonus(p,additions):
        qualityV2?
          assess(p).score+
          1.8*mainNeed+1.2*subNeed+
          3.5/Math.sqrt(1+(additions.region[region]||0))+
          1.4/Math.sqrt(1+(additions.main[m]||0))-
          (qv2.isMetro(p)?0.6:0):
          signalScore(p)+2*mainNeed+2*subNeed+
            2.5*cityNeed+1.5*cityMainNeed;
      if (score > bestScore || (score === bestScore && bestIndex >= 0 &&
        p.name.localeCompare(queue[bestIndex].name) < 0)) {
        bestScore = score;
        bestIndex = i;
      }
    }
    if (bestIndex === -1) break;
    const [pick] = queue.splice(bestIndex, 1);
    if(qualityV2)qv2.tallyAdd(pick,additions);
    const assessment=qualityV2?assess(pick):null;
    selected.push({ ...pick, discovery_status: 'proposed', verification_status: 'unverified',
      review_status: 'candidate', selection_score: Number(bestScore.toFixed(3)),
      ...(assessment?{visit_assessment:assessment,
        ...(qualityV3?{visit_risk:assessment.risk_assessment}:{}),
      }:{}),publication_allowed:false });
    counts.total++;
    counts.main[pick.experience.main] = (counts.main[pick.experience.main] || 0) + 1;
    counts.sub[pick.experience.sub] = (counts.sub[pick.experience.sub] || 0) + 1;
    counts.city[pick.city] = (counts.city[pick.city] || 0) + 1;
    const cm = pick.city + '|' + pick.experience.main;
    counts.cityMain[cm] = (counts.cityMain[cm] || 0) + 1;
  }
  return { selected, unselected: queue, before: tally(existing), after: counts,
    rules: { maximum_main_share: mainCap, subcategory_share: profile,
      default_repeat_share: DEFAULT_SUBCAP,
      quality_v2_enabled:qualityV2,
      quality_v3_enabled:qualityV3,
      ...(qualityV3?{max_subcategory_share_per_new_batch:qv3.AUDIT_SUBCATEGORY_CAP,
        province_bonus_model:'soft_weight_prefer_travel_value_over_singleton_geography',
        independent_source_verification_performed:false}:{}),
      ...(qualityV2?{per_new_batch_caps:caps,minimum_heuristic_visit_score:-1.0}:{}),
    }, additions };
}
function planDiscovery({ candidates, existing, countryCode, city, limit = 500, budgetUsd = 50, now = new Date().toISOString(), qualityV2=false,qualityV3=false }) {
  if (!/^[A-Z]{2}$/.test(String(countryCode || ''))) throw Error('Gültigen zweistelligen Ländercode angeben.');
  if (!Number.isFinite(budgetUsd) || budgetUsd < 0 || budgetUsd > 10000) throw Error('Ungültiges Budget.');
  if (!Array.isArray(candidates) || !Array.isArray(existing)) throw Error('candidates und existing müssen Arrays sein.');
  // Count each real existing place only once, including overlaps between
  // the local reservation registry, Supabase exports and existing app catalog.
  const known = [], knownIndex = makeIndex();
  for (const raw of existing) {
    const p = normalizePlace(raw, countryCode, city);
    if (!p || matchIndexed(p,knownIndex).status === 'duplicate') continue;
    known.push(p); addToIndex(knownIndex,p);
  }
  const novel = [], duplicates = [], needsReview = [], ignored = [];
  const seenIndex = knownIndex;
  for (const input of candidates) {
    const p = normalizePlace(input, countryCode, city);
    if (!p) { ignored.push({ reason: 'invalid_or_outside_country', name: input?.name || null }); continue; }
    const explicit = input.existing_route_place;
    const found = explicit?.status === 'existing'
      ? { status: 'duplicate', of: explicit.legacy_id || null, reason: 'legacy_match' }
      : explicit?.status === 'possible'
      ? { status: 'needs_review', of: explicit.legacy_id || null, reason: 'legacy_possible' }
      : input.possible_duplicate_of
      ? { status: 'needs_review', of: input.possible_duplicate_of, reason: 'upstream_possible' }
      : matchIndexed(p, seenIndex);
    if (found.status === 'duplicate') { duplicates.push({ candidate: p, match: found }); continue; }
    if (found.status === 'needs_review') { needsReview.push({ candidate: p, match: found }); continue; }
    novel.push(p);
    // Reserve identity inside the current batch; prevents within-run duplicates.
    addToIndex(seenIndex,p);
  }
  const shortlist=qualityV2?qv2.shortlistCandidates(novel,limit):
    {candidates:novel,screened_out:0};
  const selected = selectBalanced(shortlist.candidates, known,
    { limit, countryCode, qualityV2, qualityV3 });
  return {
    schema: 1, engine: 'ROUTE Discovery v1', generated_at: now,
    country_code: countryCode, requested_new_places: limit,
    budget: { limit_usd: budgetUsd, spent_usd: 0, paid_apis_enabled: false },
    release_status: 'unverified_candidates_only',
    counts: {
      incoming: candidates.length, existing: known.length, valid_novel: novel.length,
      proposed: selected.selected.length, existing_duplicates: duplicates.length,
      needs_manual_duplicate_review: needsReview.length, invalid: ignored.length,
      not_selected: novel.length-selected.selected.length,
      prescreened_out_by_ranked_shortlist:shortlist.screened_out,
      actively_considered:shortlist.candidates.length,
      missing_to_goal: Math.max(0, limit - selected.selected.length),
    },
    variety: { before: selected.before, after: selected.after,
      additions: selected.additions, rules: selected.rules },
    selection_engine:qualityV3?'experience_diversity_v3':qualityV2?'visit_value_region_v2':'discovery_v1',
    research_queue: selected.selected.map(candidateResearchBrief),
    selected: selected.selected, duplicates, needs_review: needsReview,
    deferred: selected.unselected,
    deferred_scope:qualityV2?'only_candidates_within_ranked_shortlist':'all_novel_candidates',
    invalid: ignored,
    notes: [
      'Nur Vorschlaege: keine Fakten-, Foto- oder Lizenzpruefung.',
      'Kostenpflichtige Sehenswuerdigkeiten und Erlebnisse sind erwuenscht; kostenpflichtige API-Aufrufe sind weiterhin deaktiviert.',
      'Ein Veranstaltungsort ist ein Ort. Einzelne Veranstaltungen sind separate Termine und keine neuen POIs.',
      'Keine Supabase-Schreiboperation und keine App-Veroeffentlichung.',
      'Kategoriegrenzen gelten fuer bestehenden und neu vorgeschlagenen Bestand zusammen.',
      'Eine unvollstaendige Kategorieauswahl wird nicht mit ungeeigneten Orten aufgefuellt.',
    ],
  };
}
module.exports = { COUNTRY_PROFILES, normalizeName, coordinates, meters,
  classification, normalizePlace, matchAgainst, tally, selectBalanced, planDiscovery };
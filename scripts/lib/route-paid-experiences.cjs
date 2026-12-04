'use strict';
// Paid/ticketed experiences are first-class travel discoveries, not exclusions.
// These are research HINTS, not verified prices, availability, event dates or opening hours.
function words(value) {
  return String(value || '').toLowerCase().split(/[;,|]/).map(x => x.trim()).filter(Boolean);
}
function rooftopEvidence(tags, name) {
  const n = String(name || '');
  const marked = [
    tags.rooftop, tags['bar:theme'], tags.theme, tags['location'], tags.level,
    tags.description, tags['name:en']
  ].map(x => String(x || '').toLowerCase()).join(' ');
  return /(?:rooftop|roof.?top|sky.?bar|sky.?lounge|terrace.?bar)/i.test(n) ||
    /(?:rooftop|roof.?top|sky.?bar|roof terrace)/i.test(marked) ||
    ['yes','true'].includes(String(tags.rooftop || '').toLowerCase());
}
function detectExperience(tags = {}, name = '', kind = '') {
  const t = tags && typeof tags === 'object' ? tags : {};
  const amenity = String(t.amenity || '').toLowerCase();
  const leisure = String(t.leisure || '').toLowerCase();
  const label = String(name || '');
  const sports = words(t.sport);
  const arena = ['stadium','sports_hall','sports_centre'].includes(leisure) ||
    ['events_venue','theatre'].includes(amenity);
  const museum = ['museum','gallery'].includes(t.tourism) ||
    /(?:museum|gallery|exhibition)/i.test(label);
  const sportsVenueName = /(?:arena|stadium|hall|dojo|gym|fight|tournament|training)/i.test(label);
  const sumo = sports.includes('sumo') || (!museum && sportsVenueName &&
    /(?:^|[\s(-])sumo(?:$|[\s)-])/i.test(label));
  const trainingName=/(?:academy|training|gym|school|camp|classes|fitness)/i.test(label);
  const multipurposeArena=/(?:arena|convention|exhibition|impact)/i.test(label) &&
    sports.length>=2 && !/muay[\s-]?thai|thai[\s-]?boxing/i.test(label);
  if(multipurposeArena && amenity!=='theatre')return {
    main:'performances',sub:'event_venue',
    experience_type:'multipurpose_event_venue',
    access_hint:'ticket_or_booking_likely',
    schedule_type:'event_dependent',
    category_uncertainty:'multisport_arena_not_dedicated_combat_venue',
  };
  const fight = sports.some(s => ['boxing','kickboxing','muay_thai','muay thai'].includes(s)) ||
    (!museum && (arena || sportsVenueName) &&
    /(?:muay[\s-]?thai|thai[\s-]?boxing|boxing stadium)/i.test(label));
  if (sumo) {
    return {
      main:'live_sports',sub:'sumo',
      experience_type:arena?'live_sport_venue':'sports_training_venue',
      access_hint:'ticket_or_booking_likely',schedule_type:'event_dependent',
    };
  }
  if (fight) {
    return {
      main:trainingName?'activities':'live_sports',
      sub:trainingName?'training':'combat_sports',
      experience_type:trainingName?'bookable_training_session':arena?'live_sport_venue':'sports_training_venue',
      access_hint:'ticket_or_booking_likely',
      schedule_type:trainingName?'session_dependent':arena?'event_dependent':'session_dependent',
    };
  }
  if (amenity === 'theatre') return {
    main:'performances',sub:'theatre',experience_type:'performance_venue',
    access_hint:'ticket_or_booking_likely',schedule_type:'event_dependent',
  };
  if (amenity === 'arts_centre') return {
    main:'performances',sub:'arts_centre',experience_type:'cultural_venue',
    access_hint:'unknown',schedule_type:'program_dependent',
  };
  if (['music_venue','events_venue'].includes(amenity)) return {
    main:'performances',sub:amenity==='music_venue'?'live_music':'event_venue',
    experience_type:'event_venue',access_hint:'ticket_or_booking_likely',
    schedule_type:'event_dependent',
  };
  if (leisure === 'stadium') return {
    main:'live_sports',sub:'sports_venue',experience_type:'sports_venue',
    access_hint:'unknown',schedule_type:'event_dependent',
  };
  if (amenity === 'bar' && rooftopEvidence(t,label) ||
      ['nightlife','food_drink'].includes(kind) && rooftopEvidence(t,label)) {
    return {
      main:'nightlife',sub:'skybar',experience_type:'rooftop_venue',
      access_hint:'purchase_or_minimum_spend_possible',schedule_type:'venue_hours',
    };
  }
  if (amenity === 'nightclub') return {
    main:'nightlife',sub:'nightclub',experience_type:'nightlife_venue',
    access_hint:'entry_fee_possible',schedule_type:'venue_hours',
  };
  return null;
}
const FIELD_SETS = Object.freeze({
  event_dependent: ['official_venue','official_program','specific_event_dates',
    'ticket_price_and_currency','ticket_conditions','official_booking_link',
    'venue_entry','age_restrictions','visit_duration','cancellation_policy'],
  session_dependent: ['official_operator','class_or_training_schedule',
    'session_price_and_currency','official_booking_link','participant_requirements',
    'age_restrictions','visit_duration'],
  program_dependent: ['official_operator','current_program','specific_event_dates',
    'admission_price','ticket_conditions','official_booking_link','venue_entry'],
  venue_hours: ['official_venue','current_opening_hours','minimum_spend_or_menu_prices',
    'reservation','dress_code','age_restrictions','entry_conditions','view_or_experience'],
});
function researchChecklist(place) {
  const exp = place.experience || detectExperience(place.source_tags,place.name,place.kind);
  const base = ['identity_and_visitor_entrance','actual_experience','source_evidence',
    'visit_duration','photo_identity_and_usage_rights'];
  if (!exp) return [...base,'opening_hours_if_applicable','admission_if_applicable'];
  return [...new Set([...base,...(FIELD_SETS[exp.schedule_type] || [])])];
}
function candidateResearchBrief(place) {
  const exp = place.experience || detectExperience(place.source_tags,place.name,place.kind);
  const knownCity=place.city&&String(place.city).toLowerCase()!=='unbekannt'
    ?place.city:null;
  const loc=[place.name,knownCity,place.region,place.country_code]
    .filter(Boolean).join(' ');
  return {
    place_ref:place.id || place.external_id,
    name:place.name,
    priority:exp ? 'experience_with_schedule_or_price' : 'standard',
    paid_experience_candidate:Boolean(exp && exp.access_hint !== 'unknown'),
    price_verified:false, dates_verified:false, booking_verified:false,
    access_hint:exp?.access_hint || 'unknown',
    schedule_type:exp?.schedule_type || 'none_or_venue_hours',
    required_fields:researchChecklist(place),
    recommended_queries:exp && ['event_dependent','program_dependent','session_dependent'].includes(exp.schedule_type)
      ? [loc+' official schedule tickets',loc+' official venue booking entry']
      : exp && exp.schedule_type === 'venue_hours'
      ? [loc+' official website opening hours minimum spend reservation']
      : [loc+' official visitor information'],
    note:'Suchvorschläge, keine durchgeführte Webrecherche. Preise, Termine und Buchbarkeit bleiben ungeprüft.',
  };
}
module.exports = {detectExperience, rooftopEvidence, researchChecklist, candidateResearchBrief};
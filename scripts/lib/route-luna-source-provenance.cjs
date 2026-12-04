'use strict';
// Classify publisher identity separately from a page's matching venue title.
// Matching the museum name does NOT turn a travel article into an operator page.
const sitePolicy=require('./route-luna-site-policy.cjs');
function host(url){
  try{
    const u=new URL(url);
    return u.protocol==='https:'&&!u.username&&!u.password?
      u.hostname.toLowerCase().replace(/^www\./u,''):null;
  }catch{return null;}
}
// Verified official local municipal and destination-tourism domains for
// Germany's lake shore. Do NOT trust the entire .de TLD as a public body.
const GERMAN_OFFICIAL_CITY=new Set([
  'konstanz.de','ueberlingen.de','meersburg.de','friedrichshafen.de',
  'bodenseekreis.de','landkreis-konstanz.de','landkreis-lindau.de','langenargen.de']);
const GERMAN_OFFICIAL_TOURISM=new Set([
  'lindau.de','konstanz-info.de','konstanz-info.com','lindau-tourismus.de',
  'ueberlingen-bodensee.de']);
function germanOfficial(url,place={}){
  if(place.country_code!=='DE')return null;
  const h=host(url);
  if(GERMAN_OFFICIAL_CITY.has(h))return 'named_german_municipality';
  if(GERMAN_OFFICIAL_TOURISM.has(h))return 'named_german_official_tourism';
  return null;
}
function publicAuthority(url){
  const h=host(url);
  if(!h)return false;
  return h==='tourismthailand.org'||h.endsWith('.tourismthailand.org')||
    h==='thailand.go.th'||h.endsWith('.go.th')||
    h==='gov.uk'||h.endsWith('.gov.uk')||
    h==='gov.au'||h.endsWith('.gov.au')||
    h==='gov.nz'||h.endsWith('.gov.nz')||
    h==='gov'||h.endsWith('.gov')||
    /(?:^|\.)gov\.[a-z]{2,3}$/u.test(h);
}
function declaredOperatorHosts(place={}){
  return new Set([place.official_url,place.operator_url,place.official_website,
    place.source_tags?.website,place.source_tags?.['operator:website']]
    .map(host).filter(Boolean));
}
// Explicitly verified place-specific publisher bindings, not a domain-wide
// whitelist. The reference is independent of the attraction's own claim.
// Do not use a directory, scraped name match or model-declared host alone.
const VERIFIED_OPERATORS=[
  {country:'DE',names:['vineum bodensee'],host:'vineum-bodensee.de',
   reference:'https://www.meersburg.de/de/Tourismus/Kultur/vineum-bodensee'},
];
const norm=x=>String(x||'').normalize('NFKC').trim().toLowerCase();
function verifiedOperator(url,place){
  const h=host(url);
  const names=[place.name,place.original_name,...(place.aliases||[])].map(norm);
  return VERIFIED_OPERATORS.some(x=>x.country===place.country_code&&x.host===h&&
    x.names.some(n=>names.includes(norm(n))));
}
function identityMatched(record,place){
  if(!record)return false;
  // A stale or forged semantic receipt may not fall back to a name match.
  return record.semantic_identity_review?
    require('./route-luna-source-identity-review.cjs').valid(record,place):
    sitePolicy.titleRelevant(record,place);
}
function independentAuthority(url,place,{generic=false}={}){
  return publicAuthority(url)||Boolean(germanOfficial(url,place))||generic&&Boolean(genericAuthority(url,place));
}
// L21.9: country-independent rules instead of hand-kept domain lists.
// (1) the municipality's own domain (or its tourism domain) in the country's
// TLD, derived from the place's own municipality name; (2) public-sector
// TLD patterns; (3) an operator site explicitly labelled as "Web/Website" on
// such a page. The page must still match the venue identity, and every fact
// still needs its exact quote, freshness limit and skeptic review.
const CC_TLD={GB:'uk'};
const GOV_PATTERN=/(?:^|\.)(?:gv\.at|admin\.ch|gouv\.fr|bund\.de|gob\.[a-z]{2}|gov\.[a-z]{2,3}|govt\.[a-z]{2}|go\.[a-z]{2}|gouv\.[a-z]{2}|gc\.ca)$/u;
const CITY_PREFIX=['','stadt','gemeinde','markt','commune','comune','ville','mairie','ayuntamiento','gemeente','kommune'];
const TOURISM=['tourismus','tourism','tourisme','turismo','touristinfo','info','erleben','visit','urlaub','ferien'];
function folded(x){
  const base=String(x||'').toLowerCase();
  return [...new Set([base.replace(/ä/gu,'ae').replace(/ö/gu,'oe').replace(/ü/gu,'ue').replace(/ß/gu,'ss'),base])]
    .map(v=>v.normalize('NFD').replace(/[\u0300-\u036f]/gu,'').replace(/[^a-z0-9]+/gu,''));
}
function municipalityKeys(place={}){
  const names=[place.city,place.municipality,place.locality].filter(x=>typeof x==='string'&&x.trim());
  const keys=new Set();
  for(const n of names){
    const core=n.split(/\s*[,(]\s*|\s+(?:am|an der|an|im|in|bei|ob|unter|sur|sul|sulla|de|del|di)\s+/iu)[0];
    for(const v of [...folded(core),...folded(n)])if(v.length>=4)keys.add(v);
  }
  return keys;
}
function genericEnabled(row){
  if(row?.source_authority_policy===undefined)return false;
  if(row.source_authority_policy!==require('./route-luna-coordinator-mode.cjs').SOURCE_AUTHORITY_POLICY)throw Error('Invalid immutable source authority row policy');
  return true;
}
// L22: the place's own website for the card link. Priority: an attested
// operator page (fetched, identity-matched), then a website explicitly
// labelled on an identity-matched official page, then the identity-matched
// official municipality/tourism page of the place itself. Never portals.
function officialWebsite(place,records=[]){
  const named=(records||[]).filter(r=>identityMatched(r,place)&&r.historical_event_risk!==true);
  const origin=u=>{try{const x=new URL(u);return x.protocol==='https:'?x.origin+'/':null;}catch{return null;}};
  const op=named.find(r=>classify(r.source_url,place,r,records,{generic:true})==='independently_attested_named_operator');
  if(op&&origin(op.source_url))return {url:origin(op.source_url),basis:'attested_operator_page'};
  const links=require('./route-luna-free-original-source-screen.cjs').officialLinks;
  for(const r of named)if(independentAuthority(r.source_url,place,{generic:true})){
    const l=links(r)[0];if(l&&origin(l))return {url:l,basis:'labelled_on_official_page',labelled_on:r.source_url};
  }
  const page=named.find(r=>['named_municipality_generic','named_official_tourism_generic','named_german_municipality','named_german_official_tourism','named_public_authority'].includes(classify(r.source_url,place,r,records,{generic:true})));
  return page?{url:page.source_url,basis:'official_place_page'}:null;
}
function genericAuthority(url,place={}){
  const h=host(url);
  if(!h)return null;
  if(GOV_PATTERN.test(h))return 'named_public_authority';
  const labels=h.split('.');
  if(labels.length<2||!place.country_code)return null;
  const tld=CC_TLD[place.country_code]||String(place.country_code).toLowerCase();
  if(labels.at(-1)!==tld)return null;
  const label=labels.at(-2).replace(/-/gu,'');
  for(const k of municipalityKeys(place)){
    if(CITY_PREFIX.some(x=>label===x+k))return 'named_municipality_generic';
    if(TOURISM.some(t=>label===k+t||label===t+k))return 'named_official_tourism_generic';
  }
  return null;
}
function labelledOfficialLink(url,place,records){
  const key=x=>require('./route-luna-source-cache.cjs').canonical(x),target=key(url);
  if(!target)return false;
  const screen=require('./route-luna-free-original-source-screen.cjs'),links=screen.officialLinks;
  // L24.6: a link on the authority page that NAMES this venue attests the
  // linked page; a link to a site's start page attests that whole host.
  const origin=u=>{try{const x=new URL(u);return x.protocol==='https:'?x.hostname.replace(/^www\./u,'').toLowerCase():null;}catch{return null;}};
  const rootOf=u=>{try{const x=new URL(u);return (x.pathname===''||x.pathname==='/')&&!x.search?origin(u):null;}catch{return null;}};
  const named=r=>screen.venueNamedLinks(r,place).some(u=>key(u)===target||rootOf(u)&&rootOf(u)===origin(url));
  return (records||[]).some(r=>r.source_url!==url&&independentAuthority(r.source_url,place,{generic:true})&&
    identityMatched(r,place)&&r.historical_event_risk!==true&&(links(r).some(u=>key(u)===target)||named(r)));
}
function explicitOfficialLink(url,place,records){
  // Only an already known public/municipal/tourism publisher, an exact
  // same-venue record and an explicit official-website label can attest a
  // new operator URL. The link proves only publisher provenance, not facts.
  // Never transitively learn authority from another unverified operator.
  const key=x=>require('./route-luna-source-cache.cjs').canonical(x);
  const target=key(url);
  if(!target)return false;
  return (records||[]).some(r=>{
    if(r.source_url===url||!independentAuthority(r.source_url,place)||
      !identityMatched(r,place)||r.historical_event_risk===true)return false;
    const h=r.image_crawl_hints;
    if(h?.schema!==1||h.page_url!==r.source_url||h.page_sha256!==r.page_sha256||
      !/^[a-f0-9]{64}$/iu.test(r.page_sha256||'')||h.publication_allowed!==false)return false;
    return Array.isArray(h.explicit_official_website_links)&&h.explicit_official_website_links.some(x=>
      x?.unverified===true&&key(x.url)===target&&
      require('./route-luna-image-crawl-hints.cjs').officialWebsiteLabel(x.anchor));
  });
}
function classify(url,place={},record=null,records=[],{generic=false}={}){
  const h=host(url);
  if(!h)return 'unverified_source';
  // A named article is not sufficient for either publisher classification.
  const matched=identityMatched(record,place);
  if(!matched)return 'venue_identity_not_established';
  if(publicAuthority(url))return 'named_public_authority';
  const german=germanOfficial(url,place);
  if(german)return german;
  const general=generic?genericAuthority(url,place):null;
  if(general)return general;
  if(verifiedOperator(url,place)||explicitOfficialLink(url,place,records)||generic&&labelledOfficialLink(url,place,records))
    return 'independently_attested_named_operator';
  if(declaredOperatorHosts(place).has(h)||require('./route-luna-preferred-source-sites.cjs').isNamedOperatorUrl(url,place))
    return 'declared_operator_identity_matched_needs_publisher_review';
  return 'named_independent_or_unverified_publisher';
}
function operationalEligible(url,place,records=[],{pageSha256=null,generic=false}={}){
  // Semantic identity and authority are independent checks. A valid
  // semantic receipt may now qualify if the publisher has independent
  // authority. A merely declared operator still cannot use that route.
  return records.some(r=>{
    if(r?.source_url!==url||(pageSha256&&r.page_sha256!==pageSha256))return false;
    const role=classify(url,place,r,records,{generic});
    return ['named_public_authority','named_german_municipality',
      'named_german_official_tourism','independently_attested_named_operator',
      'named_municipality_generic','named_official_tourism_generic'].includes(role)||
      (!r.semantic_identity_review&&role==='declared_operator_identity_matched_needs_publisher_review');
  });
}
function summarize(records=[],place={}){
  const pages=(records||[]).map(r=>({
    source_url:r.source_url,
    publisher_role:classify(r.source_url,place,r,records),
    named_place_not_publisher_proof:true
  }));
  return {pages,
    named_public_authority_pages:pages.filter(p=>
      p.publisher_role==='named_public_authority').length,
    declared_operator_pages_pending_review:pages.filter(p=>
      p.publisher_role==='declared_operator_identity_matched_needs_publisher_review').length,
    third_party_or_unverified_pages:pages.filter(p=>
      p.publisher_role==='named_independent_or_unverified_publisher').length,
    authoritativeness_is_not_inferred_from_venue_name:true,
    operator_declaration_still_requires_independent_editorial_verification:true,
    no_automatic_publication_or_visitor_fact_approval:true};
}
module.exports={officialWebsite,genericEnabled,genericAuthority,municipalityKeys,labelledOfficialLink,host,publicAuthority,germanOfficial,declaredOperatorHosts,classify,
  operationalEligible,summarize};

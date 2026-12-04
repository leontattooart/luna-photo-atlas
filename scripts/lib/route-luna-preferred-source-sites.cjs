'use strict';
// A preference registry, never a domain whitelist or automatic claim of
// trust. Site-specific original evidence, publisher identity and freshness
// still require independent verification before card publication.
//
// Add a site only after actual named-venue original pages have been observed.
// Sites are chosen in an editorially auditable order, but unknown original
// publishers remain eligible when no preferred page answers a specific gap.
const DE_BODENSEE={
  municipality:[
    'konstanz.de','ueberlingen.de','meersburg.de','friedrichshafen.de',
    'lindau.de','bodenseekreis.de','landkreis-konstanz.de',
    'landkreis-lindau.de','langenargen.de'
  ],
  operator:[
    'konstanzer-baeder.de','mainau.de','zeppelin-museum.de','vineum-bodensee.de'
  ],
  tourism:[
    'konstanz-info.com','konstanz-info.de','ueberlingen-bodensee.de',
    'lindau-tourismus.de','bodensee.eu'
  ],
  background:[
    'de.wikipedia.org','wikidata.org'
  ]
};
// Public named-page examples checked 2026-11-25. These are preference leads,
// not blanket access permission, scraping authorization, or factual proof.
const TH={
 authority:['finearts.go.th','qrcode.finearts.go.th','chiangmai.go.th','thailand.prd.go.th','portal.dnp.go.th'],
 operator:['royalgrandpalace.th','museumsiam.org'],
 tourism:['tourismthailand.org','thai.tourismthailand.org','museumthailand.com'],
 background:['th.wikipedia.org','en.wikipedia.org','wikidata.org']
};
function normalizedHost(host){
  return String(host||'').toLowerCase().replace(/^www\./u,'');
}
function hostOf(url){
  try{
    const parsed=new URL(url);
    return parsed.protocol==='https:'?normalizedHost(parsed.hostname):'';
  }catch{return '';}
}
function bodensee(place={}){
  return place.country_code==='DE'&&
    /bodensee|konstanz|überlingen|ueberlingen|sipplingen|meersburg|lindau|friedrichshafen|tettnang/iu
      .test([place.region,place.city,place.area_id,place.name,place.original_name]
        .filter(Boolean).join(' '));
}
function preferredHosts(place={}){
  if(place.country_code==='TH')return [...TH.authority,...TH.operator,...TH.tourism,...TH.background];
  if(!bodensee(place))return [];
  return [
    ...DE_BODENSEE.municipality,
    ...DE_BODENSEE.operator,
    ...DE_BODENSEE.tourism,
    ...DE_BODENSEE.background
  ];
}
function priority(url,place={}){
  const host=hostOf(url);
  if(!host)return 9;
  if(place.country_code==='TH'){
    if(TH.authority.includes(host)||TH.operator.includes(host))return 0;
    if(TH.tourism.includes(host))return 1;
    if(TH.background.includes(host))return 2;
    return null;
  }
  if(!bodensee(place))return null;
  if(DE_BODENSEE.municipality.includes(host))return 0;
  if(DE_BODENSEE.operator.includes(host))return 0;
  if(DE_BODENSEE.tourism.includes(host))return 1;
  if(DE_BODENSEE.background.includes(host))return 2;
  return null;
}
// Exact named-page seeds already documented in the source directory.
// Matching names is only a free retrieval hint, not a factual or identity
// approval. Actual pages still pass the normal venue-specific review.
const NAMED_PAGES=[
 {country:'TH',names:['Museum Siam','Museum Siam: A Learning Museum','มิวเซียมสยาม'],urls:['https://www.museumsiam.org/museumsiam-visit.php','https://www.tourismthailand.org/Attraction/museum-siam-a-learning-museum']},
 {country:'TH',names:['Grand Palace','The Grand Palace','พระบรมมหาราชวัง','Königspalast'],urls:['https://www.royalgrandpalace.th/en/visit/practical-information','https://www.royalgrandpalace.th/en/visit/faq']},
 {country:'DE',names:['Mainau','Insel Mainau','Blumeninsel Mainau'],urls:['https://www.mainau.de/de/oeffnungszeiten','https://www.mainau.de/de/preise']},
 {country:'DE',names:['Zeppelin Museum','Zeppelin Museum Friedrichshafen'],urls:['https://www.zeppelin-museum.de/de/besuch/zeiten-preise']},
 {country:'DE',names:['vineum bodensee'],urls:['https://www.vineum-bodensee.de/willkommen']},
 {country:'DE',names:['Schloss Montfort'],urls:['https://www.langenargen.de/freizeit-kultur/freizeitangebote/schloss-montfort']}
];
function namedUrls(place){
  const norm=s=>String(s||'').normalize('NFKC').toLowerCase().trim();
  const names=new Set([place.name,place.original_name,...(Array.isArray(place.aliases)?place.aliases:[])].map(norm).filter(Boolean));
  return NAMED_PAGES.filter(x=>x.country===place.country_code&&x.names.some(n=>names.has(norm(n)))).flatMap(x=>x.urls);
}
function namedOperatorUrls(place={}){
  const operatorHosts=new Set(place.country_code==='TH'?TH.operator:
    place.country_code==='DE'?DE_BODENSEE.operator:[]);
  return namedUrls(place).filter(u=>operatorHosts.has(hostOf(u)));
}
function isNamedOperatorUrl(url,place){
  const key=u=>{try{const x=new URL(u);return hostOf(u)+x.pathname.replace(/\/+$/u,'')+x.search;}catch{return '';}}
  return Boolean(key(url)&&namedOperatorUrls(place).some(u=>key(u)===key(url)));
}
function knownUrls(place={},learnedUrls=[]){
  const tags=place.source_tags||{};
  const urls=[
    place.official_url,place.operator_url,place.official_website,
    tags.website,tags['contact:website'],tags['operator:website'],
    place.source_url,
    ...(place.lead_source_urls||[]),
    ...(place.alternative_source_urls||[]),
    ...namedUrls(place),...learnedUrls
  ];
  const seen=new Set();
  return urls.filter(x=>{
    if(!hostOf(x))return false;
    const url=new URL(x);url.hash='';url.searchParams.sort();const key=url.toString();
    if(seen.has(key))return false;
    seen.add(key);
    return true;
  }).sort((a,b)=>require('./route-luna-site-policy.cjs').searchPriority(a,place,{base:priority(a,place)??4})-require('./route-luna-site-policy.cjs').searchPriority(b,place,{base:priority(b,place)??4}));
}
function publisherPreferences(place={},learned=[]){
  const known=knownUrls(place).map(hostOf);
  // Learned hosts are advisory leads, not sources approved for live facts.
  return [...new Set([...known,...learned,...preferredHosts(place)])].slice(0,24);
}
function isGoogleMapsContentUrl(url){
  try{
    const u=new URL(url),h=normalizedHost(u.hostname);
    return (h==='google.com'||h.endsWith('.google.com'))&&
      (/^\/maps(?:\/|$)/u.test(u.pathname)||h==='maps.google.com')||
      h==='maps.app.goo.gl'||h==='goo.gl'&&/^\/maps/u.test(u.pathname);
  }catch{return false;}
}
module.exports={TH,DE_BODENSEE,bodensee,hostOf,namedUrls,namedOperatorUrls,isNamedOperatorUrl,knownUrls,preferredHosts,
  publisherPreferences,priority,isGoogleMapsContentUrl};

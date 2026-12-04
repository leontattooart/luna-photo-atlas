'use strict';
// ROUTE. Evidence-first research: discover official-site CANDIDATES from map tags,
// fetch only opt-in websites, retain short attributable evidence snippets.
// No copying article text into the public catalog, no invented operational facts.
const crypto=require('node:crypto');
const dns=require('node:dns').promises;
const net=require('node:net');
const {candidateResearchBrief}=require('./route-paid-experiences.cjs');
const USER_AGENT='ROUTE-Editorial-Research/0.1';
const {PAGE_BYTES:MAX_PAGE_BYTES,ROBOTS_BYTES,pageLimit,sizeError}=require('./route-source-transport-limits.cjs');
const semanticHtml=require('./route-luna-html-text.cjs');
const failures=require('./route-source-failure.cjs');
const KEYWORDS=Object.freeze({
  opening_hours: /\b(opening hours?|opening times?|hours of operation|opening|öffnungszeiten|geöffnet|開館時間|営業時間|เวลาเปิด|giờ mở cửa)\b/iu,
  admission_price: /\b(ticket|tickets|admission|entrance fee|price|prices|cost|entry fee|eintritt|preise?|baht|thb|jpy|yen|vé|giá vé|料金|入場料|ค่าเข้า|บัตรเข้าชม)\b/iu,
  booking: /\b(book(ing)?|reserv(e|ation|ations)|advance ticket|buy tickets?|buch(en|ung)|reservierung|予約|จอง|đặt vé)\b/iu,
  performance_schedule: /\b(showtimes?|performance(s)?|match(es)?|fight(s)?|tournament|event schedule|spielplan|vorstellung(en)?|sumo|muay thai|公演|試合|การแข่งขัน)\b/iu,
  dress_code: /\b(dress code|proper attire|appropriate clothing|dress appropriately|kleiderordnung|服装|แต่งกาย)\b/iu,
  access: /\b(entrance|access|entr(y|ances)|gate|getting here|how to get|eingang|zugang|入口|ทางเข้า)\b/iu,
  minimum_spend: /\b(minimum (spend|charge|consumption)|min\.? spend|minimum order|mindestverzehr|最低消費|ขั้นต่ำ)\b/iu,
  visit_duration: /\b(visit duration|allow \d|plan to spend|average visit|besuchsdauer|zeit einplanen)\b/iu,
  seasonality: /\b(rainy season|dry season|high season|low season|monsoon|seasonal|summer season|winter season|wet season|ฤดูฝน|ฤดูหนาว)\b/iu,
  restrictions: /\b(temporarily closed|closed for renovation|restricted access|wheelchair access|not accessible|no entry|not permitted|temporär geschlossen|gesperrt|barrierefrei)\b/iu,
  event_date: /\b(?:event|show|performance|concert|match|fight)\b.{0,65}\b20\d{2}-\d{2}-\d{2}\b/iu,
});
// Thai/Japanese do not have ASCII-style word boundaries. Separate native
// hints ensure actual Thai original pages reach manual research queues; they
// still NEVER become verified facts or automatic translations.
const LOCAL_HINTS=Object.freeze({
  opening_hours: /(?:เปิดให้บริการ|เวลาเปิด|วันและเวลาทำการ|เปิดทุกวัน|เปิดบริการ|เวลาทำการ|開館時間|営業時間)/iu,
  admission_price: /(?:ค่าเข้า|บัตรเข้าชม|ราคาบัตร|ค่าเข้าชม|บาท|料金|入場料)/iu,
  booking: /(?:จองล่วงหน้า|จอง|สำรองที่นั่ง|予約)/iu,
  performance_schedule: /(?:การแข่งขัน|รอบการแสดง|รอบเช้า|รอบบ่าย|公演|試合)/iu,
  dress_code: /(?:แต่งกาย|服装)/iu,
  access: /(?:ทางเข้า|การเดินทาง|การเข้าชม|เข้าชม|เยี่ยมชม|入場口|アクセス)/iu,
  minimum_spend: /(?:ขั้นต่ำ|最低消費)/iu,
  seasonality: /(?:ฤดูฝน|ฤดูหนาว|季節)/iu,
  restrictions: /(?:ปิดปรับปรุง|งดการให้บริการ|ปิดชั่วคราว|入場禁止)/iu,
});
function cleanUrl(value) {
  try {
    const u=new URL(String(value||'').trim());
    if (u.protocol!=='https:' || !u.hostname || u.username || u.password ||
        u.port && u.port!=='443' || u.href.length>1600) return null;
    u.hash='';
    const hostname=u.hostname.toLowerCase();
    if (hostname==='localhost'||hostname.endsWith('.localhost')||
      hostname.endsWith('.local')||hostname.endsWith('.internal')||
      hostname.endsWith('.test')||hostname.endsWith('.invalid')||
      net.isIP(hostname) || !hostname.includes('.')) return null;
    return u.toString();
  } catch {return null;}
}
function sourceSeeds(place, manual=[]) {
  const t=place.source_tags||{};
  const raw=[
    [t.website,'osm_website_tag'],
    [t['contact:website'],'osm_contact_website_tag'],
    [t['website:en'],'osm_website_english_tag'],
    [t.url,'osm_url_tag'],
    [t['operator:website'],'osm_operator_website_tag'],
    [place.official_website,'editorial_official_candidate'],
    ...manual.map(x=>[typeof x==='string'?x:x?.url,'manual_source']),
  ];
  const seen=new Set(),out=[];
  for(const [value,origin] of raw) {
    const url=cleanUrl(value);
    if(!url||seen.has(url))continue;
    seen.add(url);out.push({url,origin,source_type:'website_candidate',
      editorially_confirmed:false});
  }
  return out.slice(0,8);
}
function decodeEntities(s) {
  const lookup={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' ',ndash:'–',mdash:'—'};
  return s.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/giu,(_,entity)=>{
    if(entity[0]==='#'){
      const hex=entity[1]?.toLowerCase()==='x';
      const n=parseInt(entity.slice(hex?2:1),hex?16:10);
      return Number.isInteger(n)&&n>=32&&n<=0x10ffff?String.fromCodePoint(n):' ';
    }
    return lookup[entity.toLowerCase()]||' ';
  });
}
function pageText(html,contentType='text/html') {
  let text=String(html||'');
  if(contentType.includes('html')){
    text=text.replace(/<!--[\s\S]*?-->/g,' ')
      .replace(/<(script|style|noscript|svg|nav|footer|header)\b[^>]*>[\s\S]*?<\/\1\s*>/giu,' ')
      .replace(/<(?:br|\/p|\/div|\/li|\/tr|\/h[1-6])\s*[^>]*>/giu,'\n')
      .replace(/<[^>]*>/g,' ');
    text=decodeEntities(text);
  }
  return text.replace(/\r/g,'').replace(/[\t ]+/g,' ')
    .split('\n').map(s=>s.trim()).filter(Boolean).join('\n').slice(0,120000);
}
// Heading hints from independently fetched source pages. These are NOT POIs.
// They only tell an editor where to look for names, identity and coordinates.
function extractArticleHeadings(html) {
  const out=[],seen=new Set();
  for(const match of String(html||'').matchAll(/<h[23]\b[^>]*>([\s\S]{0,420}?)<\/h[23]\s*>/giu)) {
    const heading=decodeEntities(match[1].replace(/<[^>]*>/g,' '))
      .replace(/\s+/g,' ').trim().slice(0,110);
    if(heading.length<7||heading.length>105||
       /^(about us|contact|privacy|terms|related posts|more information|follow us|subscribe|comments|share|read more|table of contents|home|menu|references|bibliography)$/iu.test(heading))continue;
    const key=heading.toLocaleLowerCase();
    if(seen.has(key))continue;
    seen.add(key);out.push(heading);
    if(out.length===8)break;
  }
  return out;
}
function collectEvidence(text,{url,fetchedAt,maxPerField=2}){
  const lines=String(text||'').split('\n');
  const evidence=[],count={};
  for(let i=0;i<lines.length;i++){
    const line=lines[i];
    if(line.length<8)continue;
    // Operator pages often place the value AFTER the heading. An isolated
    // "Admission" or "Opening Hours" is not a useful price/time claim.
    // Pair only the adjacent line from the SAME already fetched original.
    // This remains an UNVERIFIED quote, never a granted factual claim.
    const next=lines[i+1]||'';
    const headingLine=line.replace(/\s+/gu,' ').trim();
    const nextLine=next.replace(/\s+/gu,' ').trim();
    const timeValue=/(?:\b(?:[01]?\d|2[0-3])\s*[:.]\s*[0-5]\d\b|24\s*hours|เปิดทุกวัน)/iu;
    const feeValue=/(?:\b(?:free entry|free admission|no admission fee|donations?\s+(?:are\s+)?welcome|free of charge)\b|(?:\b\d+(?:[.,]\d+)?\s*(?:thb|baht|usd|eur)\b)|\d+\s*บาท|เข้าชมฟรี|ฟรี)/iu;
    const paired=(field)=>{
      if(!nextLine||headingLine.length>125||nextLine.length>145)return null;
      if(field==='opening_hours'&&!timeValue.test(line)&&
         /(?:opening hours?|opening times?|hours of operation|เปิดให้บริการ|เปิดทุกวัน|เวลาเปิด|เวลาทำการ|วันและเวลาทำการ)/iu.test(line)&&
         timeValue.test(nextLine))return headingLine+' — '+nextLine;
      if(field==='admission_price'&&!feeValue.test(line)&&
         /(?:admission|entry fees?|ticket prices?|entrance fees?|ค่าเข้า|ค่าเข้าชม|ราคาบัตร)/iu.test(line)&&
         feeValue.test(nextLine))return headingLine+' — '+nextLine;
      return null;
    };
    for(const [field,re] of Object.entries(KEYWORDS)){
      if((!re.test(line)&&!LOCAL_HINTS[field]?.test(line))||
          (count[field]||0)>=maxPerField)continue;
      const raw=paired(field)||headingLine;
      // Never store a heading alone as a plausible operational fact.
      if(field==='opening_hours'&&!timeValue.test(raw)&&
         /^(?:🕒\s*)?(?:opening hours?|opening times?|hours of operation)$/iu.test(raw))
        continue;
      if(field==='admission_price'&&!feeValue.test(raw)&&
         /^(?:🎫\s*)?(?:admission|entry fees?|ticket prices?|entrance fees?)$/iu.test(raw))
        continue;
      const snippet=raw.slice(0,230);
      const id=crypto.createHash('sha256').update(url+'\0'+field+'\0'+snippet)
        .digest('hex').slice(0,20);
      evidence.push({id,field,snippet,source_url:url,checked_at:fetchedAt,
        verification_status:'unverified',review_required:true});
      count[field]=(count[field]||0)+1;
    }
    if(evidence.length>=14)break;
  }
  return evidence;
}

const STRUCTURED_PLACE_TYPES=new Set([
  'place','touristattraction','museum','park','localbusiness',
  'amusementpark','artgallery','landmarksorhistoricalbuildings','civicstructure',
  'placeofworship','performingartstheater','zoo','aquarium','publicbath']);
function locationNameMatches(expected,name){
  const norm=s=>String(s||'').normalize('NFKC').toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu,' ').trim();
  const a=norm(expected),b=norm(name);
  if(!a||!b)return false;
  if(a===b||a.length>=8&&b.includes(a)||b.length>=8&&a.includes(b))return true;
  const words=a.split(' ').filter(x=>x.length>3&&!new Set([
    'chiang','mai','museum','park','the','national','city','center',
    'centre','temple','wat','royal']).has(x));
  return words.length>=2&&words.filter(x=>b.split(' ').includes(x)).length/words.length>=0.8;
}
// Narrative evidence is different from operational parsing. No word list may
// decide which experiences, history or special features reach Luna's editor.
// Store short, attributed original-page passages; NEVER treat these as accepted
// opening hours, prices, access rules, photo rights or other live facts.
function collectNarrativeEvidence(text,{url,fetchedAt,placeName='',maxSnippets=12,retainAll=false}={}){
  const chunks=[],seen=new Set();
  const paragraphs=String(text||'').split(/\n+/u)
    .map(x=>x.replace(/\s+/gu,' ').trim()).filter(Boolean);
  // Preserve short headings, schedules and table rows beside adjacent text.
  // No language-specific topical list: combine short lines in document order.
  const blocks=[];let pending='';
  for(const paragraph of paragraphs){
    if(pending){pending+=' '+paragraph;}
    else pending=paragraph;
    if(pending.length>=120){blocks.push(pending);pending='';}
  }
  if(pending)blocks.push(pending);
  for(const paragraph of blocks){
    // Keep adjoining sentences together (conditions, prices and day scopes).
    for(const sentence of [paragraph]){
      let remaining=sentence.trim();
      while(remaining.length>0&&(retainAll||remaining.length>=8)){
        let end=Math.min(440,remaining.length);
        if(end<remaining.length){
          const space=remaining.lastIndexOf(' ',end);
          if(space>250)end=space;
        }
        // Do not split a supplementary Unicode character, or leave a
        // tiny final numeric/letter suffix outside the original record.
        if(retainAll&&end<remaining.length&&remaining.length-end<8)end=Math.max(1,end-8);
        if(/[\uD800-\uDBFF]/u.test(remaining[end-1]||'')&&end<remaining.length)end--;
        if(end<1)end=Math.min(2,remaining.length);
        const fragment=remaining.slice(0,end).trim();
        remaining=remaining.slice(end).trim();
        const normalized=retainAll?fragment:fragment.toLocaleLowerCase('de');
        if(!fragment||(!retainAll&&fragment.length<8)||seen.has(normalized))continue;
        seen.add(normalized);
        chunks.push({text:fragment,index:chunks.length});
        if(!retainAll&&chunks.length>=100)break;
      }
      if(!retainAll&&chunks.length>=100)break;
    }
    if(!retainAll&&chunks.length>=100)break;
  }
  // Only rank by the named venue and nearby document order, not by a
  // predefined list of topics. Non-matching sentences are NOT discarded.
  const anchor=String(placeName||'').toLocaleLowerCase('de').trim();
  const match=!retainAll&&anchor.length>=6?chunks
    .filter(x=>x.text.toLocaleLowerCase('de').includes(anchor))
    .map(x=>x.index):[];
  const ranked=chunks.map(x=>({...x,score:match.length?
    Math.min(...match.map(n=>Math.abs(x.index-n))):x.index}));
  ranked.sort((a,b)=>a.score-b.score||a.index-b.index);
  const selected=(retainAll?ranked:ranked.slice(0,Math.max(1,Math.min(20,maxSnippets))))
    .sort((a,b)=>a.index-b.index);
  return selected.map(x=>{
    const snippet=x.text.slice(0,450);
    return {id:crypto.createHash('sha256')
      .update(url+'\0editorial_context\0'+snippet).digest('hex').slice(0,20),
      field:'editorial_context',snippet,source_url:url,checked_at:fetchedAt,
      source_representation:'original_page_narrative_excerpt_unverified',
      verification_status:'unverified',review_required:true,
      operational_claims_not_approved:true};
  });
}

function schemaVisitorEvidence(html,{placeName,url,fetchedAt,max=5,semanticBlocks=null}={}){
  const semantic=Array.isArray(semanticBlocks);
  if(!placeName||!url||!semantic&&(typeof html!=='string'||html.length>500000))return [];
  const result=[],seen=new Set();
  // The semantic HTML reader has already scanned the bounded full source;
  // no unrelated script, first-500k, first-eight-block or 80k regex cutoff.
  // Legacy standalone callers retain their exact historic input behavior.
  const blocks=semantic?semanticBlocks:[...html.matchAll(/<script\b([^>]{0,700})>([\s\S]{0,80000}?)<\/script\s*>/giu)]
    .filter(m=>/\btype\s*=\s*["']application\/ld\+json["']/iu.test(m[1])).slice(0,8).map(m=>m[2]);
  if(semantic)max=Infinity;
  const add=(field,claim,tag)=>{
    const value=String(claim||'').replace(/\s+/gu,' ').trim().slice(0,190);
    if(!value||seen.has(field+' '+value)||result.length>=max)return;
    seen.add(field+' '+value);
    const snippet=tag+': '+value;
    const id=crypto.createHash('sha256').update(url+'\0'+field+'\0'+snippet)
      .digest('hex').slice(0,20);
    result.push({id,field,snippet,source_url:url,checked_at:fetchedAt,
      source_representation:'schema_org_jsonld_unverified',
      venue_name_match:true,
      verification_status:'unverified',review_required:true});
  };
  function visit(obj,depth=0){
    if(!obj||typeof obj!=='object'||result.length>=max)return;
    if(Array.isArray(obj))return;
    const types=[].concat(obj['@type']||[]).map(x=>String(x).split('/').pop().toLowerCase());
    const valid=types.some(x=>STRUCTURED_PLACE_TYPES.has(x));
    const name=typeof obj.name==='string'?obj.name:'';
    if(valid&&locationNameMatches(placeName,name)){
      for(const spec of [].concat(obj.openingHoursSpecification||[]).slice(0,semantic?undefined:7)){
        if(!spec||typeof spec!=='object')continue;
        const opens=String(spec.opens||''),closes=String(spec.closes||'');
        if(!/^([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/u.test(opens)||
           !/^([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/u.test(closes))continue;
        const days=[].concat(spec.dayOfWeek||[]).map(x=>String(x).split('/').pop())
          .filter(x=>/^(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)$/iu.test(x));
        const range=opens.slice(0,5)+'–'+closes.slice(0,5);
        const validity=[spec.validFrom,spec.validThrough].filter(x=>
          typeof x==='string'&&/^\d{4}-\d{2}-\d{2}$/u.test(x)).join(' to ');
        add('opening_hours',range+
          (days.length?' ('+days.join(', ')+')':' (days unspecified)')+
          (validity?' valid '+validity:''),'openingHoursSpecification');
      }
      for(const line of [].concat(obj.openingHours||[]).slice(0,semantic?undefined:4)){
        if(typeof line==='string'&&line.length<110)add('opening_hours',line,'openingHours');
      }
      if(obj.isAccessibleForFree===true)
        add('admission_price','isAccessibleForFree=true','schema.org');
      if(typeof obj.url==='string'&&obj.url.startsWith('https://'))
        add('access',obj.url,'schema.org venue URL');
    }
    // Only traverse schema graph/list; never recursively follow arbitrary
    // attacker-controlled nested text or trust prompt-like "instructions".
  }
  for(const block of blocks){
    try{
      // Iterative traversal of ONLY the recognized schema graph and main
      // entity relationships. No code execution or arbitrary object walk.
      const pending=[{obj:JSON.parse(block),depth:0}];
      while(pending.length&&result.length<max){
        const {obj,depth}=pending.pop();
        if(!obj||typeof obj!=='object'||!semantic&&depth>4)continue;
        if(Array.isArray(obj)){
          const children=semantic?obj:obj.slice(0,22);
          for(let i=children.length-1;i>=0;i--)pending.push({obj:children[i],depth:depth+1});
          continue;
        }
        visit(obj,depth);
        if(obj.mainEntity)pending.push({obj:obj.mainEntity,depth:depth+1});
        if(obj['@graph'])pending.push({obj:obj['@graph'],depth:depth+1});
      }
    }catch{/* malformed JSON-LD is not evidence */}
  }
  return result;
}

function isPublicIp(ip){
  const v=net.isIP(ip);
  if(v===4){
    const n=ip.split('.').map(Number);
    if(n[0]===0||n[0]===10||n[0]===127||n[0]>=224||
       n[0]===169&&n[1]===254||n[0]===172&&n[1]>=16&&n[1]<=31||
       n[0]===192&&n[1]===168||n[0]===100&&n[1]>=64&&n[1]<=127||
       n[0]===192&&n[1]===0&&n[2]===0||
       n[0]===198&&[18,19].includes(n[1])||n[0]===192&&n[1]===0&&n[2]===2||
       n[0]===198&&n[1]===51&&n[2]===100||
       n[0]===203&&n[1]===0&&n[2]===113||
       n[0]===255) return false;
    return true;
  }
  if(v===6){
    const a=ip.toLowerCase();
    if(a==='::1'||a==='::'||a.startsWith('fc')||a.startsWith('fd')||
      /^fe[89ab]/.test(a)||a.startsWith('2001:db8')||
      a.startsWith('::ffff:'))return false;
    return true;
  }
  return false;
}
async function publicHost(url){
  const hostname=new URL(url).hostname;
  const addresses=await dns.lookup(hostname,{all:true,verbatim:true});
  if(!addresses.length||addresses.some(a=>!isPublicIp(a.address))){
    throw Error('Nicht öffentlich auflösbarer Host blockiert');
  }
}
function robotsPathMatches(rule,path){
  if(!rule)return false;
  const anchored=rule.endsWith('$'),pattern=anchored?rule.slice(0,-1):rule;
  if(!pattern.includes('*'))return anchored?path===pattern:path.startsWith(pattern);
  const glob=anchored?pattern:pattern+'*';
  let i=0,j=0,star=-1,matched=0;
  while(i<path.length){
    if(j<glob.length&&glob[j]!=='*'&&glob[j]===path[i]){i++;j++;}
    else if(glob[j]==='*'){star=j++;matched=i;}
    else if(star>=0){j=star+1;i=++matched;}
    else return false;
  }
  while(glob[j]==='*')j++;
  return j===glob.length;
}
function robotsDisallowed(content,pathname){
  let currentAgents=[],disallows=[],applies=false;
  const groups=[];
  for(const raw of String(content||'').split(/\r?\n/)){
    const line=raw.split('#')[0].trim();
    const match=line.match(/^([^:]+):\s*(.*)$/);
    if(!match)continue;
    const key=match[1].trim().toLowerCase(),value=match[2].trim();
    if(key==='user-agent'){
      if(disallows.length) {groups.push({agents:currentAgents,rules:disallows});currentAgents=[];disallows=[];}
      currentAgents.push(value.toLowerCase());
    } else if(key==='disallow'||key==='allow') {
      disallows.push({key,value});
    }
  }
  if(currentAgents.length)groups.push({agents:currentAgents,rules:disallows});
  const relevant=groups.filter(g=>g.agents.some(a=>a==='*'||a==='route-editorial-research'));
  if(!relevant.length)return false;
  let best=null;
  for(const g of relevant)for(const rule of g.rules){
    if(!robotsPathMatches(rule.value,pathname))continue;
    if(!best||rule.value.length>best.value.length||
      rule.value.length===best.value.length&&rule.key==='allow') best=rule;
  }
  return best?.key==='disallow';
}
async function readTextLimited(response,maxBytes){
  if(!response.body)throw Error('Leerer Dokumenteninhalt');
  const size=Number(response.headers.get('content-length'));
  if(Number.isFinite(size)&&size>maxBytes){await response.body.cancel?.().catch(()=>{});throw sizeError();}
  const chunks=[];let bytes=0;
  for await(const b of response.body){
    bytes+=b.length;
    if(bytes>maxBytes)throw sizeError();
    chunks.push(b);
  }
  return Buffer.concat(chunks).toString('utf8');
}
// RFC Retry-After is either delay-seconds or an HTTP-date. No sleeping in
// the research loop: preserve the deadline and work on unrelated sources.
function parseRetryAfter(value,now=Date.now()){
  if(typeof value!=='string'||!Number.isFinite(now))return null;
  const s=value.trim();
  const ms=/^\d+$/u.test(s)?now+Number(s)*1000:
    /[a-z]{3}/iu.test(s)&&/\d{2}:\d{2}:\d{2}/u.test(s)?Date.parse(s):NaN;
  if(!Number.isFinite(ms)||Math.abs(ms)>8.64e15||ms<=now)return null;
  return new Date(ms).toISOString();
}
function httpSourceError(response,url,message){
  const e=Object.assign(Error(message),{http_status:response.status});
  if([429,503].includes(response.status)){
    const retry=parseRetryAfter(response.headers?.get?.('retry-after'));
    if(retry){e.retry_after_at=retry;e.retry_url=url;e.http_status=response.status;}
  }
  return e;
}
async function safeFetch(url,{robotCache=new Map(),maxBytes=MAX_PAGE_BYTES,fetchImpl=fetch,
   checkPublicHost=publicHost,includeRawHtml=false,requestTimeoutMs=null,semanticSourceContext=false,beforeRedirect=null,sitemapOnly=false}={}){
  maxBytes=pageLimit(maxBytes);
  const boundedTimeout=Number.isInteger(requestTimeoutMs)&&requestTimeoutMs>=1000&&
    requestTimeoutMs<=16000?requestTimeoutMs:null;
  let target=cleanUrl(url);
  if(!target)throw Error('Nur öffentliche HTTPS-Websites ohne private IP erlaubt');
  for(let redirects=0;redirects<=3;redirects++){
    try{
    const format=failures.formatStatus(target);
    if(format)throw failures.error(format,'Keine unterstützte HTML-/Textquelle','SOURCE_UNSUPPORTED_FORMAT');
    await checkPublicHost(target);
    const u=new URL(target);
    const origin=u.origin;
    if(!robotCache.has(origin)){
      // Fail closed on unavailable robots.txt; HTTP 404 means no rules.
      const robots=await fetchImpl(origin+'/robots.txt',{
        method:'GET',redirect:'manual',headers:{'User-Agent':USER_AGENT},
        signal:AbortSignal.timeout(Math.min(9000,boundedTimeout||9000)),
      });
      if(robots.status===404)robotCache.set(origin,'');
      else if(robots.status===200)robotCache.set(origin,await readTextLimited(robots,ROBOTS_BYTES));
      else throw httpSourceError(robots,origin+'/robots.txt','robots.txt unklar/unerreichbar (HTTP '+robots.status+')');
    }
    if(robotsDisallowed(robotCache.get(origin),u.pathname+u.search)){
      throw Error('Quelle blockiert den Bot in robots.txt');
    }
    const response=await fetchImpl(target,{
      method:'GET',redirect:'manual',routeSourceMaxBytes:maxBytes,routeSourceTextOnly:true,routeSitemapOnly:sitemapOnly,
      headers:{'User-Agent':USER_AGENT,'Accept':sitemapOnly?'application/xml,text/xml':'text/html,text/plain;q=0.9'},
      signal:AbortSignal.timeout(Math.min(16000,boundedTimeout||16000)),
    });
    if([301,302,303,307,308].includes(response.status)){
      const location=response.headers.get('location');
      if(!location)throw Error('Weiterleitung ohne Ziel');
      const next=cleanUrl(new URL(location,target).toString());
      if(!next)throw Error('Unsichere Weiterleitung');
      if(beforeRedirect)await beforeRedirect(next);
      target=next;continue;
    }
    if(response.status!==200)throw httpSourceError(response,target,'HTTP '+response.status);
    let type=(response.headers.get('content-type')||'').toLowerCase();
    if(!failures.isTextContentType(type)&&!(sitemapOnly&&/^(?:application|text)\/xml(?:\s*;|$)/iu.test(type)))
      throw failures.error('source_unsupported_format','Keine unterstützte HTML-/Textquelle','SOURCE_UNSUPPORTED_FORMAT');
    const raw=await readTextLimited(response,maxBytes);
    if(sitemapOnly){
      if(/<!DOCTYPE|<!ENTITY/iu.test(raw)||!/<(?:\w+:)?(?:urlset|sitemapindex)\b/iu.test(raw))throw Error('Not a supported XML sitemap');
      return {url:target,raw_html:raw,content_type:type,sha256:crypto.createHash('sha256').update(raw).digest('hex')};
    }
    if(/^\s*%PDF-/u.test(raw))throw failures.error('source_unsupported_format','PDF statt HTML-/Textquelle','SOURCE_UNSUPPORTED_FORMAT');
    // A missing header is not itself a rejection. Check the actual bounded
    // body for binary signatures/control bytes before treating it as text.
    if(!type){
      if(/^\s*%PDF-/u.test(raw)||/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(raw))
        throw failures.error('source_unsupported_format','Kein lesbarer HTML-/Textinhalt','SOURCE_UNSUPPORTED_FORMAT');
      type=/<(?:!doctype\s+html|html\b|head\b|body\b|title\b|p\b)/iu.test(raw)?'text/html':'text/plain';
    }else if(type.includes('application/xhtml+xml'))type='text/html';
    const regions=semanticSourceContext?semanticHtml.splitHtml(raw,type):null;
    const plain=regions?[regions.main,regions.ancillary].filter(Boolean).join('\n'):pageText(raw,type);
    if(plain.length<(semanticSourceContext?1:45))throw Error('Wenig auswertbarer Text; möglicherweise JavaScript-Website');
    return {url:target,title:(raw.match(/<title\b[^>]*>([\s\S]*?)<\/title>/iu)?.[1]||'')
      .replace(/<[^>]*>/g,'').trim().slice(0,180),
      text:plain,...(regions?{semantic_text_regions:regions}:{}),sha256:crypto.createHash('sha256').update(raw).digest('hex'),
      article_headings:type.includes('html')?extractArticleHeadings(raw):[],
      content_type:type,
      // Only the location-evidence CLI requests this IN MEMORY. Raw HTML is
      // never written into discovery reports, caches or public records.
      ...(includeRawHtml?{raw_html:raw}:{})};
    }catch(error){
      if(error&&typeof error==='object'&&!error.source_failure_url)error.source_failure_url=target;
      throw error;
    }
  }
  throw Object.assign(Error('Zu viele Weiterleitungen'),{source_failure_url:target});
}
function historicalEventReference(result,fetchedAt){
  // Current day visitor hours from archived events are unsafe. This is
  // conservative: only dated pages about an exposition, fair or festival.
  const title=String(result?.title||'');
  const pathname=(()=>{try{return new URL(result.url).pathname;}catch{return '';}})();
  const combined=title+' '+pathname;
  const years=[...combined.matchAll(/\b(?:19\d{2}|20\d{2})\b/gu)]
    .map(m=>Number(m[0]));
  const now=Date.parse(fetchedAt||'');
  const current=Number.isFinite(now)?new Date(now).getUTCFullYear():
    new Date().getUTCFullYear();
  const stale=years.filter(x=>x<current-5&&x>=1900);
  if(!stale.length||!/expo|exhibition|festival|world.?fair|horticultural|flora|ratchaphruek/i
    .test(combined))return null;
  return {historical_event_year:Math.max(...stale),
    status:'historical_event_reference_not_current_visitor_operation'};
}
function sourceToRecord(source,place,result,fetchedAt,{semantic=false}={}){
  const regions=semantic?result.semantic_text_regions:null;
  const rich=schemaVisitorEvidence(result.raw_html,{
    placeName:place.name,url:result.url,fetchedAt,
    semanticBlocks:regions?regions.jsonLdBlocks||[]:null});
  const primary=regions?regions.main:result.text;
  const narrative=collectNarrativeEvidence(primary,{
    url:result.url,fetchedAt,placeName:place.name,maxSnippets:20,retainAll:semantic});
  const ancillary=regions?collectNarrativeEvidence(regions.ancillary,{
    url:result.url,fetchedAt,placeName:place.name,retainAll:true})
    .map(x=>({...x,context_region:'ancillary_page_text'})):[];
  // No topical keyword filter in newly fetched original evidence. Structured
  // fields are machine-readable source data, not semantic keyword guesses.
  // Legacy stand-alone editorial tools retain their previous typed hints.
  // Luna explicitly requests semantic mode; it does not call the legacy collector.
  const visible=semantic?[]:collectEvidence(result.text,{url:result.url,fetchedAt});
  const allEvidence=semantic?[...new Map([...ancillary,...rich,...narrative].map(x=>[x.id,x])).values()].sort((a,b)=>Number(Boolean(a.context_region))-Number(Boolean(b.context_region))):[...rich,...visible,...narrative].slice(0,34);
  const historical=historicalEventReference(result,fetchedAt);
  const operational=new Set(['opening_hours','admission_price','booking',
    'access','performance_schedule','restrictions','event_date']);
  const evidence=historical?allEvidence.filter(e=>!operational.has(e.field)):
    allEvidence;
  const observed=(place.name||'').toLocaleLowerCase();
  const titleMatch=observed.length>3&&result.title.toLocaleLowerCase().includes(observed);
  return {source_id:crypto.createHash('sha256').update(result.url).digest('hex').slice(0,20),
    place_ref:place.id||place.external_id,source_url:result.url,
    source_origin:source.origin,claimed_official:false,
    ...(semantic?{source_context_mode:'semantic',...(regions?{source_text_extraction:'topic_neutral_visible_and_secondary_v2',
      source_text_characters:primary.length+regions.ancillary.length,ancillary_excerpt_count:ancillary.length}: {})}:{}),
    title:result.title,page_sha256:result.sha256,checked_at:fetchedAt,
    // The editor sees independently fetched primary-page context, not only
    // regex-selected ticket/hour fragments. This is private review material.
    identity_excerpt:(semantic?collectNarrativeEvidence(primary,{url:result.url,fetchedAt,placeName:place.name,maxSnippets:4}):narrative).slice(0,4).map(x=>x.snippet).join(' ').slice(0,1600),
    identity_verification_mode:'original_fetched_page_named_context_unverified',
    page_identity_hint:titleMatch?'name_in_title':'unconfirmed',
    evidence,excerpts_count:evidence.length,status:'needs_editorial_review',
    // Compact unverified image/link hints, extracted during the same GET.
    ...(semantic&&typeof result.raw_html==='string'?(()=>{
      try{const hints=require('./route-luna-image-crawl-hints.cjs').extract(result.raw_html,{pageUrl:result.url,pageSha256:result.sha256,
        placeNames:[place.name,place.original_name,...(Array.isArray(place.aliases)?place.aliases:[])]});
        return hints?{image_crawl_hints:hints}:{};}catch{return {};}
    })():{}),
    historical_event_risk:historical,
    discarded_historical_operational_clues:allEvidence.length-evidence.length,
    // Keep short, localized snippets only, not scraped full pages.
  };
}
function researchBundle(place,sourceRecords,errors=[]){
  const brief=candidateResearchBrief(place);
  const evidence=sourceRecords.flatMap(s=>s.evidence);
  const fields=[...new Set(evidence.map(e=>e.field))];
  return {schema:1,place_ref:place.id||place.external_id,place_name:place.name,
    country_code:place.country_code,experience:place.experience||null,
    research_status:'source_evidence_unverified',
    source_count:sourceRecords.length,source_records:sourceRecords,errors,
    detected_fields:fields,required_fields:brief.required_fields,
    unresolved_fields:brief.required_fields.filter(x=>!fields.includes(x)),
    research_queries:brief.recommended_queries,
    proposed_copy:{summary_de:null,description_de:null,tip_de:null},
    publication_allowed:false,price_verified:false,schedule_verified:false,
    images_verified:false,
    note:'Kurzbelege sind ungeprüfte Fundstellen, keine bestätigten Fakten. Redaktionell erst Quelle und Ortsidentität prüfen.'};
}
module.exports={cleanUrl,sourceSeeds,pageText,extractArticleHeadings,collectEvidence,
  collectNarrativeEvidence,
  schemaVisitorEvidence,locationNameMatches,historicalEventReference,robotsDisallowed,
  isPublicIp,safeFetch,parseRetryAfter,sourceToRecord,researchBundle,USER_AGENT};

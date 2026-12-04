'use strict';
// Soft, category-specific ranking, never identity/license proof or rejection.
// A locality alias ("Lindau") must not outrank a market's actual scene.
const guidance=require('./route-luna-gallery-motifs.cjs');
const normalize=x=>String(x||'').normalize('NFKC').toLowerCase().replace(/[_-]+/gu,' ').replace(/\s+/gu,' ').trim();
const MARKET=/\b(?:wochenmarkt|abendmarkt|bauernmarkt|marktstand|marktstände|markttag|markthalle|market|marketplace|market stalls?|farmers.? market|street market|night market|marché|mercado|mercato|pasar|chợ)\b|ตลาด|市場|市集/iu;
const VIEW=/\b(?:aussichtspunkt|aussicht|panorama|panoramablick|weitblick|ausblick|viewpoint|scenic view|lookout|observation deck|belvedere|mirador|point de vue|điểm ngắm cảnh)\b|จุดชมวิว|展望台/iu;
function kind(p={}){
 if(/market/u.test(String(p.experience?.sub||''))||
    /market/u.test(String(p.primary_category||''))&&(!p.experience?.sub||MARKET.test([p.name,p.original_name].join(' '))))return 'market';
 if(p.experience?.sub==='viewpoint'||p.primary_category==='viewpoint')return 'viewpoint';
 return null;
}
function terms(p){
 const k=kind(p);if(!k)return [];
 const re=k==='market'?MARKET:VIEW;
 const name=String(p.name||''),local=String(p.original_name||'');
 const candidates=[...(Array.isArray(p.photo_search_terms)?p.photo_search_terms:[]),name,local,...(p.aliases||[])];
 const focus=candidates.filter(x=>typeof x==='string'&&re.test(x)).map(x=>x.trim()).filter(x=>x.length>=3);
 return [...new Set(focus)];
}
function score(photo,p){
 const k=kind(p);if(!k)return null;
 const re=k==='market'?MARKET:VIEW;
 const title=normalize(photo.file_title||''),metadata=normalize([photo.description_hint,photo.object_name_hint].filter(Boolean).join(' '));
 // Recognizable full venue name or original activity words are useful
 // hints. Generic locality, copyright boilerplate or file tags are not.
 const full=[p.name,p.original_name].map(normalize).filter(x=>x.length>=6);
 if(full.some(x=>title.includes(x)))return 1;
 if(re.test(title))return .9;
 if(re.test(metadata))return .72;
 // No definitive rejection: unnamed photos can depict the correct scene.
 return .20;
}
function prioritize(photos,p){
 if(!kind(p))return photos;
 return [...photos].sort((a,b)=>score(b,p)-score(a,p));
}
function focused(photo,p){const s=score(photo,p);return s===null||s>=.72;}
function prioritizeQueries(p,planned,modelTerms,rest){
 // Exact activity/location queries first; keep old remaining alternatives.
 // No new hard cutoff or extra search-abort condition.
 const profileTerms=guidance.searchHints(p);
 // Context belongs to the separate private experience lane, never to the ordinary POI scout.
 return kind(p)?[...terms(p),...planned.slice(0,2),...profileTerms,...planned.slice(2),...modelTerms,...rest]:
   [...planned.slice(0,2),...profileTerms,...modelTerms,...planned.slice(2),...rest];
}
function profileScore(photo,p){return require('./route-luna-gallery-free-plan.cjs').motifScore(p,[photo.file_title,photo.description_hint,photo.object_name_hint].filter(Boolean).join(' '));}
module.exports={kind,terms,score,prioritize,focused,prioritizeQueries,profileScore};

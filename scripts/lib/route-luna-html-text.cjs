'use strict';
// Local, topic-independent text extraction. No network, model, publisher
// trust, access bypass or new dependency. This is NOT a browser renderer.
// Keep actual document text, including secondary page regions; drop only
// script/style source and comments/markup. The secondary region cannot
// establish venue identity by itself. Raw HTML stays in the fetch scope.
const ENTITIES=Object.freeze({
 amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' ',ndash:'–',mdash:'—',
 thinsp:' ',ensp:' ',emsp:' ',shy:'\u00ad',euro:'€',pound:'£',yen:'¥',
 cent:'¢',copy:'©',reg:'®',trade:'™',deg:'°',middot:'·',bull:'•',
 hellip:'…',lsquo:'‘',rsquo:'’',ldquo:'“',rdquo:'”',laquo:'«',raquo:'»',
 auml:'ä',ouml:'ö',uuml:'ü',Auml:'Ä',Ouml:'Ö',Uuml:'Ü',szlig:'ß',
 eacute:'é',Eacute:'É',egrave:'è',Egrave:'È',ecirc:'ê',agrave:'à',
 acirc:'â',aacute:'á',iacute:'í',oacute:'ó',uacute:'ú',ntilde:'ñ',
 ccedil:'ç',Ccedil:'Ç',times:'×',divide:'÷',frac12:'½',frac14:'¼',
 frac34:'¾',sup2:'²',sup3:'³',minus:'−',plusmn:'±'
});
function decode(text){
 return text.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z][a-z0-9]+);/giu,(whole,key)=>{
   if(key[0]==='#'){
     const hex=key[1]?.toLowerCase()==='x';
     const n=parseInt(key.slice(hex?2:1),hex?16:10);
     return n>0&&n<=0x10ffff&&!(n>=0xd800&&n<=0xdfff)?String.fromCodePoint(n):whole;
   }
   // Preserve unknown named entities instead of silently replacing letters
   // or symbols with blanks. No invented translation.
   return Object.hasOwn(ENTITIES,key)?ENTITIES[key]:whole;
 });
}
const BREAK=new Set('address article aside blockquote caption dd details dialog div dl dt fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hr li main nav ol p pre section summary table tbody thead tfoot tr ul br'.split(' '));
const REGIONS=new Set(['main','article','header','footer','nav','aside','head','template']);
// Parse the attribute syntax, not the attribute's words. Text alternatives
// and explicit machine-readable annotations may contain otherwise invisible
// visitor information. Treat them as secondary evidence, never venue proof.
function attributes(tag){
 const result=new Map();
 const rest=tag.replace(/^<\/?[a-z][a-z0-9:_-]*/iu,'');
 const re=/([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/gu;
 for(const match of rest.matchAll(re)){
   const name=match[1].toLowerCase();
   if(!result.has(name))result.set(name,decode(match[2]??match[3]??match[4]??''));
 }
 return result;
}
function textualAttributes(name,attrs){
 const values=[];
 for(const key of ['aria-label','title'])if(attrs.get(key)?.trim())values.push(attrs.get(key));
 if((name==='img'||name==='area'||name==='input')&&attrs.get('alt')?.trim())
   values.push(attrs.get('alt'));
 if(name==='meta'&&attrs.get('content')?.trim()){
   const role=(attrs.get('name')||attrs.get('property')||'').toLowerCase();
   if(['description','og:description','twitter:description'].includes(role)||attrs.has('itemprop'))
     values.push(attrs.get('content'));
 }
 if(name==='time'&&attrs.get('datetime')?.trim())values.push(attrs.get('datetime'));
 return values;
}
function normalize(text){
 return text.replace(/\r\n?/g,'\n').replace(/[\t\f\v\u00a0 ]+/gu,' ')
   .split('\n').map(x=>x.trim()).filter(Boolean).join('\n');
}
function splitHtml(input,contentType='text/html'){
 const html=String(input||'');
 if(!String(contentType).toLowerCase().includes('html'))
   return {main:normalize(html),ancillary:''};
 // ASCII-only folding keeps indices stable (e.g. Unicode dotted I).
 const lower=html.replace(/[A-Z]/g,c=>c.toLowerCase());
 const main=[],ancillary=[],regions=[],regionIndices=new Map(),jsonLdBlocks=[];
 let secondaryDepth=0,articleDepth=0;
 function bucket(){return secondaryDepth?ancillary:main;}
 function push(value){if(value)bucket().push(value);}
 function boundary(){push('\n');}
 function tagEnd(start){
   let quote=null;
   for(let i=start;i<html.length;i++){
     const c=html[i];
     if(quote){if(c===quote)quote=null;}
     else if(c==='"'||c==="'")quote=c;
     else if(c==='>')return i;
   }
   return -1;
 }
 let pos=0;
 while(pos<html.length){
   const next=html.indexOf('<',pos);
   if(next<0){push(decode(html.slice(pos)));break;}
   push(decode(html.slice(pos,next)));
   if(html.startsWith('<!--',next)){
     const end=html.indexOf('-->',next+4);
     pos=end<0?html.length:end+3;continue;
   }
   // A literal "<" in visible text is not a tag.
   const prefix=html.slice(next,next+2);
   const match=/^<\/?([a-z][a-z0-9:_-]*)\b/iu.exec(html.slice(next,next+150));
   if(!match&&!/^<[!?]/u.test(prefix)){push('<');pos=next+1;continue;}
   const end=tagEnd(next+1);
   if(end<0){push(decode(html.slice(next)));break;}
   const closing=html[next+1]==='/';
   const name=match?.[1]?.toLowerCase();
   pos=end+1;
   if(!name)continue;
   if(!closing&&(name==='script'||name==='style')){
     // Raw-text element: skip until its actual closing tag. Searching the
     // lowercased original avoids repeatedly rescanning an enormous suffix.
     let stop=lower.indexOf('</'+name,pos);
     while(stop>=0&&!/[\s>\/]/u.test(html[stop+name.length+2]||''))
       stop=lower.indexOf('</'+name,stop+name.length+2);
     if(stop<0)break;
     const closeEnd=tagEnd(stop+2+name.length);
     if(closeEnd<0)break;
     // JSON-LD is data, not executable script. Collect only the declared
     // JSON-LD block for a separate local structured-data parser.
     if(name==='script'&&(attributes(html.slice(next,end)).get('type')||'')
        .trim().toLowerCase()==='application/ld+json')
       jsonLdBlocks.push(html.slice(pos,stop));
     pos=closeEnd+1;push(' ');continue;
   }
   if(!closing&&name){
     const attrs=attributes(html.slice(next,end));
     for(const value of textualAttributes(name,attrs))ancillary.push('\n',value,'\n');
   }
   if(BREAK.has(name))boundary();
   if(name==='td'||name==='th')push(' ');
   if(REGIONS.has(name)){
     if(closing){
       const index=regionIndices.get(name)?.at(-1);
       if(index!==undefined)while(regions.length>index){
         const opened=regions.pop();regionIndices.get(opened.name).pop();
         if(opened.secondary)secondaryDepth--;
         if(opened.article)articleDepth--;
       }
     }else if(!/\/\s*>$/u.test(html.slice(next,end+1))){
       const article=name==='main'||name==='article';
       const secondary=!article&&(name!=='header'||!articleDepth);
       if(!regionIndices.has(name))regionIndices.set(name,[]);
       regionIndices.get(name).push(regions.length);
       regions.push({name,secondary,article});
       if(secondary)secondaryDepth++;
       if(article)articleDepth++;
     }
     boundary();
   }
 }
 return {main:normalize(main.join('')),ancillary:normalize(ancillary.join('')),
   ...(jsonLdBlocks.length?{jsonLdBlocks}:{})};
}
module.exports={splitHtml,decode};
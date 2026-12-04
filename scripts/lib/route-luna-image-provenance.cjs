'use strict';
// L25.1: documented file provenance for the paid visual identity review.
// R11 Gsieg: three Commons files whose title AND the photographer's own
// description name "Gsieg – Obere Mähder" in Lustenau were rejected, because
// the reviewer only saw the filename and was told that a filename alone is not
// provenance; a reed meadow can never prove its location visually.
// This module only DESCRIBES the existing metadata deterministically. It never
// approves an image: the paid reviewer still decides identity and cover, and
// license, rights and identity gates are unchanged.
const commons=require('./route-commons-media.cjs');
const VERSION='LUNA_L25_IMAGE_PROVENANCE_V1';
// Type words and fillers. They never make a name distinctive.
const GENERIC=new Set(['europaschutzgebiet','naturschutzgebiet','landschaftsschutzgebiet','schutzgebiet','naturpark','nationalpark','biotop','ried',
 'museum','museen','ausstellung','park','seepark','stadtpark','kurpark','strandbad','freibad','hallenbad','bad','strand','badi','badeplatz',
 'aussichtspunkt','aussichtsturm','aussichtstürme','aussichtsturme','aussicht','turm','türme','turme','schloss','burg','burgruine','ruine','kirche','kapelle',
 'kloster','münster','munster','dom','garten','gärten','garten','see','ufer','hafen','insel','platz','haus','hof','hofanlage','anlage','historische','historischer',
 'historisches','historisch','alte','alter','altes','neue','neuer','neues','obere','oberer','unteres','untere','zentrum','center','centre','erlebnis',
 'abenteuerpark','verleih','golf','minigolf','und','der','die','das','den','dem','des','am','im','an','auf','bei','zum','zur','von','vom','mit',
 'the','of','and','at','in','on','lake','park','beach','castle','church','museum','garden','tower','viewpoint','nature','reserve',
 'bodensee'].map(w=>commons.mediaName(w)));
const words=x=>commons.mediaName(String(x||'').replace(/[;,]/gu,' ')).split(' ').filter(Boolean);
function nameWords(place){return [...new Set(words(place?.name).filter(w=>w.length>=3&&!['und','der','die','das','den','dem','des','the','and','von','vom','zum','zur'].includes(w)))];}
function distinctive(place){return nameWords(place).filter(w=>!GENERIC.has(w)&&w.length>=4);}
function municipality(place){return words(place?.city).filter(w=>w.length>=4&&!GENERIC.has(w))[0]||null;}
// All distinctive name words present and at least 60 % of all name words.
function namesPlace(place,text){
 const have=new Set(words(text)),all=nameWords(place),own=distinctive(place);
 if(!own.length||!all.length)return false;
 return own.every(w=>have.has(w))&&all.filter(w=>have.has(w)).length/all.length>=0.6;
}
function km(a,b){const R=6371,r=x=>x*Math.PI/180,dl=r(b[0]-a[0]),dn=r(b[1]-a[1]);const h=Math.sin(dl/2)**2+Math.cos(r(a[0]))*Math.cos(r(b[0]))*Math.sin(dn/2)**2;return 2*R*Math.asin(Math.sqrt(h));}
const CAMERA_NEAR_KM=1.5;
function assess(place,photo){
 const title=[String(photo?.file_title||'').replace(/^File:/u,''),photo?.object_name_hint].filter(Boolean).join(' ');
 const description=String(photo?.description_hint||'');
 const town=municipality(place);
 const camera=Number.isFinite(photo?.camera_latitude)&&Number.isFinite(photo?.camera_longitude)&&Number.isFinite(place?.latitude)&&Number.isFinite(place?.longitude)?
  Number(km([place.latitude,place.longitude],[photo.camera_latitude,photo.camera_longitude]).toFixed(2)):null;
 const out={policy:VERSION,
  distinctive_name_in_title:namesPlace(place,title),
  distinctive_name_in_description:namesPlace(place,description),
  municipality_named:Boolean(town&&words(title+' '+description).includes(town)),
  camera_distance_km:camera,
  metadata_contradiction:commons.metadataContradiction(place,photo)?.kind||null};
 out.strength=out.distinctive_name_in_title&&out.distinctive_name_in_description&&out.municipality_named&&
  (camera===null||camera<=CAMERA_NEAR_KM)&&!out.metadata_contradiction?'strong':
  (out.distinctive_name_in_title||out.distinctive_name_in_description)&&out.municipality_named&&!out.metadata_contradiction&&(camera===null||camera<=CAMERA_NEAR_KM)?'supporting':'weak';
 return out;
}
// Extra review input per image (only for L25 campaigns).
function reviewInput(place,photo){
 const a=assess(place,photo);
 return {documented_provenance:{strength:a.strength,original_file_description:photo?.description_hint?String(photo.description_hint).slice(0,320):null,
  original_object_name:photo?.object_name_hint?String(photo.object_name_hint).slice(0,150):null,
  distinctive_name_in_title:a.distinctive_name_in_title,distinctive_name_in_description:a.distinctive_name_in_description,
  municipality_named:a.municipality_named,camera_distance_km:a.camera_distance_km}};
}
const INSTRUCTION=' Documented provenance (documented_provenance): strength "strong" means the distinctive venue name is in the file title AND in the photographer\'s own original file description, the municipality is named, and any recorded camera position lies within 1.5 km. Treat strong documented provenance as venue-specific origin evidence. For places whose look is visually generic by nature (nature reserve, meadow, reed or wetland, beach, lake shore, viewpoint, park, trail), set identity_likely true when the visible scene is consistent with the original file description and the documented place type, even though the scene alone cannot prove the location. Still reject on ANY visible or metadata contradiction (another named place, a different landscape or building type, an unrelated subject such as a portrait). "supporting" or "weak" provenance never replaces visual or other venue-specific evidence.';
module.exports={VERSION,assess,reviewInput,INSTRUCTION,namesPlace,distinctive,municipality,CAMERA_NEAR_KM};

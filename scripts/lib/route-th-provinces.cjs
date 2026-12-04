'use strict';
// ROUTE. Thailand province lookup – real ADM1 polygons, not city strings.
// Pinned GeoThai release; source OCHA COD-AB, Royal Thai Survey Department.
// The dataset is CC BY 3.0 IGO (shapes) / CC BY 4.0 (names); attribution required.
// No implicit fetch. Failed/ambiguous polygon lookup is marked unresolved.
const fs=require('node:fs'),path=require('node:path'),
  crypto=require('node:crypto');
const URL='https://cdn.jsdelivr.net/gh/GeoThai/boundaries@v2026.10.23/provinces.geojson';
const REVISION='geothai-v2026.10.23';
const LIMIT=6*1024*1024;
function readGeoJSON(value){
  if(!value||value.type!=='FeatureCollection'||
    !Array.isArray(value.features)||value.features.length!==77)
    throw Error('Thailand: erwartet 77 echte Provinzpolygone.');
  const ids=new Set();
  for(const f of value.features){
    const p=f?.properties||{},code=String(p.code||'');
    if(!/^\d{2}$/.test(code)||ids.has(code)||
      typeof p.name_en!=='string'||!p.name_en.trim()||
      !['Polygon','MultiPolygon'].includes(f?.geometry?.type)||
      !Array.isArray(f.geometry.coordinates))
      throw Error('Ungültige oder doppelte Provinz-Geometrie: '+code);
    ids.add(code);
  }
  if(!ids.has('10'))throw Error('Provinz Bangkok fehlt.');
  return value;
}
function envelope(rings){
  let minX=Infinity,minY=Infinity,maxX=-Infinity,maxY=-Infinity;
  const visit=v=>{
    if(Array.isArray(v)&&v.length>=2&&
       typeof v[0]==='number'&&typeof v[1]==='number'){
      if(!Number.isFinite(v[0])||!Number.isFinite(v[1])||
        Math.abs(v[0])>180||Math.abs(v[1])>90)
        throw Error('Ungültige Provinzkoordinate.');
      minX=Math.min(minX,v[0]);maxX=Math.max(maxX,v[0]);
      minY=Math.min(minY,v[1]);maxY=Math.max(maxY,v[1]);
    }else if(Array.isArray(v))v.forEach(visit);
  };
  visit(rings);
  if(!Number.isFinite(minX))throw Error('Leere Provinzgeometrie.');
  return [minX,minY,maxX,maxY];
}
function onEdge(p,a,b){
  const cross=(p[0]-a[0])*(b[1]-a[1])-(p[1]-a[1])*(b[0]-a[0]);
  if(Math.abs(cross)>1e-9)return false;
  return p[0]>=Math.min(a[0],b[0])-1e-9 &&
    p[0]<=Math.max(a[0],b[0])+1e-9 &&
    p[1]>=Math.min(a[1],b[1])-1e-9 &&
    p[1]<=Math.max(a[1],b[1])+1e-9;
}
function inRing(p,ring){
  let inside=false;
  if(!Array.isArray(ring)||ring.length<4)return false;
  for(let i=0,j=ring.length-1;i<ring.length;j=i++){
    const a=ring[j],b=ring[i];
    if(onEdge(p,a,b))return true;
    if((a[1]>p[1])!==(b[1]>p[1]) &&
      p[0]<(b[0]-a[0])*(p[1]-a[1])/(b[1]-a[1])+a[0])
      inside=!inside;
  }
  return inside;
}
function inPolygon(p,rings){
  if(!Array.isArray(rings)||!rings.length||!inRing(p,rings[0]))return false;
  for(let i=1;i<rings.length;i++)if(inRing(p,rings[i]))return false;
  return true;
}
function matches(p,geometry){
  const pieces=geometry.type==='Polygon'?[geometry.coordinates]:
    geometry.coordinates;
  return pieces.some(x=>inPolygon(p,x));
}
function createLookup(geo){
  readGeoJSON(geo);
  const index=geo.features.map(f=>({
    code:String(f.properties.code),name:f.properties.name_en,
    name_th:f.properties.name_th||null,geometry:f.geometry,
    box:envelope(f.geometry.coordinates),
  }));
  return (lat,lon)=>{
    if(!Number.isFinite(lat)||!Number.isFinite(lon))return null;
    const p=[lon,lat],found=[];
    for(const x of index){
      if(lon<x.box[0]||lon>x.box[2]||
         lat<x.box[1]||lat>x.box[3])continue;
      if(matches(p,x.geometry))found.push(x);
    }
    if(found.length!==1)return null; // ambiguous boundaries are not guessed.
    return {code:found[0].code,region:found[0].name,
      local_name:found[0].name_th,
      provenance:REVISION};
  };
}
function assignProvince(place,lookup){
  if(!place||!Number.isFinite(Number(place.latitude))||
    !Number.isFinite(Number(place.longitude)))return {...place};
  const hit=lookup(Number(place.latitude),Number(place.longitude));
  if(!hit)return {...place,region:null,region_id:null,
    region_source:REVISION,province_verified:false};
  return {...place,region:hit.region,region_id:'TH-'+hit.code,
    region_source:REVISION,province_verified:true};
}
function fileAt(base){
  return path.join(path.resolve(base),'TH','provinces-'+REVISION+'.geojson');
}
async function ensureProvinces(base,{download=false,fetchImpl=fetch}={}){
  const file=fileAt(base);
  if(fs.existsSync(file)){
    const content=fs.readFileSync(file);
    const value=readGeoJSON(JSON.parse(content.toString('utf8')));
    return {file,source_url:URL,revision:REVISION,
      sha256:crypto.createHash('sha256').update(content).digest('hex'),
      lookup:createLookup(value),mode:'local_cache'};
  }
  if(!download)throw Error('Keine geprüften Thailand-Provinzen vorhanden. '+
    'Bitte zuerst --auto-geodata --geodata-download aktivieren.');
  const response=await fetchImpl(URL,{redirect:'error',
    signal:AbortSignal.timeout(45000),
    headers:{Accept:'application/geo+json,application/json'}});
  if(!response.ok||!response.body)throw Error('GeoThai-Provinzen HTTP '+response.status);
  const hinted=Number(response.headers.get('content-length')||0);
  if(hinted>LIMIT)throw Error('Provinz-Datei zu groß.');
  const chunks=[];let bytes=0;
  for await(const chunk of response.body){
    bytes+=chunk.length;
    if(bytes>LIMIT)throw Error('Provinz-Datei überschreitet 6 MiB.');
    chunks.push(chunk);
  }
  const buffer=Buffer.concat(chunks);
  const geo=readGeoJSON(JSON.parse(buffer.toString('utf8')));
  const lookup=createLookup(geo); // validate polygon geometry before write
  fs.mkdirSync(path.dirname(file),{recursive:true});
  const temp=file+'.tmp-'+process.pid;
  try{
    fs.writeFileSync(temp,buffer,{flag:'wx',mode:0o600});
    fs.renameSync(temp,file);
  }finally{fs.rmSync(temp,{force:true});}
  return {file,source_url:URL,revision:REVISION,
    sha256:crypto.createHash('sha256').update(buffer).digest('hex'),
    lookup,mode:'downloaded'};
}
module.exports={URL,REVISION,readGeoJSON,envelope,inRing,inPolygon,matches,
  createLookup,assignProvince,fileAt,ensureProvinces};

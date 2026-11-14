// Address feature: real cadastre rows (mocked fetch from live data fetched with curl), tags filled by default
const fs=require('fs'),path=require('path');const {JSDOM}=require('jsdom');
const dom=new JSDOM('<!doctype html><body></body>',{runScripts:'outside-only',pretendToBeVisual:true,url:'https://www.openstreetmap.org/id'});
const w=dom.window;w.matchMedia=()=>({matches:false,addListener(){},removeListener(){},addEventListener(){},removeEventListener(){}});
w.eval(fs.readFileSync(path.join(__dirname,'node_modules/@openstreetmap/id/dist/iD.js'),'utf8'));
w.__buildingPickerExpose=true;w.eval(fs.readFileSync(path.join(__dirname,'..','dist','id-geojson-building-picker.user.js'),'utf8'));
const api=w.__buildingPickerApi,iD=w.iD,C=api.compose;
const feats=JSON.parse(fs.readFileSync(path.join(__dirname,'real','hole.json'))).features.filter(f=>f.geometry&&/Polygon/.test(f.geometry.type));
const all=feats.map(f=>{const ring=f.geometry.type==='Polygon'?f.geometry.coordinates[0]:f.geometry.coordinates[0][0];const xs=ring.map(p=>p[0]),ys=ring.map(p=>p[1]);
 return{key:String(f.id),props:f.properties,ring,bounds:[Math.min(...xs),Math.min(...ys),Math.max(...xs),Math.max(...ys)],area:api.ringArea(ring),code:String(f.properties.Tipo||'').split(' ')[0],distance:0}});
function around(loc,r){return all.map(c=>({...c,distance:api.ringContains(c.ring,loc)?0:api.distanceToRing(c.ring,loc)})).filter(c=>c.distance<=r).sort((a,b)=>a.distance-b.distance)}
function mkctx(){let graph=new iD.coreGraph();return{lib:iD,graph:()=>graph,get g(){return graph},history:()=>({intersects:()=>Object.values(graph.entities).filter(Boolean)}),perform:(...a)=>{a.filter(x=>typeof x==='function').forEach(f=>graph=f(graph))},select(){},batch:f=>f(),projection:{invert:p=>p},project:p=>p,mapNode:()=>({getBoundingClientRect:()=>({left:0,top:0,width:100,height:100})})}}
let failures=0;const check=(l,c)=>{console.log(c?'PASS':'FAIL',l);if(!c){failures++;fails++}};





const loc=[-43.23775,-22.92991];
const cands=around(loc,40);
const bases=cands.filter(c=>c.code==='A101'&&c.props.COD_LOTE==='874852');
console.log('bases',bases.map(b=>b.key+' '+b.props.ALTURA.toFixed(1)+' '+Math.round(b.area)));
const names=bases.map(b=>b.key);
// all subsets of size 2..4: which unite, and why not
function subsets(a,n){if(!n)return[[]];return a.flatMap((x,i)=>subsets(a.slice(i+1),n-1).map(r=>[x,...r]))}
for(const n of [2,3,4,5]){for(const sub of subsets(bases,n)){
  let ring=sub[0].ring,ok=true;const rest=sub.slice(1);
  while(rest.length&&ok){const i=rest.findIndex(it=>api.ringUnion(ring,it.ring));if(i<0){ok=false;break}ring=api.ringUnion(ring,rest[i].ring);rest.splice(i,1)}
  console.log(sub.map(b=>b.key).join('+'),ok?'UNION area '+Math.round(api.ringArea(ring)):'FAIL');
}}

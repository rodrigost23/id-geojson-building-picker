// Address feature: real cadastre rows (mocked fetch from live data fetched with curl), tags filled by default
const fs=require('fs'),path=require('path');const {JSDOM}=require('jsdom');
const dom=new JSDOM('<!doctype html><body></body>',{runScripts:'outside-only',pretendToBeVisual:true,url:'https://www.openstreetmap.org/id'});
const w=dom.window;w.matchMedia=()=>({matches:false,addListener(){},removeListener(){},addEventListener(){},removeEventListener(){}});
w.eval(fs.readFileSync(path.join(__dirname,'node_modules/@openstreetmap/id/dist/iD.js'),'utf8'));
w.__buildingPickerExpose=true;w.eval(fs.readFileSync(path.join(__dirname,'..','dist','id-geojson-building-picker.user.js'),'utf8'));
const api=w.__buildingPickerApi,iD=w.iD,C=api.compose;
const feats=JSON.parse(fs.readFileSync(path.join(__dirname,'real','cond.json'))).features.filter(f=>f.geometry&&/Polygon/.test(f.geometry.type));
const all=feats.map(f=>{const ring=f.geometry.type==='Polygon'?f.geometry.coordinates[0]:f.geometry.coordinates[0][0];const xs=ring.map(p=>p[0]),ys=ring.map(p=>p[1]);
 return{key:String(f.id),props:f.properties,ring,bounds:[Math.min(...xs),Math.min(...ys),Math.max(...xs),Math.max(...ys)],area:api.ringArea(ring),code:String(f.properties.Tipo||'').split(' ')[0],distance:0}});
function around(loc,r){return all.map(c=>({...c,distance:api.ringContains(c.ring,loc)?0:api.distanceToRing(c.ring,loc)})).filter(c=>c.distance<=r).sort((a,b)=>a.distance-b.distance)}
function mkctx(){let graph=new iD.coreGraph();return{lib:iD,graph:()=>graph,get g(){return graph},history:()=>({intersects:()=>Object.values(graph.entities).filter(Boolean)}),perform:(...a)=>{a.filter(x=>typeof x==='function').forEach(f=>graph=f(graph))},select(){},batch:f=>f(),projection:{invert:p=>p},project:p=>p,mapNode:()=>({getBoundingClientRect:()=>({left:0,top:0,width:100,height:100})})}}
let failures=0;const check=(l,c)=>{console.log(c?'PASS':'FAIL',l);if(!c){failures++;fails++}};




const raw=JSON.parse(fs.readFileSync(path.join(__dirname,'real','cond.json'))).features.filter(f=>f.geometry&&/Polygon/.test(f.geometry.type));
const fetchLog=[];
w.fetch=async(url)=>{url=String(url);const u=new URL(url);const g=JSON.parse(u.searchParams.get('geometry'));const dist=Number(u.searchParams.get('distance'));fetchLog.push(dist);
 const p=[g.x,g.y];const feats=raw.filter(f=>{const ring=f.geometry.type==='Polygon'?f.geometry.coordinates[0]:f.geometry.coordinates[0][0];return api.ringContains(ring,p)||api.distanceToRing(ring,p)<=dist});
 return{ok:true,json:async()=>({features:feats})}};
const baseLoc=[-43.25797,-22.92280];
const cen=c=>{const o=c.ring.slice(0,-1);return [o.reduce((a,p)=>a+p[0],0)/o.length,o.reduce((a,p)=>a+p[1],0)/o.length]};
async function click(ctx,loc){const cands=await api.fetchCandidatesWide(loc);const near=cands.filter(c=>c.distance<=4);
 const primary=api.choosePrimary(near,cands);const parts=api.overlappingParts(primary,cands);
 console.log('click: candidates',cands.length,'->',primary.code,primary.props.ALTURA.toFixed(1),Math.round(primary.area),'parts',parts.map(p=>p.code+' '+p.props.ALTURA.toFixed(0)).join(', '));
 api.addFootprint(ctx,loc,primary,cands,false)}
let fails=0;
function dump(ctx){const ways=Object.values(ctx.g.entities).filter(e=>e&&e.type==='way');
 const outline=ways.filter(x=>x.tags.building);const parts=ways.filter(x=>x.tags['building:part']);
 check('one outline at the tallest height',outline.length===1&&outline[0].tags.height==='54');
 check('ground part keeps 7.8 m',parts.some(x=>x.tags.height==='7.8'&&!x.tags.min_height&&x.tags.source==='IPP'));
 check('five tower parts standing on the base',parts.filter(x=>x.tags.min_height).length===5);
 check('towers on the base start at 7.8 m',parts.filter(x=>x.tags.min_height==='7.8').length===2);}
(async()=>{
 const all2=all;const towers=all2.filter(c=>c.props.ALTURA>25&&c.props.COD_LOTE==='231015');
 for(const [name,seq] of [['base',[baseLoc]],['tower',[cen(towers[0])]],['tower then base',[cen(towers[1]),baseLoc]],['base then tower',[baseLoc,cen(towers[2])]]]){
  console.log('=== '+name);const ctx=mkctx();for(const l of seq)await click(ctx,l);dump(ctx)}
 console.log('fetch radii',fetchLog.map(r=>Math.round(r)).join(' '));
 process.exit(failures?1:0)
})();

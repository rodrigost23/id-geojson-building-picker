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
let failures=0;const check=(l,c)=>{console.log(c?'PASS':'FAIL',l);if(!c)failures++};
const loc=[-43.23775,-22.92991];
const cands=around(loc,40);const near=cands.filter(c=>c.distance<=4);
const ctx=mkctx();api.composeInit(loc,cands,near);C.open=true;
console.log('bases',C.bases.map(b=>b.item.key+' '+Math.round(b.item.area)+' '+b.item.code+' modes '+C.mode.get(b.item.key)));
C.mode.set('844082','in');let plan=api.composePlan(ctx);console.log('ok',plan.ok,'notes',plan.notes);
const b=plan.buildings[0];
if(b){console.log('holes',b.outline.holes.map(h=>Math.round(api.ringArea(h))),'outline area',Math.round(api.ringArea(b.outline.ring)),'tags',JSON.stringify(b.outline.tags),'ground',!!b.ground,'parts',b.parts.length);
 check('has a hole',b.outline.holes.length>=1);
 api.composeApply(ctx);
 const ents=Object.values(ctx.g.entities).filter(Boolean);
 const rels=ents.filter(e=>e.type==='relation');console.log('relations',rels.map(r=>r.tags.type+' '+(r.tags.building||r.tags['building:part'])+' h'+r.tags.height+' members '+r.members.map(m=>m.role).join(',')));
 const ways=ents.filter(e=>e.type==='way');console.log('ways',ways.length,'nodes',ents.filter(e=>e.type==='node').length);
 check('one building relation',rels.filter(r=>r.tags.building).length===1);
 check('inner role',rels.some(r=>r.members.some(m=>m.role==='inner')));
 check('no tagged outer ways',ways.filter(x=>x.tags.building&&!x.tags['building:part']).length===0);
 const geom=r=>{try{return iD.osmJoinWays(r.members.filter(m=>m.type==='way').map(m=>ctx.g.entity(m.id)),ctx.g).length}catch(e){return 'err '+e.message}};
 rels.forEach(r=>console.log('join',r.id,geom(r)));
 const rb=rels.find(r=>r.tags.building);const inner=ctx.g.entity(rb.members.find(m=>m.role==='inner').id);
 const outer=ctx.g.entity(rb.members.find(m=>m.role==='outer').id);
 check('rings closed',outer.isClosed()&&inner.isClosed());
}
process.exit(failures?1:0)

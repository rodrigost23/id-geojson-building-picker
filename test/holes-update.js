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
function setup(ctx){api.composeInit(loc,cands,near);C.open=true;C.mode.set('844082','in');return api.composePlan(ctx)}
// A: existing plain way with the union outline, tagged, with an old part
{const ctx=mkctx();let plan=setup(ctx);const ring=plan.buildings[0].outline.ring;
 const open=ring.slice(0,-1);const nodes=open.map(l=>new iD.osmNode({loc:l}));const way=new iD.osmWay({nodes:[...nodes.map(n=>n.id),nodes[0].id],tags:{building:'yes',height:'30','addr:street':'Rua X'}});
 ctx.perform(...nodes.map(n=>iD.actionAddEntity(n)),iD.actionAddEntity(way));
 plan=setup(ctx);const b=plan.buildings[0];console.log('A kind',b.existing&&b.existing.kind,b.existing&&b.existing.action,b.options.map(o=>o.value+':'+o.enabled).join(' '));
 check('A update available',b.options.find(o=>o.value==='update').enabled);
 C.existingAction='update';plan=api.composePlan(ctx);api.composeApply(ctx);
 const ents=Object.values(ctx.g.entities).filter(Boolean);const rels=ents.filter(e=>e.type==='relation');
 const w0=ctx.g.entity(way.id);
 check('A way kept, untagged',w0&&Object.keys(w0.tags).length===0);
 const rb=rels.find(r=>r.tags.building);console.log('A rel tags',JSON.stringify(rb&&rb.tags));
 check('A relation has outer way id kept',rb&&rb.members.some(m=>m.role==='outer'&&m.id===way.id)&&rb.members.some(m=>m.role==='inner'));
 check('A street kept',rb&&rb.tags['addr:street']==='Rua X');
 check('A one building relation',rels.filter(r=>r.tags.building).length===1);
 // B: apply again on the relation
 plan=setup(ctx);const b2=plan.buildings[0];console.log('B kind',b2.existing&&b2.existing.kind,!!(b2.existing&&b2.existing.relation),b2.options.map(o=>o.value+':'+o.enabled).join(' '));
 C.existingAction='update';api.composeApply(ctx);
 const rels2=Object.values(ctx.g.entities).filter(e=>e&&e.type==='relation');
 const bl=rels2.filter(r=>r.tags.building);
 check('B still one building relation',bl.length===1);
 check('B one outer, inner kept',bl[0].members.filter(m=>m.role==='outer').length===1&&bl[0].members.filter(m=>m.role==='inner').length===plan.buildings[0].outline.holes.length);
 const ways=Object.values(ctx.g.entities).filter(e=>e&&e.type==='way');console.log('ways',ways.length,'relations',rels2.length);
 check('B no orphan inner ways',ways.every(x=>rels2.some(r=>r.members.some(m=>m.id===x.id))||x.tags['building:part']||x.tags.building));
 {const g=ctx.g;const all=Object.values(g.entities).filter(Boolean);const miss=[];all.forEach(e=>{if(e.type==='way')e.nodes.forEach(n=>{if(!g.hasEntity(n))miss.push(e.id+'->'+n)});if(e.type==='relation')e.members.forEach(m=>{if(!g.hasEntity(m.id))miss.push(e.id+'=>'+m.id)})});console.log('missing refs',miss.join(' ')||'none');check('graph integrity',miss.length===0);console.log(all.filter(e=>e.type==='way').map(e=>e.id+' n'+e.nodes.length+' '+JSON.stringify(e.tags)).join('\n'))}
 // C: tags only on relation
 C.existingAction='tags';api.composePlan(ctx);}
process.exit(failures?1:0)

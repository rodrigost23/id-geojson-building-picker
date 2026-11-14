const fs=require('fs'),path=require('path');const {JSDOM}=require('jsdom');
const dom=new JSDOM('<!doctype html><body></body>',{runScripts:'outside-only',pretendToBeVisual:true,url:'https://www.openstreetmap.org/id'});
const w=dom.window;w.matchMedia=()=>({matches:false,addListener(){},removeListener(){},addEventListener(){},removeEventListener(){}});
w.eval(fs.readFileSync(path.join(__dirname,'node_modules/@openstreetmap/id/dist/iD.js'),'utf8'));
w.__buildingPickerExpose=true;w.eval(fs.readFileSync(path.join(__dirname,'..','dist','id-geojson-building-picker.user.js'),'utf8'));
const api=w.__buildingPickerApi,iD=w.iD;
const feats=JSON.parse(fs.readFileSync(path.join(__dirname,'real','footprints.json'))).filter(f=>f.geometry&&/Polygon/.test(f.geometry.type));
const all=feats.map(f=>{const ring=f.geometry.type==='Polygon'?f.geometry.coordinates[0]:f.geometry.coordinates[0][0];const xs=ring.map(p=>p[0]),ys=ring.map(p=>p[1]);
 return{key:String(f.id),props:f.properties,ring,bounds:[Math.min(...xs),Math.min(...ys),Math.max(...xs),Math.max(...ys)],area:api.ringArea(ring),code:String(f.properties.Tipo||'').split(' ')[0],distance:0}});
function around(loc,r){const m=111320*Math.cos(loc[1]*Math.PI/180);return all.map(c=>({...c,distance:api.ringContains(c.ring,loc)?0:api.distanceToRing(c.ring,loc)})).filter(c=>c.distance<=r).sort((a,b)=>a.distance-b.distance)}
function mkctx(){let graph=new iD.coreGraph();return{lib:iD,graph:()=>graph,get g(){return graph},history:()=>({intersects:()=>Object.values(graph.entities).filter(Boolean)}),perform:(...a)=>{a.filter(x=>typeof x==='function').forEach(f=>graph=f(graph))},select(){},batch:f=>f(),projection:{invert:p=>p},project:p=>p,mapNode:()=>({getBoundingClientRect:()=>({left:0,top:0,width:100,height:100})})}}
let failures=0;const check=(l,c)=>{console.log(c?'PASS':'FAIL',l);if(!c)failures++};
function show(ctx){const ways=Object.values(ctx.g.entities).filter(e=>e&&e.type==='way');console.log('  ways',ways.map(x=>(x.tags['building:part']?'part='+x.tags['building:part']:'bld')+' '+(x.tags.height||'-')+(x.tags.min_height?'/'+x.tags.min_height:'')+' n'+(x.nodes.length-1)).join(' | '),'missing',ways.reduce((s,x)=>s+x.nodes.filter(i=>!ctx.g.hasEntity(i)).length,0));return ways}
const C=api.compose;
function open(loc){const cands=around(loc,15);const near=cands.filter(c=>c.distance<=4);api.composeInit(loc,cands,near);C.open=true;return{cands,near}}
function dump(plan){console.log('  plan ok',plan.ok,'notes',plan.notes.join(' / '),'ignored',plan.ignored.length);plan.buildings.forEach(b=>console.log('   outline',b.outline.tags.height,'ground',b.ground&&b.ground.tags.height,'parts',b.parts.map(p=>p.role+':'+p.item.code+':'+p.tags.height+(p.tags.min_height?'/'+p.tags.min_height:'')+':'+p.tags['building:part']).join(','),'existing',b.existing&&b.existing.action))}

const bases=all.filter(c=>c.code==='A101'&&c.area>150);
let found=null;
for(let i=0;i<bases.length&&!found;i++)for(let j=i+1;j<bases.length&&!found;j++){const a=bases[i],b=bases[j];
 if(a.bounds[0]>b.bounds[2]+1e-5||b.bounds[0]>a.bounds[2]+1e-5||a.bounds[1]>b.bounds[3]+1e-5||b.bounds[1]>a.bounds[3]+1e-5)continue;
 if(!api.ringUnion(a.ring,b.ring))continue;
 const loc=[(a.ring[0][0]+b.ring[0][0])/2,(a.ring[0][1]+b.ring[0][1])/2];
 const cands=around(loc,40);api.composeInit(loc,cands,cands.filter(c=>c.key===a.key));
 const ea=C.bases.find(x=>x.item.key===a.key),eb=C.bases.find(x=>x.item.key===b.key);
 if(!ea||!eb)continue;
 const g=C.groups.find(g=>g.keys.some(k=>ea.parts.some(p=>p.key===k))&&g.keys.some(k=>eb.parts.some(p=>p.key===k)));
 if(g)found={a,b,loc,g};}
console.log('found',found&&found.loc,found&&found.g.heights);
let ctx=mkctx();
const cands=around(found.loc,40);api.composeInit(found.loc,cands,cands.filter(c=>c.key===found.a.key));C.open=true;
C.mode.set(found.a.key,'in');C.mode.set(found.b.key,'in');
console.log('bases in',C.bases.filter(b=>C.mode.get(b.item.key)==='in').map(b=>b.item.props.ALTURA.toFixed(1)+' parts '+b.parts.map(p=>p.code+' '+p.props.ALTURA.toFixed(1)).join('+')).join(' | '));
let plan=api.composePlan(ctx);dump(plan);
check('plan ok with two bases merged',plan.ok);
check('union body is ground',plan.buildings[0].ground&&plan.buildings[0].ground.item.virtual);
const gi=plan.groupInfo.get(found.g.id);console.log('group info',JSON.stringify(gi),'on',C.groupOn.get(found.g.id));
// piece merge off
C.groupOn.set(found.g.id,false);plan=api.composePlan(ctx);console.log('-- groups off');dump(plan);
C.groupOn.set(found.g.id,true);
C.unionBases=false;plan=api.composePlan(ctx);console.log('-- bases not merged');dump(plan);
C.unionBases=true;C.flat=true;plan=api.composePlan(ctx);console.log('-- flat');dump(plan);C.flat=false;
plan=api.composePlan(ctx);
api.composeApply(ctx);const ways=show(ctx);
check('no missing nodes',ways.every(x=>x.nodes.every(i=>ctx.g.hasEntity(i))));
const out=ways.find(x=>x.tags.building);const tallest=Math.max(...ways.filter(x=>x.tags['building:part']).map(x=>Number(x.tags.height||0)));
check('outline height equals tallest part',Number(out.tags.height)===tallest);

// second pass over the same place: the building now exists
const count=()=>Object.values(ctx.g.entities).filter(e=>e&&e.type==='way').length;
const before=count();
api.composeInit(found.loc,cands,cands.filter(c=>c.key===found.a.key));C.open=true;
C.mode.set(found.a.key,'in');C.mode.set(found.b.key,'in');C.groupOn.set(found.g.id,true);
plan=api.composePlan(ctx);dump(plan);
check('existing building found, default is update',plan.buildings[0].existing&&plan.buildings[0].existing.action==='update');
api.composeApply(ctx);
console.log('ways before',before,'after update without removing',count());
check('update does not duplicate parts',count()===before);
api.composeInit(found.loc,cands,cands.filter(c=>c.key===found.a.key));C.open=true;
C.mode.set(found.a.key,'in');C.mode.set(found.b.key,'in');C.groupOn.set(found.g.id,true);C.removeParts=true;
api.composeApply(ctx);
console.log('after update removing parts',count());
check('update with removal keeps the same count',count()===before);
const ways2=Object.values(ctx.g.entities).filter(e=>e&&e.type==='way');
check('no missing nodes after second passes',ways2.every(x=>x.nodes.every(i=>ctx.g.hasEntity(i))));

// panel renders from the plan, with styles set through the CSSOM only
api.composeInit(found.loc,cands,cands.filter(c=>c.key===found.a.key));C.open=true;
C.mode.set(found.a.key,'in');C.mode.set(found.b.key,'in');
ctx=mkctx();api.composeEnsureUi();C.plan=api.composePlan(ctx);api.composeRender();
const panel=w.document.getElementById('building-picker-panel');
console.log(panel.textContent.replace(/\s+/g,' ').slice(0,900));
check('panel shows version, heights and merge controls',/Building picker 0\.13\.2/.test(panel.textContent)&&/Merge the bases into one body/.test(panel.textContent)&&/Merge 2 roof pieces/.test(panel.textContent)&&/outline 10\.1 m/.test(panel.textContent));
check('no style elements were added',w.document.querySelectorAll('style').length===0);
check('panel position set from style object',panel.style.position==='fixed'&&panel.style.display==='block');

// promote a part to the building when its base is only the yard
api.composeInit(found.loc,cands,cands.filter(c=>c.key===found.a.key));C.open=true;
const ea=C.bases.find(x=>x.item.key===found.a.key);const target=ea.parts.slice().sort((x,y)=>y.area-x.area)[0];
api.composeTogglePromoted(target.key);
console.log('promoted',target.code,target.props.ALTURA.toFixed(1),'bases now',C.bases.map(b=>b.item.code+(b.promoted?'*':'')+':'+C.mode.get(b.item.key)).join(' '));
ctx=mkctx();plan=api.composePlan(ctx);dump(plan);
check('promoted part is the building, yard left out',plan.ok&&plan.buildings.length===1&&Math.abs(api.ringArea(plan.buildings[0].outline.ring)-target.area)<1);
api.composeTogglePromoted(target.key);
check('promotion can be undone',!C.bases.some(b=>b.promoted)&&C.bases.find(x=>x.item.key===found.a.key).parts.some(p=>p.key===target.key));

// split a part off: base minus part, and the part, as two buildings sharing a wall
let splitCase=null;
for(const b of bases){if(splitCase)break;
 const cs=around([b.ring[0][0],b.ring[0][1]],40);api.composeInit([b.ring[0][0],b.ring[0][1]],cs,cs.filter(c=>c.key===b.key));
 const e=C.bases.find(x=>x.item.key===b.key);if(!e)continue;
 const p=e.parts.find(q=>api.ringDifference(b.ring,q.ring));
 if(p)splitCase={b,p,cs,loc:[b.ring[0][0],b.ring[0][1]]};}
console.log('split case',splitCase&&splitCase.p.code,splitCase&&splitCase.p.props.ALTURA.toFixed(1),'on base',splitCase&&splitCase.b.props.ALTURA.toFixed(1));
api.composeInit(splitCase.loc,splitCase.cs,splitCase.cs.filter(c=>c.key===splitCase.b.key));C.open=true;
C.mode.set(splitCase.b.key,'in');C.split.add(splitCase.p.key);
ctx=mkctx();plan=api.composePlan(ctx);dump(plan);
check('split gives two buildings',plan.ok&&plan.buildings.length===2);
check('rest + part areas add up to the base',Math.abs(api.ringArea(plan.buildings[0].outline.ring)+api.ringArea(plan.buildings[1].outline.ring)-splitCase.b.area)<splitCase.b.area*0.06);
api.composeApply(ctx);const sw=show(ctx);
const blds=sw.filter(x=>x.tags.building);
const shared=blds[0].nodes.filter(n=>blds[1].nodes.includes(n)).length;
console.log('shared nodes between the two buildings',shared);
check('two buildings in the graph with a shared wall',blds.length===2&&shared>=2);
check('no missing nodes after split',sw.every(x=>x.nodes.every(i=>ctx.g.hasEntity(i))));
// part not against an edge cannot be split
api.composeInit(found.loc,cands,cands.filter(c=>c.key===found.a.key));C.open=true;
process.exit(failures?1:0)

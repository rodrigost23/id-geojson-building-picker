import json, math
from collections import Counter
from shapely.geometry import shape, Polygon
from shapely.strtree import STRtree
feats=json.load(open("footprints.json"))
LAT=-22.9225; KX=111320*math.cos(math.radians(LAT)); KY=111320
def loc(g):
    ring=g["coordinates"][0] if g["type"]=="Polygon" else g["coordinates"][0][0]
    return Polygon([(x*KX,y*KY) for x,y in ring]).buffer(0)
items=[]
for f in feats:
    if not f.get("geometry"): continue
    p=f["properties"]; g=loc(f["geometry"])
    if g.is_empty: continue
    items.append(dict(id=f.get("id",p["FID"]),code=p["Tipo"].split(" ")[0],tipo=p["Tipo"],h=p["ALTURA"] or 0,lot=p["COD_LOTE"],g=g))
print("total",len(items),Counter(i["code"] for i in items).most_common(12))
bases=[i for i in items if i["code"]=="A101"]
tiers=[i for i in items if i["code"] in("A103","A104","A105","A106","A107","A122","H805")]
tb=STRtree([b["g"] for b in bases])
def shared(a,b,tol=0.15):
    return a.boundary.buffer(tol).intersection(b.boundary).length
# tiers on each base
tt=STRtree([t["g"] for t in tiers])
on={}
for bi,b in enumerate(bases):
    ks=[tiers[j] for j in tt.query(b["g"]) if tiers[j]["g"].intersection(b["g"]).area>0.6*tiers[j]["g"].area]
    on[bi]=ks
pairs=[]
for i,b in enumerate(bases):
    for j in tb.query(b["g"].buffer(0.3)):
        if j<=i: continue
        c=bases[j]
        if b["g"].intersection(c["g"]).area>1: continue
        s=shared(b["g"],c["g"])
        if s<4: continue
        pairs.append((i,j,s))
print("bases",len(bases),"adjacent base pairs",len(pairs))
big=[(i,j,s) for i,j,s in pairs if min(bases[i]["g"].area,bases[j]["g"].area)>=120 and abs(bases[i]["h"]-bases[j]["h"])<=2 and bases[i]["h"]>=9]
print("large similar-height tall pairs",len(big))
cases=[]
for i,j,s in big:
    A,B=on[i],on[j]
    tp=[]
    for a in A:
        for b in B:
            sh=shared(a["g"],b["g"])
            gap=a["g"].distance(b["g"])
            if sh>=1 or gap<0.5: tp.append((a,b,sh,gap))
    if tp: cases.append((i,j,s,tp))
print("of those, with tier pieces touching across the divide",len(cases))
samelot=sum(1 for i,j,s,tp in cases if bases[i]["lot"]==bases[j]["lot"])
print("same COD_LOTE among cases",samelot,"/",len(cases))
print("same COD_LOTE among all big pairs",sum(1 for i,j,s in big if bases[i]["lot"]==bases[j]["lot"]),"/",len(big))
gaps=[t[3] for c in cases for t in c[3]]; shs=[t[2] for c in cases for t in c[3]]
print("tier pair gap: max %.2f; exact-touch(sh>=1) %d of %d"%(max(gaps) if gaps else 0,sum(1 for x in shs if x>=1),len(shs)))
print("tier pairs per case",Counter(len(c[3]) for c in cases))
print("height diff of tier pairs: ",sorted(round(abs(a['h']-b['h']),1) for c in cases for a,b,_,_ in c[3])[-8:])
print("mixed types in tier pairs",Counter((a['code'],b['code']) for c in cases for a,b,_,_ in c[3]).most_common(6))
out=[]
for i,j,s,tp in sorted(cases,key=lambda c:-c[2])[:8]:
    c=bases[i]["g"].union(bases[j]["g"]).centroid
    print("%.5f/%.5f  bases %.1fm/%.0fm2 + %.1fm/%.0fm2 wall %.1fm lots %s %s | tiers: %s"%(c.y/KY,c.x/KX,bases[i]["h"],bases[i]["g"].area,bases[j]["h"],bases[j]["g"].area,s,bases[i]["lot"],bases[j]["lot"],"; ".join("%s %.1f+%s %.1f sh%.1f gap%.2f"%(a["code"],a["h"],b["code"],b["h"],sh,gap) for a,b,sh,gap in tp)))

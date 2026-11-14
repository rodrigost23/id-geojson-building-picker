import json, urllib.parse, subprocess, math, re
from collections import Counter, defaultdict
U="https://services5.arcgis.com/mgrvZxGU0bSJbVld/arcgis/rest/services/Quadras_Lotes_Edificacoes/FeatureServer/0/query"
rows=[]; off=0
while True:
    q={"where":"Tipo LIKE 'A101%'","geometry":"-43.272,-22.930,-43.252,-22.915","geometryType":"esriGeometryEnvelope","inSR":"4326","spatialRel":"esriSpatialRelIntersects","outFields":"FID,COD_LOTE,CLNP","outSR":"4326","returnGeometry":"false","returnCentroid":"true","f":"json","resultOffset":str(off),"resultRecordCount":"2000"}
    d=json.loads(subprocess.run(["curl","-sS","-m","90",U+"?"+urllib.parse.urlencode(q)],capture_output=True,text=True).stdout)
    fs=d.get("features",[]); off+=len(fs)
    for f in fs:
        a=f["attributes"]; c=f.get("centroid") or {}
        rows.append((a["COD_LOTE"],(a["CLNP"] or "").strip(),c.get("x"),c.get("y")))
    if len(fs)<2000: break
json.dump(rows,open("clnp.json","w"))
print("bases",len(rows),"with CLNP",sum(1 for r in rows if r[1]),"lengths",Counter(len(r[1]) for r in rows).most_common(5))
print("distinct lots",len({r[0] for r in rows}),"lots with >1 CLNP",sum(1 for v in defaultdict(set,{}).values()))
bylot=defaultdict(set)
for r in rows:
    if r[1]: bylot[r[0]].add(r[1])
print("lots with CLNP",len(bylot),"lots with more than one CLNP",sum(1 for v in bylot.values() if len(v)>1))
ok=[r for r in rows if re.fullmatch(r"\d{11}",r[1])]
for split in (5,6,7):
    pre=Counter(r[1][:split] for r in ok)
    print("split",split,"distinct prefixes",len(pre),"top",pre.most_common(4))
# take the most common 6-digit prefix and list numbers ordered along its main axis
pre=Counter(r[1][:6] for r in ok).most_common(3)
for p,_ in pre:
    pts=[r for r in ok if r[1][:6]==p]
    xs=[r[2] for r in pts]; ys=[r[3] for r in pts]
    axis=0 if (max(xs)-min(xs))*math.cos(math.radians(22.9))>(max(ys)-min(ys)) else 1
    pts.sort(key=lambda r:r[2+axis])
    print(p,"n",len(pts),"suffixes along the street:",[r[1][6:] for r in pts][:40])

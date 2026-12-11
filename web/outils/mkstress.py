# Fabrique un cas de charge à partir du prototype, puis sa sonde de routes.
# À lancer depuis web/ : python3 outils/mkstress.py a|b|c, puis npx tsx outils/probe_a.ts
import json, sys, shutil
case = sys.argv[1]; dst = f"stress_{case}"
shutil.rmtree(dst, ignore_errors=True); shutil.copytree("src", dst + "/src")
p = dst + "/src/city-data.json"; d = json.load(open(p, encoding="utf-8")); base = dict(d["agents"][1])
specs = []
if case == "a":   # 8 liens du principal en une vague : 5 réels + 1 de plus, + 2 forks d'exemple
    specs = [("child:6", "dev-b", "main", 412000)]
if case == "b":   # 8 enfants sous un agent de profondeur 1 (child:2)
    specs = [(f"child:{6+i}", f"g{i}", "child:2", 110000 + i * 1000) for i in range(8)]
if case == "c":   # deuxième vague sur le principal : 6 de plus, après la première
    specs = [(f"child:{6+i}", f"w2-{i}", "main", 700000 + i * 1000) for i in range(6)]
for id, name, parent, start in specs:
    a = dict(base); a.update(id=id, name=name, parent=parent, start=start, end=start + 60000, status="done"); d["agents"].append(a)
json.dump(d, open(p, "w", encoding="utf-8"), ensure_ascii=False)
s = open("outils/roads_probe.ts", encoding="utf-8").read().replace("../src/city/scene", f"../stress_{case}/src/city/scene")
open(f"outils/probe_{case}.ts", "w", encoding="utf-8").write(s)

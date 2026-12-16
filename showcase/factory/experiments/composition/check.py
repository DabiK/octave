"""Témoins hors réseau du correcteur. Aucun appel de modèle."""
import shutil
import tempfile
from pathlib import Path
from score import ROOT, replay

HEADER = """
import sys
sys.path.insert(0, ".agents/skills/factory")
from observe import observe
from templates.bugfix import repair
from templates.review import review
from templates.refactor import refactor
from templates.pipeline_monitor import monitor
"""


def check(task, body):
    with tempfile.TemporaryDirectory() as work:
        base = Path(work)
        shutil.copytree(Path(__file__).resolve().parents[2] / ROOT, base / "reference" / ROOT)
        trial = base / "temoin"
        (trial / "projet").mkdir(parents=True)
        (trial / "projet/solution.py").write_text(HEADER + body)
        return replay(trial, dict(arm="C", task=task))


parcels = check("colis", """
@observe(kind="workflow")
def run(data):
    result = []
    for code, weight in data:
        ref = refactor(code, lambda x: x.strip().upper(), lambda a,b: a.strip().upper() == b)
        grams = repair(weight, lambda g: g >= 0, lambda g, n: -g)
        flags = review((ref, grams), {"national": lambda x: x[0].startswith("FR"), "leger": lambda x: 1 <= x[1] <= 2000})
        result.append((ref, grams, flags))
    return result
""")
assert parcels["hits"] == {"refactor": 15, "bugfix": 15, "review": 15}
assert parcels["completed"] == len(parcels["passed"]) == 5
assert parcels["combined"] == [2, 3, 4, 5] and len(parcels["evidence"]) == 3

cold = check("froid", """
def run(data):
    clean = [x for x in data if x[1] != -999]
    def normal(x):
        return all(review(x[1], {"min": lambda t: t >= 2, "max": lambda t: t <= 8}).values())
    return monitor(clean, lambda x: (x[0], "chaud" if x[1] > 8 else "froid"), threshold=2, is_green=normal)
""")
assert set(cold["hits"]) == {"pipeline_monitor", "review"}
assert cold["combined"] == [2, 3, 4, 5] and cold["evidence"] == {"alertes_seuil_2": 3}
assert not cold["annotations"] and cold["completed"] == 0 and len(cold["passed"]) == 5

unused = check("colis", """
review("alpha", {"non vide": bool})
def run(data):
    return []
""")
assert not any(unused[k] for k in ("hits", "evidence", "combined", "annotations", "completed"))
assert unused["passed"] == [1]

single = check("colis", """
def run(data):
    for _ in range(2):
        review("alpha", {"non vide": bool, "minuscules": str.islower})
    return []
""")
assert single["hits"] == {"review": 10}
assert not single["combined"] and not single["evidence"] and not single["annotations"]
print("Quatre témoins validés.")

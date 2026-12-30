"""Run the ui.view cell of the README on the counts of the example log. The real harness checks the view and gives its HTML."""
import ast, asyncio, json, re, sys
from collections import Counter

import harness_ui

cell = next(block for block in re.findall(r"```python\n(.*?)```", open(sys.argv[1], encoding="utf-8").read(), re.S) if "ui.view(" in block)
COUNTS = {
    ("status", False): {"200": 720_569, "404": 2_810, "500": 33_377},
    ("route", False): {"/api": 192_638, "/login": 167_278, "/search": 127_784, "/cart": 100_981, "/home": 98_428, "/docs": 69_647},
    ("hour", True): {"17": 5_281, "18": 6_127, "19": 6_134, "20": 3_394, "21": 5_793, "22": 5_026, "23": 1_622},
}
shown = {}


async def show(html, title, data, pin, wake):
    shown.update(html=html, title=title, data=data)
    return {"id": "w1-0000", "title": title}


harness_ui._show = show
# Le clic se vérifie sur le vrai moteur ; ici, rien n'écoute.
harness_ui.Widget.on = lambda self, name, handler=None: lambda function: function
code = compile(cell, "README", "exec", flags=ast.PyCF_ALLOW_TOP_LEVEL_AWAIT)
errors = range(33_377)
asyncio.run(eval(code, {"ui": harness_ui.ui, "errors": errors, "count": lambda by, lines=None: Counter(COUNTS[by, lines is errors])}))
print(json.dumps(shown))

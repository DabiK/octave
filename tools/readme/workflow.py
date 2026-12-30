"""Run the workflow cell of the README with scripted workers: the real @observe writes the trace, no model is called."""
import ast, asyncio, json, os, re, sys, time
from types import SimpleNamespace

readme, session = sys.argv[1:]
os.environ["OCTAVE_SESSION_ID"] = session
from harness_observe import observe  # noqa: E402
from harness_task import _worker_name  # noqa: E402

cell = next(block for block in re.findall(r"```python\n(.*?)```", open(readme, encoding="utf-8").read(), re.S) if 'kind="workflow"' in block)
SCRIPT = [(94, "The pool is bigger.", []), (31, "Not yet.", ["The pool still runs dry."]), (71, "Refused logins give their connection back.", []),
          (28, "Almost.", ["Database errors have no test."]), (63, "The missing test is there. 12 tests pass.", []), (35, "Nothing left to fix.", [])]
clock = [time.time() - sum(step[0] for step in SCRIPT) - 20]
time.time = lambda: clock[0]
calls = []


async def run(objective, model=None):
    seconds, artifact, remaining = SCRIPT[len(calls)]
    base = _worker_name(objective)
    known = sum(call["base"] == base for call in calls)
    calls.append(dict(base=base, name=f"{base}-{known + 1}" if known else base, model=model, seconds=seconds, artifact=artifact, remaining=remaining))
    clock[0] += seconds
    return SimpleNamespace(status="done", artifact=artifact, remaining=remaining)


code = compile(cell, "README", "exec", flags=ast.PyCF_ALLOW_TOP_LEVEL_AWAIT)
asyncio.run(eval(code, {"observe": observe, "task": SimpleNamespace(run=run)}))
assert len(calls) == len(SCRIPT)
print(json.dumps(dict(cell=cell, calls=calls)))

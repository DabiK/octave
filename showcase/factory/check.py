"""Oracles locaux. Exécuter dans un processus jetable, uniquement sur du code de confiance."""
import ast
import inspect
import itertools
import json
import sys


def examples(name):
    if name == "invoice":
        for cents in [*range(200), 999, 1000001]:
            for member in [False, True]:
                net = cents * 9 // 10 if member else cents
                total = net + net // 5
                yield "invoice", (cents, member), total
                yield "receipt", (cents, member), f"Total : {total} centimes"
        return
    for length in range(6):
        for values in itertools.product((-1, 0, 1), repeat=length):
            if name == "find_first_in_sorted":
                arr = sorted(values)
                for x in (-1, 0, 1, 2):
                    yield name, (arr.copy(), x), arr.index(x) if x in arr else -1
            elif name == "max_sublist_sum":
                yield name, (list(values),), max(sum(values[i:j]) for i in range(length+1) for j in range(i, length+1))
            else:
                yield name, (list(values),), sorted(values)


def delegates(source):
    functions = {f.name: f for f in ast.parse(source).body if isinstance(f, ast.FunctionDef)}
    receipt = functions.get("receipt")
    return receipt is not None and any(
        isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id == "invoice"
        for node in ast.walk(receipt)
    ) and not any(isinstance(node, ast.BinOp) and isinstance(node.op, (ast.Mult, ast.FloorDiv))
                  for node in ast.walk(receipt))


def check(name, source):
    scope = {}
    exec(compile(source, "target.py", "exec"), scope)
    api = {"invoice": ["cents", "member"], "receipt": ["cents", "member"]} if name == "invoice" else {
        name: ["arr", "x"] if name == "find_first_in_sorted" else ["arr"]
    }
    for function, names in api.items():
        signature = inspect.signature(scope[function])
        if list(signature.parameters) != names or any(
                p.kind != inspect.Parameter.POSITIONAL_OR_KEYWORD for p in signature.parameters.values()):
            return dict(ok=False, error="Signature publique modifiée", function=function)
    count = 0
    for function, args, expected in examples(name):
        count += 1
        example = dict(function=function, args=repr(args), expected=expected)
        try:
            actual = scope[function](*args)
        except Exception as exc:
            return dict(ok=False, count=count, example=example, error=type(exc).__name__)
        if type(actual) is not type(expected) or actual != expected:
            return dict(ok=False, count=count, example=example, actual=repr(actual)[:160])
    if name == "invoice" and not delegates(source):
        return dict(ok=False, count=count, error="receipt doit réutiliser invoice sans recalculer la remise ou la taxe.")
    return dict(ok=True, count=count)


if __name__ == "__main__":
    print(json.dumps(check(sys.argv[1], sys.stdin.read())))

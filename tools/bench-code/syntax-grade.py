"""Deterministic AST equality adaptation, not RepoQA's official similarity scorer."""
import ast
import json
import re
import sys
import textwrap

data = json.load(sys.stdin)
match = re.fullmatch(r"\s*```(?:python|py)?\s*\n([\s\S]*?)\n```\s*", data["answer"])
status = "invalid_format"
if match:
    try:
        tree = ast.parse(textwrap.dedent(match.group(1)))
        if len(tree.body) == 1 and isinstance(tree.body[0], (ast.FunctionDef, ast.AsyncFunctionDef)):
            reference = ast.parse(textwrap.dedent(data["gold"]["function"]))
            # Compare both trees with the same interpreter (FunctionDef fields differ across Python versions).
            status = "correct" if ast.dump(tree, include_attributes=False) == ast.dump(reference, include_attributes=False) else "incorrect"
    except (SyntaxError, ValueError, RecursionError):
        pass
print(json.dumps({"status": status}))

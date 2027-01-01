"""Validate, never execute, the small subset used by the replay."""
import ast
import sys

methods = {
    "memory": "note search read subjects replace forget",
    "schedule": "at list cancel cron",
    "outbox": "send channels status",
    "goals": "list get",
}
allowed = {f"{obj}.{name}" for obj, names in methods.items() for name in names.split()}
plain = {"print", "len", "str", "next", "enumerate", "list"}
tree = ast.parse(sys.stdin.read())
for node in ast.walk(tree):
    if not isinstance(node, (ast.Module, ast.Expr, ast.Assign, ast.Name, ast.Load, ast.Store,
                             ast.Constant, ast.Await, ast.Call, ast.Attribute, ast.keyword,
                             ast.List, ast.Tuple, ast.Dict, ast.Subscript, ast.If, ast.For,
                             ast.Compare, ast.Eq, ast.NotEq, ast.In, ast.NotIn, ast.ListComp,
                             ast.comprehension, ast.UnaryOp, ast.Not, ast.USub, ast.BoolOp,
                             ast.And, ast.Or, ast.JoinedStr, ast.FormattedValue)):
        sys.exit(1)
    if isinstance(node, ast.Name) and (node.id.startswith("_") or
            isinstance(node.ctx, ast.Store) and node.id in plain | methods.keys()):
        sys.exit(1)
    if isinstance(node, ast.Attribute) and (node.attr.startswith("_") or isinstance(node.ctx, ast.Store)):
        sys.exit(1)
    if isinstance(node, ast.Subscript) and isinstance(node.ctx, ast.Store):
        sys.exit(1)
    if isinstance(node, ast.Call):
        name = ast.unparse(node.func)
        if name not in plain | allowed:
            sys.exit(1)
        if name in allowed:
            print(name)

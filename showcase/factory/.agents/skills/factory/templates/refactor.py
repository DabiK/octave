"""Transformer une valeur sans changer son comportement observable."""
from copy import deepcopy
from observe import observe


@observe(kind="step", name="Transformer une copie")
def _transform(value, transform):
    return transform(deepcopy(value))


@observe(kind="validation", name="Comparer les comportements")
def _verify(before, after, invariant):
    if not invariant(before, after):
        raise ValueError("Comportement modifié")


@observe(kind="workflow", name="Refactorisation")
def refactor(value, transform, invariant):
    """Appliquer transform sur une copie puis vérifier invariant(avant, après)."""
    updated = _transform(value, transform)
    _verify(value, updated, invariant)
    return updated


if __name__ == "__main__":
    print(refactor([2, 1, 2], sorted, lambda a, b: sorted(a) == b))

"""Évaluer des critères indépendants sans court-circuiter les refus."""
from observe import observe


@observe(kind="validation", name="Vérifier un critère")
def _test(value, check):
    return bool(check(value))


@observe(kind="workflow", name="Revue par critères")
def review(value, checks):
    """Associer à chaque nom de contrôle le verdict du prédicat correspondant."""
    return {name: _test(value, check) for name, check in checks.items()}


if __name__ == "__main__":
    print(review("alpha", {"non vide": bool, "minuscules": str.islower}))

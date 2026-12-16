"""Reproduire un défaut et valider chaque proposition de correction."""
from observe import observe


@observe(kind="validation", name="Reproduire le défaut")
def _accepted(value, check):
    return bool(check(value))


@observe(kind="step", name="Proposer une correction")
def _candidate(value, propose, attempt):
    return propose(value, attempt)


@observe(kind="workflow", name="Correction contrôlée")
def repair(value, check, propose, *, attempts=2):
    """Renvoyer le premier candidat valide. Une proposition reçoit la valeur et le rang à partir de 1."""
    if type(attempts) is not int or attempts < 0:
        raise ValueError("Nombre de tentatives invalide")
    if _accepted(value, check):
        return value
    for attempt in range(1, attempts + 1):
        value = _candidate(value, propose, attempt)
        if _accepted(value, check):
            return value
    raise ValueError("Aucune proposition valide")


if __name__ == "__main__":
    print(repair(" CI ", lambda s: s == "ci", lambda s, n: s.strip() if n == 1 else s.lower()))

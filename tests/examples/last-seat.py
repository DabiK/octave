"""Simulation déterministe de trois acheteurs pour une seule place de concert."""
from itertools import combinations


def schedules():
    # Chaque octet désigne l'acheteur qui effectue sa prochaine étape.
    slots = range(15)
    for first in combinations(slots, 5):
        remaining = sorted(set(slots).difference(first))
        base = bytearray([2]) * 15
        for i in first:
            base[i] = 0
        for second in combinations(remaining, 5):
            row = base.copy()
            for i in second:
                row[i] = 1
            yield row


def replay(order, policy):
    available = True
    steps = [0, 0, 0]
    seen = [False] * 3
    authorized = [False] * 3
    eligible = [False] * 3
    reserved = [False] * 3
    tickets = 0
    for buyer in order:
        steps[buyer] += 1
        step = steps[buyer]
        if step == 1:  # Consulter la disponibilité
            seen[buyer] = available
        elif step == 2:  # Autoriser le paiement si la place était libre
            authorized[buyer] = seen[buyer]
        elif step == 3:  # Valider la demande, avec ou sans nouvelle lecture
            eligible[buyer] = authorized[buyer] and (policy != "recheck" or available)
        elif step == 4:  # Réserver, avec ou sans vérification atomique
            if eligible[buyer] and (policy != "atomic" or available):
                available = False
                reserved[buyer] = True
        elif reserved[buyer]:  # Émettre le billet
            tickets += 1
    return tickets


def evaluate(policy):
    assert policy in ("baseline", "recheck", "atomic")
    counts = [0, 0, 0, 0]
    for i in range(0, len(orders), 15):
        counts[replay(orders[i:i + 15], policy)] += 1
    return {"runs": sum(counts), "unsold": counts[0], "oversold": counts[2] + counts[3]}


# Un seul bloc de 15 octets par scénario, copiable avec les fonctions du REPL.
orders = b"".join(schedules())
baseline = evaluate("baseline")
print(baseline)

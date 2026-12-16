"""Exemple local de traitement de commandes."""
from observe import observe


@observe(kind="step", name="Sélection des commandes payées")
def select_paid(orders):
    return [order for order in orders if order["paid"]]


@observe(kind="step", name="Calcul du montant")
def total(orders):
    return sum(order["cents"] for order in orders)


@observe(kind="validation", name="Contrôle du total")
def verify(amount):
    if amount < 0:
        raise ValueError("Total négatif")
    return amount


@observe(kind="workflow", name="Bilan des commandes")
def report(orders):
    return verify(total(select_paid(orders)))

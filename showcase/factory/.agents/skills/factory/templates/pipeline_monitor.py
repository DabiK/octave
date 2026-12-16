"""Traiter un flux de mesures, à raison d'une alerte par incident."""
from observe import observe


@observe(kind="step", name="Traiter l’incident")
def _alert(sample, on_failure):
    return on_failure(sample)


@observe(kind="workflow", name="Surveillance des incidents")
def monitor(samples, on_failure, *, threshold=1, is_green=bool):
    """Déclencher au seuil d'échecs consécutifs puis réarmer au premier succès."""
    if type(threshold) is not int or threshold < 1:
        raise ValueError("Seuil entier strictement positif requis")
    streak = 0
    alerts = []
    for sample in samples:
        streak = 0 if is_green(sample) else streak + 1
        if streak == threshold:
            alerts.append(_alert(sample, on_failure))
    return alerts


if __name__ == "__main__":
    print(monitor([True, False, False, True, False], lambda _: "Incident"))

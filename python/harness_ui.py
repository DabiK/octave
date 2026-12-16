"""Widgets : surfaces HTML que l'agent compose dans l'interface web."""
import asyncio
from rlm import host_request, host_request_sync
from rlm.repl import current_cell_id
from harness_wait import wait_request

_SDK = """Kit JavaScript du widget (objet global octave) :
- octave.data : dernière donnée poussée par Python ; octave.on('data', d => ...) rappelée à chaque w.update(d), et tout de suite si une donnée existe.
- octave.subscribe(sujet, v => ...) : état du harnais, poussé à chaque changement. Rend une fonction de désabonnement.
    'session'   {title, activity: 'idle'|'turn'|'closed', model, effort, gauge: {tokens, window, percent} | null}
    'agents'    [{id, name, parentId, kind: 'main'|'spawn'|'fork', status: 'running'|'done'|'error'|'cancelled', model, objective, cells, resultStatus, durationMs}]
    'cells'     [{number, agentId, status: 'running'|'ok'|'error'|'interrupted', label, startedAt, endedAt}] (50 dernières, sans sortie)
    'workflows' {runs: [{id, name, origin, status, started, steps: [{id, name, status, depth, started, ended}]}]}
    'lots'      {lots: [{board, id, version, owner, state, title}], spaces: [{name, version}]}
- octave.emit(nom, valeur) : événement vers ton Python (valeur JSON, 16 Kio au plus) ; lis-le avec await w.next_event().
- octave.draft(texte) : propose un texte dans la zone de saisie ; la personne l'envoie elle-même.
- octave.theme et variables CSS --bg --panel --raised --line --text --muted --faint --green --red --amber --sans --mono (clair ou sombre).
Le widget est isolé : aucun réseau, aucune bibliothèque externe, aucun stockage. Écris du HTML, du SVG, du CSS et du JS autonomes.
Sa hauteur suit son contenu. Il peut être remonté à tout moment : tire tout son état de octave.data et des abonnements."""


class Widget:
    """Poignée d'un widget affiché. print(w) donne l'aide-mémoire."""

    def __init__(self, info):
        self.id = info["id"]
        self.title = info["title"]

    def __reduce__(self):
        raise TypeError("Widget local à cette session, non transférable")

    def __repr__(self):
        return (f"Widget(id={self.id!r}, title={self.title!r}) : await w.update(data), await w.next_event(timeout=None), "
                "w.events(), await w.pin(True), await w.close()")

    async def update(self, data):
        """Remplacer la donnée du widget ; son JS la reçoit par octave.on('data'). Rend la version."""
        return await host_request("ui.update", {"id": self.id, "data": data})

    async def next_event(self, timeout=None):
        """Prochain événement octave.emit : {'name', 'value', 'at'}. Avec timeout en secondes, None à expiration."""
        if timeout is None:
            return await wait_request("ui.wait", {"id": self.id})
        try:
            return await asyncio.wait_for(wait_request("ui.wait", {"id": self.id}), timeout)
        except TimeoutError:
            return None

    async def wait(self):
        """Pour wait_any : même effet que next_event() sans délai."""
        return await self.next_event()

    def events(self):
        """Vider la file des événements reçus, sans attendre : liste de {'name', 'value', 'at'}."""
        result = host_request_sync("ui.read", {"id": self.id})
        if result.get("dropped"):
            print(f"[widget {self.id} : {result['dropped']} événements anciens perdus]")
        return result["events"]

    async def pin(self, on=True):
        """Épingler le widget à côté du fil (ou le désépingler avec False)."""
        return await host_request("ui.pin", {"id": self.id, "on": bool(on)})

    async def close(self):
        """Retirer le widget de l'interface."""
        return await host_request("ui.close", {"id": self.id})


class UI:
    """Widgets dans l'interface web. print(ui) donne l'aide-mémoire, help(ui.show) le kit JavaScript."""

    def __repr__(self):
        return ("ui : w = await ui.show(html, title='…', data={…}, pin=False) affiche un widget HTML isolé dans le fil ; "
                "await w.update(data), await w.next_event(), w.events(), await w.pin(), await w.close(), await ui.list(). "
                "help(ui.show) décrit le kit JavaScript octave.")

    async def show(self, html, title="Widget", data=None, pin=False):
        return Widget(await host_request("ui.show", {"html": html, "title": title, "data": data, "pin": bool(pin), "cell": current_cell_id()}))

    show.__doc__ = ("Afficher un widget : html est un fragment (div, svg, style, script) rendu dans une iframe isolée, "
                    "sous la cellule courante. data (JSON) est sa donnée initiale. Rend une poignée Widget.\n\n" + _SDK)

    async def list(self):
        """Widgets ouverts : id, title, pinned, version, cellId, pending (événements non lus)."""
        return await host_request("ui.list", {})


ui = UI()

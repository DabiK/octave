"""Widgets : surfaces HTML que l'agent compose dans l'interface web."""
import asyncio
import collections
import contextvars
import gc
import inspect
import json
import re
import traceback
import weakref
from rlm import host_request, host_request_sync
from rlm.repl import DEFAULT_SNAPSHOT_MAX_VARIABLE_BYTES, current_cell_id, detached_context
from harness_wait import wait_request

_SDK = """Kit JavaScript du widget (objet global octave) :
- octave.data : dernière donnée poussée par Python ; octave.on('data', d => ...) rappelée à chaque w.update(d), et tout de suite si une donnée existe.
- octave.subscribe(sujet, v => ...) : état du harnais, poussé à chaque changement (16 abonnements au plus). Rend une fonction de désabonnement.
    'session'   {title, activity: 'idle'|'turn'|'closed', model, effort, gauge: {tokens, window, percent} | null}
    'agents'    [{id, name, parentId, kind: 'main'|'spawn'|'fork', status: 'running'|'done'|'error'|'cancelled', model, objective, cells, resultStatus, durationMs}]
    'cells'     [{number, agentId, status: 'running'|'ok'|'error'|'interrupted', label, startedAt, endedAt}] (50 dernières, sans sortie)
    'workflows' {runs: [{id, name, origin, status, started, steps: [{id, name, status, depth, started, ended}]}]}
    'lots'      {lots: [{board, id, version, owner, state, title}], spaces: [{name, version}]}
- octave.emit(nom, valeur) : événement vers ton Python (valeur JSON, 16 Kio au plus). Un gestionnaire w.on(nom, f) y répond
  aussitôt, même après la fin de ton tour et sans toi (garde-le court : un calcul long passe par await asyncio.to_thread) ;
  sinon lis-le avec await w.next_event() pendant ta cellule, ou il t'est annoncé à ton prochain tour. Ce tour attend le
  message suivant de la personne, sauf pour un nom de réveil (ui.show(…, wake=['nom']) ou w.wake_on('nom')) : un clic ou
  une touche dans le widget t'ouvre alors un tour sans elle, au plus un toutes les 10 s, et un emit sur minuterie jamais.
- octave.draft(texte) : propose un texte dans la zone de saisie, seulement juste après un clic ou une touche dans le widget
  (un toutes les 2 s) ; il remplit une zone vide, sinon la personne choisit de le reprendre, et l'envoie elle-même.
- octave.flow(élément | sélecteur, spec) : dessine un schéma de flux pas à pas (même spec que ui.flow) ; rend {step, steps, goTo(n), next(), prev(), update(spec), status(id, 'running'|'done'|'error'|None), pulse(from, to, label)}.
- octave.theme et variables CSS --bg --panel --raised --line --text --muted --faint --green --red --amber --sans --mono (clair ou sombre),
  plus les couleurs --o-blue --o-violet --o-teal --o-orange --o-yellow --o-slate --o-green --o-red.
- Styles prêts, aux couleurs de l'interface : button, .o-card, .o-row, .o-stack, .o-muted, .o-tag, .o-dot (.ok .err .run),
  .o-bar > i (style="--v: 0.4"), .o-table.
Le widget est isolé : aucun réseau, aucune bibliothèque externe, aucun stockage. Écris du HTML, du SVG, du CSS et du JS autonomes.
Sa hauteur suit son contenu. Il peut être remonté à tout moment : tire tout son état de octave.data et des abonnements."""


_NAME = re.compile(r"^\S(?:.{0,62}\S)?$")


def _wake_names(wake):
    """Noms de réveil de ui.show, contrôlés avant l'envoi."""
    if wake is None:
        return []
    if isinstance(wake, str) or not all(isinstance(name, str) and _NAME.match(name) for name in wake):
        raise ValueError("wake : liste de noms d'événement de 1 à 64 caractères, par exemple wake=['analyser']")
    return sorted(set(wake))
_ERRORS_KEPT = 20
# Positionné par harness_fork.snapshot_for_resume : seule la copie de reprise accepte de réduire une poignée.
_resume_copy = False
# Mode « sans gestionnaires » pour la seconde copie d'un nom qui ne se copiait pas avec ses gestionnaires.
_resume_no_handlers = False
# True pendant la vérification préalable d'un gestionnaire : une poignée imbriquée se réduit sans rien vérifier.
_verifying = False
# Nombre d'appels à Widget.__reduce__ depuis le début de la copie (pour décider d'une seconde copie).
_reductions = 0
# Dictionnaire vivant des objets des noms déjà sauvés pendant la copie de reprise : la vérification les saute.
_resume_shared = set()
# Octets écrits dans le puits de vérification pendant la dernière copie de reprise (exposé aux tests).
_verified_bytes = 0
_VERIFY_MAX_BYTES = DEFAULT_SNAPSHOT_MAX_VARIABLE_BYTES
# Marge sous le plafond par variable pour la somme des gestionnaires gardés d'une poignée.
_VERIFY_BUDGET = _VERIFY_MAX_BYTES - 64 * 1024
# Références faibles aux poignées revenues d'une copie de reprise, à réarmer par rearm() après le bootstrap du kernel.
_rearmed_pending = []


class _VerifyLimitExceeded(Exception):
    pass


class _VerifySink:
    """Puits de vérification : compte les octets sans les garder, et refuse au-delà de sa limite."""

    def __init__(self):
        self.written = 0
        self.limit = _VERIFY_BUDGET

    def write(self, b):
        global _verified_bytes
        size = len(b)
        self.written += size
        _verified_bytes += size
        if self.written > self.limit:
            raise _VerifyLimitExceeded()
        return size


def _revive(cls, widget_id, title, flow=None):
    """Recrée une poignée sans requête à l'hôte ni écoute active ; l'état vient de __setstate__."""
    handle = cls.__new__(cls)
    Widget.__init__(handle, {"id": widget_id, "title": title})
    if flow is not None:
        spec, step, step_rev, status = flow
        handle._spec = spec
        handle._step = step
        handle._step_rev = step_rev
        handle._status = dict(status)
    _rearmed_pending.append(weakref.ref(handle))
    return handle


def rearm():
    """Réinstalle les écoutes des poignées revenues d'une copie de reprise ; imprime le compte rendu JSON."""
    gc.collect()
    pending = []
    for ref in _rearmed_pending:
        handle = ref()
        if handle is not None:
            pending.append(handle)
    _rearmed_pending.clear()
    rearmed, dead, dropped = [], [], {}
    dead_handlers = {}
    dropped_reasons = {}
    armed = set()
    for handle in pending:
        if getattr(handle, "_dropped_handlers", None):
            dropped.setdefault(handle.id, []).extend(handle._dropped_handlers)
            reason = getattr(handle, "_dropped_reason", None)
            if reason:
                dropped_reasons[handle.id] = reason
        if not handle._handlers:
            continue
        if handle.id in armed:
            # Une seule écoute par widget : les autres poignées du même id gardent leurs gestionnaires sans écoute.
            continue
        armed.add(handle.id)
        try:
            host_request_sync("ui.listen", {"id": handle.id, "names": list(handle._handlers)})
        except Exception:  # noqa: BLE001 - refus de l'hôte : poignée déclarée morte, sans lever
            dead_handlers.setdefault(handle.id, []).extend(handle._handlers)
            handle._handlers = {}
            handle._listener = None
            dead.append(handle.id)
            continue
        loop = asyncio.get_running_loop()
        handle._listener = loop.create_task(handle._listen(), context=detached_context())
        rearmed.append(handle.id)
    report = {"rearmed": rearmed, "dead": dead, "dropped": dropped}
    if dead_handlers:
        report["deadHandlers"] = dead_handlers
    if dropped_reasons:
        report["droppedReasons"] = dropped_reasons
    print(json.dumps(report))
    return report


class Widget:
    """Poignée d'un widget affiché. print(w) donne l'aide-mémoire."""

    def __init__(self, info):
        self.id = info["id"]
        self.title = info["title"]
        self._handlers = {}
        self._wake = set(info.get("wake") or ())
        self._listener = None
        self._errors = collections.deque(maxlen=_ERRORS_KEPT)
        self._dropped_handlers = []
        self._dropped_reason = None

    def __reduce__(self):
        global _verifying, _reductions
        if not _resume_copy:
            raise TypeError("Widget local à cette session, non transférable")
        _reductions += 1
        flow = None
        if isinstance(self, FlowWidget):
            flow = (self._spec, self._step, self._step_rev, self._status)
        if _resume_no_handlers:
            state = {"handlers": {}, "dropped": list(self._handlers), "wake": sorted(self._wake)}
            if self._handlers:
                state["droppedReason"] = "gestionnaire non sauvegardé : la variable ne se copiait pas avec ses gestionnaires"
            return (_revive, (type(self), self.id, self.title, flow), state)
        if _verifying:
            # Pendant la vérification d'un gestionnaire, une poignée atteinte par cycle se réduit sans rien vérifier.
            return (_revive, (type(self), self.id, self.title, None), None)
        kept, dropped = {}, []
        try:
            import dill
        except Exception:  # noqa: BLE001 - sans dill, aucun gestionnaire ne se copie
            dill = None
        if dill is None:
            dropped = list(self._handlers)
        else:
            sink = _VerifySink()

            class SharedPickler(dill.Pickler):
                def __init__(self, *args, **kwargs):
                    super().__init__(*args, **kwargs)
                    self.current_handler = None

                def persistent_id(self, obj):
                    if obj is not self.current_handler and id(obj) in _resume_shared:
                        return ("resume_shared", id(obj))
                    return None

            pickler = SharedPickler(sink, protocol=5, recurse=False)
            _verifying = True
            used = 0
            try:
                for name, handler in self._handlers.items():
                    sink.written = 0
                    sink.limit = max(0, _VERIFY_BUDGET - used)
                    pickler.current_handler = handler
                    memo_before = pickler.memo.copy()
                    try:
                        pickler.dump(handler)
                    except Exception:  # noqa: BLE001 - non copiable ou trop gros : seul son nom est gardé
                        pickler.memo = memo_before
                        # Pile de fin de réduction de dill laissée ouverte par l'échec : elle fausserait les suivants.
                        getattr(pickler, "_postproc", {}).clear()
                        dropped.append(name)
                    else:
                        if sink.written > _VERIFY_BUDGET - used:
                            pickler.memo = memo_before
                            dropped.append(name)
                        else:
                            kept[name] = handler
                            used += sink.written
            finally:
                _verifying = False
        return (_revive, (type(self), self.id, self.title, flow),
                {"handlers": kept, "dropped": dropped, "wake": sorted(self._wake)})

    def __setstate__(self, state):
        if state is not None:
            self._handlers = dict(state.get("handlers") or {})
            self._dropped_handlers = list(state.get("dropped") or [])
            self._dropped_reason = state.get("droppedReason")
            self._wake = set(state.get("wake") or ())

    def __repr__(self):
        return (f"Widget(id={self.id!r}, title={self.title!r}) : @w.on('nom') def f(e): … répond seul, même après ton tour ; "
                "w.wake_on('nom') demande le réveil si le moteur le prend en charge ; "
                "await w.update(data), await w.next_event(timeout=None), w.events(), w.off(nom), w.wake_off(nom), w.errors(), await w.pin(True), await w.close()")

    def on(self, name, handler=None):
        """Répondre seul aux octave.emit(name, …) du widget : handler(e) reçoit {'name', 'value', 'at'}.

        Le gestionnaire tourne dans ce kernel, hors de toute cellule : il répond pendant ton tour, après sa fin et
        sans appel au modèle, tant que le widget reste ouvert. Fonction ou coroutine ; les événements passent un par un,
        dans l'ordre des clics. Il peut appeler w.update, decide, shared ou une autre poignée de widget ; user et team
        restent réservés au tour, et ses print ne s'affichent nulle part. Garde-le court : un calcul long bloque le
        kernel, fais-le dans await asyncio.to_thread(f, …). name='*' prend tout événement sans gestionnaire propre.
        Un nom pris ne passe plus par next_event() ni events(). Une exception n'arrête pas l'écoute : elle t'est annoncée
        au tour suivant et w.errors() garde sa trace. À la reprise, la poignée ne revient que si elle est dans une variable
        publique et ses gestionnaires sérialisables (fonctions du module ou méthodes d'objets copiables) ; sinon le widget
        revient sans eux et tu en es averti. Sans handler, s'emploie en décorateur : @w.on('analyser'). Rend handler.
        """
        if handler is None:
            return lambda function: self.on(name, function)
        if not isinstance(name, str) or not _NAME.match(name):
            raise ValueError("nom d'événement de 1 à 64 caractères requis, ou '*' pour tous")
        if not callable(handler):
            raise TypeError("handler : fonction ou coroutine requise")
        loop = asyncio.get_running_loop()
        handlers = {**self._handlers, name: handler}
        host_request_sync("ui.listen", {"id": self.id, "names": list(handlers)})
        self._handlers = handlers
        if self._listener is None or self._listener.done():
            # Contexte détaché : l'écoute n'appartient pas à la cellule qui l'installe, lui survit, et ses requêtes
            # ne meurent pas avec l'interruption d'une autre cellule.
            self._listener = loop.create_task(self._listen(), context=detached_context())
        return handler

    def off(self, name=None):
        """Retirer le gestionnaire de name, ou tous sans argument. Les événements qu'il n'a pas pris reviennent à w.events().
        Permis dans un gestionnaire : celui en cours finit son travail."""
        handlers = {} if name is None else {key: value for key, value in self._handlers.items() if key != name}
        host_request_sync("ui.listen", {"id": self.id, "names": list(handlers)})
        self._handlers = handlers
        listener = self._listener
        if not handlers and listener is not None and listener is not asyncio.current_task():
            self._listener = None
            listener.cancel()

    def wake_on(self, name):
        """Si le moteur prend en charge le réveil hors tour, te réveiller quand la personne déclenche octave.emit(name, …) d'un clic ou d'une touche dans le widget.

        Pour un clic qui a besoin de toi (le modèle) et qu'un gestionnaire w.on ne suffit pas à traiter. L'événement doit
        arriver hors de ton tour, sans gestionnaire ni cellule en attente : un tour s'ouvre alors, que le fil montre comme
        lancé par le widget, jamais comme un message de la personne ; son texte cite l'id du widget et le nombre
        d'événements, que tu lis par w.events(). Pendant ton tour, le clic est repris avant sa fin. Une rafale donne un seul
        tour, deux réveils sont séparés de 10 s au moins, et un emit sans geste (minuterie) ne réveille jamais : chaque réveil
        coûte un tour de modèle. name='*' : tout événement sans gestionnaire. Rend le widget.
        """
        if not isinstance(name, str) or not _NAME.match(name):
            raise ValueError("nom d'événement de 1 à 64 caractères requis, ou '*' pour tous")
        names = self._wake | {name}
        host_request_sync("ui.wake", {"id": self.id, "names": sorted(names)})
        self._wake = names
        return self

    def wake_off(self, name=None):
        """Ne plus te réveiller sur name, ou sur aucun nom sans argument : ses clics, même déjà reçus, attendent ton prochain
        tour. Rend le widget."""
        names = set() if name is None else self._wake - {name}
        host_request_sync("ui.wake", {"id": self.id, "names": sorted(names)})
        self._wake = names
        return self

    def errors(self):
        """Échecs récents des gestionnaires (20 au plus) : liste de {'name', 'at', 'error'}, error étant la trace."""
        return list(self._errors)

    async def _listen(self):
        me = asyncio.current_task()
        try:
            while self._handlers and self._listener is me:
                try:
                    event = await wait_request("ui.next", {"id": self.id})
                except asyncio.CancelledError:
                    raise
                except Exception:
                    # Widget fermé, gestionnaire retiré ou kernel en fin de vie : l'écoute s'arrête sans bruit. Si le widget
                    # vit encore, ses événements reviennent à l'agent au lieu d'attendre un gestionnaire qui ne lit plus.
                    if self._listener is me:
                        try:
                            host_request_sync("ui.listen", {"id": self.id, "names": []})
                        except (Exception, KeyboardInterrupt):
                            pass
                    return
                handler = self._handlers.get(event["name"]) or self._handlers.get("*")
                if handler is None:
                    continue
                try:
                    result = handler(event)
                    if inspect.isawaitable(result):
                        await result
                except asyncio.CancelledError:
                    if me.cancelling():
                        raise
                    self._fault(event, "CancelledError", "Gestionnaire interrompu.")
                except BaseException as error:  # noqa: BLE001 - un gestionnaire ne fait jamais tomber l'écoute ni le kernel
                    self._fault(event, type(error).__name__, "".join(traceback.format_exception(error)))
        finally:
            if self._listener is me:
                self._listener = None
            # L'hôte tient pour occupé un gestionnaire dont l'écoute a été arrêtée pendant qu'il tournait : il est fini.
            try:
                host_request_sync("ui.idle", {"id": self.id})
            except (Exception, KeyboardInterrupt):
                pass

    def _fault(self, event, kind, trace):
        self._errors.append({"name": event["name"], "at": event["at"], "error": trace[-8000:]})
        try:
            host_request_sync("ui.fault", {"id": self.id, "name": event["name"], "error": kind})
        except (Exception, KeyboardInterrupt):
            pass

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
        """Retirer le widget de l'interface ; ses gestionnaires s'arrêtent."""
        self._handlers = {}
        return await host_request("ui.close", {"id": self.id})


_FLOW_HTML = """<div id="flow"></div><script>
const flow = octave.flow("#flow", octave.data);
octave.on("data", d => flow.update(d));
</script>"""
_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]*$")
_STATES = ("running", "done", "error")

FLOW_SPEC = """Spec (format de flow-explainer ; at, icon et actions sont acceptés et ignorés) :
{'title': '…', 'direction': 'LR' | 'TB',
 'nodes': [{'id': 'api', 'label': 'API', 'sub': 'ligne 2', 'kind': 'client|service|block|store|queue|cache|agent|tool|person|document|gate|slab',
            'color': 'orange|blue|green|violet|red|teal|yellow|slate', 'detail': 'texte affiché au clic'}],
 'edges': [{'from': 'app', 'to': 'api', 'label': 'court', 'bidir': False}],      # id du lien : 'app->api'
 'steps': [{'title': '…', 'text': '**gras**, `code`, - listes',
            'show': ['app', 'api', 'app->api'] | 'all', 'hide': [...], 'highlight': [...], 'focus': [...],
            'flows': [{'from': 'app', 'to': 'api', 'label': 'GET /x', 'color': 'red', 'loop': True}]}]}
Ce qui est montré s'accumule d'une étape à l'autre ; highlight et flows ne valent que pour leur étape. Un lien n'apparaît
qu'avec ses deux blocs. Sans steps, tout est visible : pratique pour un état vivant piloté par w.status()."""


def check_flow(spec):
    """Problèmes d'une spec de schéma, en français ; liste vide si elle est dessinable."""
    if not isinstance(spec, dict):
        return ["la spec doit être un dict {'title', 'nodes', 'edges', 'steps'}"]
    problems, nodes, ids, ends = [], set(), set(), {}
    raw_nodes = spec.get("nodes")
    if not isinstance(raw_nodes, list) or not raw_nodes:
        return ["nodes : liste de blocs requise"]
    for i, node in enumerate(raw_nodes):
        node_id = node.get("id") if isinstance(node, dict) else None
        if not isinstance(node_id, str) or not _ID.match(node_id):
            problems.append(f"nodes[{i}] : id invalide {node_id!r} (lettres, chiffres, - _ .)")
        elif node_id in ids:
            problems.append(f"nodes[{i}] : id « {node_id} » en double")
        else:
            if not isinstance(node.get("label"), str) or not node["label"].strip():
                problems.append(f"nodes[{i}] « {node_id} » : label requis")
            nodes.add(node_id)
            ids.add(node_id)
    raw_edges = spec.get("edges") or []
    if not isinstance(raw_edges, list):
        problems.append("edges : liste attendue")
        raw_edges = []
    for i, edge in enumerate(raw_edges):
        start, end = (edge.get("from"), edge.get("to")) if isinstance(edge, dict) else (None, None)
        unknown = [repr(x) for x in (start, end) if not isinstance(x, str) or x not in nodes]
        if unknown:
            problems.append(f"edges[{i}] : bout inconnu {', '.join(unknown)}")
            continue
        if start == end:
            problems.append(f"edges[{i}] : un lien relie deux blocs différents")
            continue
        edge_id = edge.get("id") or f"{start}->{end}"
        if "id" in edge and (not isinstance(edge_id, str) or not _ID.match(edge_id)):
            problems.append(f"edges[{i}] : id invalide {edge.get('id')!r} (lettres, chiffres, - _ .)")
            continue
        if edge_id in ids:
            problems.append(f"edges[{i}] : id « {edge_id} » en double (donne un id au second lien)")
            continue
        ids.add(edge_id)
        ends[edge_id] = (start, end)
    steps = spec.get("steps")
    if steps is None:
        return problems
    if not isinstance(steps, list):
        return problems + ["steps : liste attendue"]
    visible = set()
    for i, step in enumerate(steps):
        if not isinstance(step, dict):
            problems.append(f"steps[{i}] : dict attendu")
            continue
        where = f"steps[{i}] « {str(step.get('title', ''))[:40]} »"

        def known(field, allow_all=False):
            value = step.get(field)
            if value is None or (allow_all and value == "all"):
                return value
            if not isinstance(value, list):
                problems.append(f"{where} : {field} doit être une liste d'ids")
                return []
            missing = [repr(x) if not isinstance(x, str) else x for x in value if not isinstance(x, str) or x not in ids]
            if missing:
                problems.append(f"{where} : {field} cite des ids inconnus : {', '.join(missing)}")
            return [x for x in value if isinstance(x, str) and x in ids]

        for item in known("hide") or []:
            visible.discard(item)
        shown = known("show", True)
        if shown == "all":
            visible |= ids
        elif shown:
            visible.update(shown)

        def on(item):
            return item in visible and all(end in visible for end in ends.get(item, ()))

        for item in shown if isinstance(shown, list) else []:
            if item in ends and not on(item):
                problems.append(f"{where} : le lien « {item} » ne peut pas apparaître ; montre d'abord ses deux blocs")
        known("focus", True)
        for item in known("highlight") or []:
            if not on(item):
                problems.append(f"{where} : highlight « {item} » n'est pas visible à cette étape")
        flows = step.get("flows") or []
        for flow in flows if isinstance(flows, list) else []:
            start, end = (flow.get("from"), flow.get("to")) if isinstance(flow, dict) else (None, None)
            for item in (start, end):
                if not isinstance(item, str) or item not in nodes:
                    problems.append(f"{where} : le paquet {start}→{end} cite un bloc inconnu « {item} »")
                elif item not in visible:
                    problems.append(f"{where} : le paquet {start}→{end} touche « {item} », pas visible à cette étape")
    return problems


class FlowWidget(Widget):
    """Poignée d'un schéma de flux : changer d'étape, marquer l'état d'un bloc, redessiner."""

    def __init__(self, info, spec):
        super().__init__(info)
        self._spec = {key: value for key, value in spec.items() if key not in ("step", "status", "stepRev")}
        self._step = spec.get("step")
        self._step_rev = 0
        self._status = dict(spec.get("status") or {})

    def __repr__(self):
        return (f"FlowWidget(id={self.id!r}, title={self.title!r}) : await w.goto(n), await w.status(id, 'running'|'done'|'error'|None), "
                "await w.redraw(spec), @w.on('nom') def f(e): …, await w.next_event(), await w.pin(True), await w.close()")

    def _data(self):
        # status part toujours, même vide, pour effacer la dernière marque ; stepRev ne change qu'à une demande d'étape,
        # pour qu'une marque ou une nouvelle spec ne ramène pas la personne à l'étape de l'agent.
        data = {**self._spec, "status": dict(self._status)}
        if self._step is not None:
            data["step"] = self._step
            data["stepRev"] = self._step_rev
        return data

    async def _send(self):
        return await Widget.update(self, self._data())

    async def update(self, data):
        """Fusionner : 'step' et 'status' pilotent le schéma, les autres clés complètent la spec (contrôlée)."""
        if not isinstance(data, dict):
            raise TypeError("FlowWidget.update attend un dict ; await w.redraw(spec) remplace tout le schéma")
        spec = {**self._spec, **{key: value for key, value in data.items() if key not in ("step", "status", "stepRev")}}
        problems = check_flow(spec)
        if problems:
            raise ValueError("Schéma refusé :\n- " + "\n- ".join(problems[:20]))
        self._spec = spec
        if "step" in data:
            self._step = None if data["step"] is None else int(data["step"])
            self._step_rev += 1
        if "status" in data:
            self._status = dict(data["status"] or {})
        return await self._send()

    async def goto(self, step):
        """Afficher l'étape n (à partir de 1) ; la personne peut toujours naviguer elle-même."""
        self._step = int(step)
        self._step_rev += 1
        return await self._send()

    async def status(self, node_id, state=None):
        """Marquer un bloc : 'running' (ambre, pulsé), 'done' (vert), 'error' (rouge) ; None efface."""
        if state is None:
            self._status.pop(node_id, None)
        elif state in _STATES:
            self._status[node_id] = state
        else:
            raise ValueError("état : 'running', 'done', 'error' ou None")
        return await self._send()

    async def redraw(self, spec):
        """Remplacer la spec (blocs, liens, étapes), après le même contrôle que ui.flow."""
        problems = check_flow(spec)
        if problems:
            raise ValueError("Schéma refusé :\n- " + "\n- ".join(problems[:20]))
        self._spec = {key: value for key, value in spec.items() if key not in ("step", "status", "stepRev")}
        return await self._send()


class UI:
    """Widgets dans l'interface web. print(ui) donne l'aide-mémoire, help(ui.show) le kit JavaScript."""

    _mode = None

    def _configure(self, mode):
        UI._mode = mode

    def __repr__(self):
        if self._mode is None:
            return "ui indisponible dans ce Python."
        if self._mode == "off":
            return "ui : affichage indisponible sans interface web. await ui.list(), await ui.close(id)."
        wake = ("ui.show(…, wake=['nom']) ou w.wake_on('nom') te réveille pour un tour quand la personne clique hors de ton tour. "
                if self._mode == "wake" else "wake= configurable, réveil hors tour indisponible. ")
        return ("ui : w = await ui.show(html, title='…', data={…}, pin=False) affiche un widget HTML isolé dans le fil ; "
                "@w.on('nom') def f(e): … répond seul à octave.emit, même après ton tour ; "
                + wake +
                "await w.update(data), await w.next_event(), w.events(), await w.pin(), await w.close(), await ui.list(), await ui.close(id). "
                "w = await ui.flow(spec) dessine un schéma de flux pas à pas sans HTML à écrire. "
                "help(ui.show) décrit le kit JavaScript octave, help(ui.flow) la spec du schéma.")

    async def show(self, html, title="Widget", data=None, pin=False, wake=None):
        return Widget(await host_request("ui.show", {"html": html, "title": title, "data": data, "pin": bool(pin), "cell": current_cell_id(),
                                                     "wake": _wake_names(wake)}))

    show.__doc__ = ("Interface web connectée requise. Afficher un widget : html est un fragment (div, svg, style, script) rendu dans une iframe isolée, "
                    "sous la cellule courante. data (JSON) est sa donnée initiale. wake : si le moteur le permet, noms qui te réveillent "
                    "pour un tour quand la personne clique hors de ton tour (voir w.wake_on) ; sans wake, aucun clic ne te "
                    "réveille. Rend une poignée Widget.\n\n" + _SDK)

    async def flow(self, spec, title=None, step=None, pin=False):
        problems = check_flow(spec)
        if problems:
            raise ValueError("Schéma refusé :\n- " + "\n- ".join(problems[:20]))
        data = {key: value for key, value in spec.items() if key != "stepRev"}
        if step is not None:
            data["step"] = int(step)
        if data.get("step") is not None:
            data["stepRev"] = 0  # même clé que les données suivantes : une marque d'état ne passe pas pour une demande d'étape
        info = await host_request("ui.show", {"html": _FLOW_HTML, "title": title or spec.get("title") or "Schéma", "data": data,
                                              "pin": bool(pin), "cell": current_cell_id()})
        return FlowWidget(info, data)

    flow.__doc__ = ("Interface web connectée requise. Afficher un schéma de flux pas à pas, aux couleurs de l'interface, sous la cellule courante : blocs, liens, "
                    "paquets qui circulent, texte de chaque étape, navigation ‹ ›. La spec est contrôlée avant l'envoi : "
                    "une erreur cite l'étape et les ids en cause. Rend une poignée FlowWidget (goto, status, redraw).\n\n" + FLOW_SPEC)

    async def list(self):
        """Widgets ouverts : id, title, pinned, version, cellId, pending (événements non lus), handlers (noms pris par w.on),
        wake (noms qui te réveillent)."""
        return await host_request("ui.list", {})

    async def close(self, widget_id):
        """Fermer un widget par son id (voir ui.list()), même sans sa poignée."""
        return await host_request("ui.close", {"id": str(widget_id)})


ui = UI()

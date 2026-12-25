"""Widgets: HTML surfaces the agent creates in the web interface."""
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

_SDK = """Widget JavaScript SDK (global octave object):
- octave.data: latest data from Python. octave.on('data', d => ...) runs on every w.update(d) and immediately if data already exists.
- octave.subscribe(topic, v => ...): receive harness state on each change (up to 16 subscriptions). Returns an unsubscribe function.
    'session'   {title, activity: 'idle'|'turn'|'closed', model, effort, gauge: {tokens, window, percent} | null}
    'agents'    [{id, name, parentId, kind: 'main'|'spawn'|'fork', status: 'running'|'done'|'error'|'cancelled', model, objective, cells, resultStatus, durationMs}]
    'cells'     [{number, agentId, status: 'running'|'ok'|'error'|'interrupted', label, startedAt, endedAt}] (latest 50, no output)
    'workflows' {runs: [{id, name, origin, status, started, steps: [{id, name, status, depth, started, ended}]}]}
    'lots'      {lots: [{board, id, version, owner, state, title}], spaces: [{name, version}]}
- octave.emit(name, value): send an event to Python (JSON value, up to 16 KiB). A w.on(name, f) handler responds
  immediately, even after your turn ends, without calling the model. Keep it short and use await asyncio.to_thread for
  long computations. Otherwise read the event with await w.next_event() in your cell or receive a notice next turn.
  That turn waits for the next user message unless you register a wake event (ui.show(…, wake=['name']) or w.wake_on('name')).
  A click or keypress in the widget can then start a turn, at most once every 10 s. Timer events never wake you.
- octave.draft(text): suggest text in the composer immediately after a click or keypress in the widget (once every 2 s).
  This fills an empty composer. Otherwise the user chooses whether to use the draft. The user always sends it.
- octave.flow(element | selector, spec): draw a step-by-step flow diagram (same spec as ui.flow). Returns {step, steps, goTo(n), next(), prev(), update(spec), status(id, 'running'|'done'|'error'|null), pulse(from, to, label)}.
- octave.theme and CSS variables --bg --panel --raised --line --text --muted --faint --green --red --amber --sans --mono (light or dark),
  plus colors --o-blue --o-violet --o-teal --o-orange --o-yellow --o-slate --o-green --o-red.
- Built-in styles matching the interface: button, .o-card, .o-row, .o-stack, .o-muted, .o-tag, .o-dot (.ok .err .run),
  .o-bar > i (style="--v: 0.4"), .o-table.
Widgets are isolated, with no network, external libraries or storage. Write self-contained HTML, SVG, CSS and JS.
Height follows content. Widgets can remount at any time, so derive all state from octave.data and subscriptions."""


_NAME = re.compile(r"^\S(?:.{0,62}\S)?$")


def _wake_names(wake):
    """Validate wake event names before sending ui.show."""
    if wake is None:
        return []
    if isinstance(wake, str) or not all(isinstance(name, str) and _NAME.match(name) for name in wake):
        raise ValueError("wake must be a list of event names, each 1 to 64 characters long, e.g. wake=['analyze']")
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
    """Count bytes without storing them and reject writes above the limit."""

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
    """Recreate a handle without a host request or active listener. __setstate__ restores its state."""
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
    """Restore listeners for handles recovered from a snapshot and print the JSON report."""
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
    """Handle to a displayed widget. Use print(w) for a quick reference."""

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
            raise TypeError("This widget belongs to the current session and cannot be transferred")
        _reductions += 1
        flow = None
        if isinstance(self, FlowWidget):
            flow = (self._spec, self._step, self._step_rev, self._status)
        if _resume_no_handlers:
            state = {"handlers": {}, "dropped": list(self._handlers), "wake": sorted(self._wake)}
            if self._handlers:
                state["droppedReason"] = "handler was not saved because the variable could not be copied with its handlers"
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
        return (f"Widget(id={self.id!r}, title={self.title!r}): @w.on('name') def f(e): … responds automatically, even after your turn. "
                "w.wake_on('name') requests a wake-up if the engine supports it. "
                "await w.update(data), await w.next_event(timeout=None), w.events(), w.off(name), w.wake_off(name), w.errors(), await w.pin(True), await w.close()")

    def on(self, name, handler=None):
        """Respond automatically to octave.emit(name, …) from the widget. handler(e) receives {'name', 'value', 'at'}.

        The handler runs in this kernel outside any cell, during and after your turn, without a model call,
        while the widget is open. A function or coroutine handles one event at a time in click order.
        It can call w.update, decide, shared or another widget handle. user and team require an active turn,
        and print output from the handler is hidden. Keep it short. Long computations block the kernel,
        so use await asyncio.to_thread(f, …). name='*' catches events without a dedicated handler.
        Handled events bypass next_event() and events(). After an exception, the listener keeps running.
        You get a notice next turn and w.errors() stores the traceback. On resume, restoring a handle requires
        a public variable and serializable handlers (module functions or methods on copyable objects).
        Otherwise the widget returns without its handlers and you receive a warning.
        Omit handler to use this as a decorator: @w.on('analyze'). Returns handler.
        """
        if handler is None:
            return lambda function: self.on(name, function)
        if not isinstance(name, str) or not _NAME.match(name):
            raise ValueError("Expected an event name of 1 to 64 characters, or '*' for all events")
        if not callable(handler):
            raise TypeError("handler must be a function or coroutine")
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
        """Remove the handler for name or omit name to remove all handlers. Unhandled events return to w.events().
        You can call this inside a handler. The current handler finishes its work."""
        handlers = {} if name is None else {key: value for key, value in self._handlers.items() if key != name}
        host_request_sync("ui.listen", {"id": self.id, "names": list(handlers)})
        self._handlers = handlers
        listener = self._listener
        if not handlers and listener is not None and listener is not asyncio.current_task():
            self._listener = None
            listener.cancel()

    def wake_on(self, name):
        """If the engine supports wake-ups between turns, start a turn when the user triggers octave.emit(name, …) with a click or keypress in the widget.

        Use this for interactions that need the model beyond what a w.on handler can do. If the event arrives
        between turns with no handler or waiting cell, the thread shows a widget-initiated turn, never a user
        message. The turn includes the widget ID and event count. Read events with w.events().
        Clicks during a turn are picked up before it ends. A burst starts a single turn. Wake-ups are at least
        10 s apart. An emit without a user gesture (such as a timer) never wakes you. Each wake-up costs one
        model turn. name='*' covers every event without a handler. Returns the widget.
        """
        if not isinstance(name, str) or not _NAME.match(name):
            raise ValueError("Expected an event name of 1 to 64 characters, or '*' for all events")
        names = self._wake | {name}
        host_request_sync("ui.wake", {"id": self.id, "names": sorted(names)})
        self._wake = names
        return self

    def wake_off(self, name=None):
        """Disable wake-ups for name or omit name to disable them all. Matching clicks, including those already
        received, wait for your next turn. Returns the widget."""
        names = set() if name is None else self._wake - {name}
        host_request_sync("ui.wake", {"id": self.id, "names": sorted(names)})
        self._wake = names
        return self

    def errors(self):
        """Recent handler failures (up to 20) as a list of {'name', 'at', 'error'}. error contains the traceback."""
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
                    self._fault(event, "CancelledError", "Handler interrupted.")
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
        """Replace the widget data. Its JS receives it via octave.on('data'). Returns the version."""
        return await host_request("ui.update", {"id": self.id, "data": data})

    async def next_event(self, timeout=None):
        """Read the next octave.emit event as {'name', 'value', 'at'}. A timeout in seconds returns None on expiry."""
        try:
            async with asyncio.timeout(timeout):
                while (event := self._take()) is None:
                    await self._ready()
                return event
        except TimeoutError:
            return None

    async def _ready(self):
        # Attend qu'un événement soit en file, sans le prendre : une attente annulée ou perdante ne coûte rien.
        await wait_request("ui.wait", {"id": self.id})

    def _take(self):
        # L'événement en tête de file, ou None. Synchrone et suivi du seul return : aucune annulation asyncio ne le perd. Un Ctrl+C reçu pendant cet appel le peut.
        return host_request_sync("ui.take", {"id": self.id})

    async def wait(self):
        """For wait_any, equivalent to next_event() without a timeout."""
        return await self.next_event()

    def events(self):
        """Drain the event queue without waiting. Returns a list of {'name', 'value', 'at'}."""
        result = host_request_sync("ui.read", {"id": self.id})
        if result.get("dropped"):
            print(f"[widget {self.id}: {result['dropped']} older events dropped]")
        return result["events"]

    async def pin(self, on=True):
        """Pin the widget next to the thread or pass False to unpin it."""
        return await host_request("ui.pin", {"id": self.id, "on": bool(on)})

    async def close(self):
        """Remove the widget from the interface and stop its handlers."""
        self._handlers = {}
        return await host_request("ui.close", {"id": self.id})


_FLOW_HTML = """<div id="flow"></div><script>
const flow = octave.flow("#flow", octave.data);
octave.on("data", d => flow.update(d));
</script>"""
_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]*$")
_STATES = ("running", "done", "error")

FLOW_SPEC = """Spec (flow-explainer format, accepts and ignores at, icon and actions):
{'title': '…', 'direction': 'LR' | 'TB',
 'nodes': [{'id': 'app', 'label': 'App'},
           {'id': 'api', 'label': 'API', 'sub': 'line 2', 'kind': 'client|service|block|store|queue|cache|agent|tool|person|document|gate|slab',
            'color': 'orange|blue|green|violet|red|teal|yellow|slate', 'detail': 'text shown on click'}],
 'edges': [{'from': 'app', 'to': 'api', 'label': 'short', 'bidir': False}],      # edge ID: 'app->api'
 'steps': [{'title': '…', 'text': '**bold**, `code`, - lists',
            'show': ['app', 'api', 'app->api'] | 'all', 'hide': [...], 'highlight': [...], 'focus': [...],
            'flows': [{'from': 'app', 'to': 'api', 'label': 'GET /x', 'color': 'red', 'loop': True}]}]}
Visible elements accumulate across steps. Highlights and flows apply only to the current step. An edge appears
only when both its nodes are visible. Without steps, everything is visible, useful for live updates via w.status()."""


def check_flow(spec):
    """Return a list of diagram spec errors, empty if the diagram can be drawn."""
    if not isinstance(spec, dict):
        return ["spec must be a dict with keys {'title', 'nodes', 'edges', 'steps'}"]
    problems, nodes, ids, ends = [], set(), set(), {}
    raw_nodes = spec.get("nodes")
    if not isinstance(raw_nodes, list) or not raw_nodes:
        return ["nodes must be a nonempty list of nodes"]
    for i, node in enumerate(raw_nodes):
        node_id = node.get("id") if isinstance(node, dict) else None
        if not isinstance(node_id, str) or not _ID.match(node_id):
            problems.append(f"nodes[{i}]: invalid ID {node_id!r} (letters, digits, - _ .)")
        elif node_id in ids:
            problems.append(f"nodes[{i}]: duplicate ID '{node_id}'")
        else:
            if not isinstance(node.get("label"), str) or not node["label"].strip():
                problems.append(f"nodes[{i}] '{node_id}': label required")
            nodes.add(node_id)
            ids.add(node_id)
    raw_edges = spec.get("edges") or []
    if not isinstance(raw_edges, list):
        problems.append("edges must be a list")
        raw_edges = []
    for i, edge in enumerate(raw_edges):
        start, end = (edge.get("from"), edge.get("to")) if isinstance(edge, dict) else (None, None)
        unknown = [repr(x) for x in (start, end) if not isinstance(x, str) or x not in nodes]
        if unknown:
            problems.append(f"edges[{i}]: unknown endpoint {', '.join(unknown)}")
            continue
        if start == end:
            problems.append(f"edges[{i}]: an edge must connect two different nodes")
            continue
        edge_id = edge.get("id") or f"{start}->{end}"
        if "id" in edge and (not isinstance(edge_id, str) or not _ID.match(edge_id)):
            problems.append(f"edges[{i}]: invalid ID {edge.get('id')!r} (letters, digits, - _ .)")
            continue
        if edge_id in ids:
            problems.append(f"edges[{i}]: duplicate ID '{edge_id}' (assign a distinct ID to the second edge)")
            continue
        ids.add(edge_id)
        ends[edge_id] = (start, end)
    steps = spec.get("steps")
    if steps is None:
        return problems
    if not isinstance(steps, list):
        return problems + ["steps must be a list"]
    visible = set()
    for i, step in enumerate(steps):
        if not isinstance(step, dict):
            problems.append(f"steps[{i}]: expected a dict")
            continue
        where = f"steps[{i}] '{str(step.get('title', ''))[:40]}'"

        def known(field, allow_all=False):
            value = step.get(field)
            if value is None or (allow_all and value == "all"):
                return value
            if not isinstance(value, list):
                problems.append(f"{where}: {field} must be a list of IDs")
                return []
            missing = [repr(x) if not isinstance(x, str) else x for x in value if not isinstance(x, str) or x not in ids]
            if missing:
                problems.append(f"{where}: {field} references unknown IDs: {', '.join(missing)}")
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
                problems.append(f"{where}: cannot display edge '{item}' until both nodes are visible")
        known("focus", True)
        for item in known("highlight") or []:
            if not on(item):
                problems.append(f"{where}: highlight target '{item}' is not visible at this step")
        flows = step.get("flows") or []
        for flow in flows if isinstance(flows, list) else []:
            start, end = (flow.get("from"), flow.get("to")) if isinstance(flow, dict) else (None, None)
            for item in (start, end):
                if not isinstance(item, str) or item not in nodes:
                    problems.append(f"{where}: packet {start}→{end} references unknown node '{item}'")
                elif item not in visible:
                    problems.append(f"{where}: packet {start}→{end} reaches '{item}', which is not visible at this step")
    return problems


class FlowWidget(Widget):
    """Flow diagram handle. Change steps, set node status or redraw the diagram."""

    def __init__(self, info, spec):
        super().__init__(info)
        self._spec = {key: value for key, value in spec.items() if key not in ("step", "status", "stepRev")}
        self._step = spec.get("step")
        self._step_rev = 0
        self._status = dict(spec.get("status") or {})

    def __repr__(self):
        return (f"FlowWidget(id={self.id!r}, title={self.title!r}): await w.goto(n), await w.status(id, 'running'|'done'|'error'|None), "
                "await w.redraw(spec), @w.on('name') def f(e): …, await w.next_event(), await w.pin(True), await w.close()")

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
        """Merge updates. 'step' and 'status' control the diagram. Other keys extend the validated spec."""
        if not isinstance(data, dict):
            raise TypeError("FlowWidget.update expects a dict. Use await w.redraw(spec) to replace the entire diagram")
        spec = {**self._spec, **{key: value for key, value in data.items() if key not in ("step", "status", "stepRev")}}
        problems = check_flow(spec)
        if problems:
            raise ValueError("Invalid diagram:\n- " + "\n- ".join(problems[:20]))
        self._spec = spec
        if "step" in data:
            self._step = None if data["step"] is None else int(data["step"])
            self._step_rev += 1
        if "status" in data:
            self._status = dict(data["status"] or {})
        return await self._send()

    async def goto(self, step):
        """Show step n (starting at 1). Users can still navigate on their own."""
        self._step = int(step)
        self._step_rev += 1
        return await self._send()

    async def status(self, node_id, state=None):
        """Set node status to 'running' (pulsing amber), 'done' (green) or 'error' (red). None clears it."""
        if state is None:
            self._status.pop(node_id, None)
        elif state in _STATES:
            self._status[node_id] = state
        else:
            raise ValueError("status must be 'running', 'done', 'error' or None")
        return await self._send()

    async def redraw(self, spec):
        """Replace the spec (nodes, edges, steps) after the same validation as ui.flow."""
        problems = check_flow(spec)
        if problems:
            raise ValueError("Invalid diagram:\n- " + "\n- ".join(problems[:20]))
        self._spec = {key: value for key, value in spec.items() if key not in ("step", "status", "stepRev")}
        return await self._send()


class UI:
    """Web interface widgets. Use print(ui) for a quick reference and help(ui.show) for the JavaScript SDK."""

    _mode = None

    def _configure(self, mode):
        UI._mode = mode

    def __repr__(self):
        if self._mode is None:
            return "ui unavailable in this Python environment."
        if self._mode == "off":
            return "ui: display unavailable without the web interface. await ui.list(), await ui.close(id)."
        wake = ("ui.show(…, wake=['name']) or w.wake_on('name') starts a turn when the user clicks between turns. "
                if self._mode == "wake" else "wake= configurable, wake-ups between turns unavailable. ")
        return ("ui: w = await ui.show(html, title='…', data={…}, pin=False) displays an isolated HTML widget in the thread. "
                "@w.on('name') def f(e): … responds automatically to octave.emit, even after your turn. "
                + wake +
                "await w.update(data), await w.next_event(), w.events(), await w.pin(), await w.close(), await ui.list(), await ui.close(id). "
                "w = await ui.flow(spec) draws a step-by-step flow diagram without writing HTML. "
                "Use help(ui.show) for the octave JavaScript SDK and help(ui.flow) for the diagram spec.")

    async def show(self, html, title="Widget", data=None, pin=False, wake=None):
        return Widget(await host_request("ui.show", {"html": html, "title": title, "data": data, "pin": bool(pin), "cell": current_cell_id(),
                                                     "wake": _wake_names(wake)}))

    show.__doc__ = ("Requires a connected web interface. Display a widget. html is a fragment (div, svg, style, script) rendered in an isolated iframe "
                    "below the current cell. data (JSON) supplies the initial data. If supported by the engine, wake lists event names that start "
                    "a turn when the user clicks between turns (see w.wake_on). Without wake, clicks never start "
                    "a turn. Returns a Widget handle.\n\n" + _SDK)

    async def flow(self, spec, title=None, step=None, pin=False):
        problems = check_flow(spec)
        if problems:
            raise ValueError("Invalid diagram:\n- " + "\n- ".join(problems[:20]))
        data = {key: value for key, value in spec.items() if key != "stepRev"}
        if step is not None:
            data["step"] = int(step)
        if data.get("step") is not None:
            data["stepRev"] = 0  # même clé que les données suivantes : une marque d'état ne passe pas pour une demande d'étape
        info = await host_request("ui.show", {"html": _FLOW_HTML, "title": title or spec.get("title") or "Diagram", "data": data,
                                              "pin": bool(pin), "cell": current_cell_id()})
        return FlowWidget(info, data)

    flow.__doc__ = ("Requires a connected web interface. Display a step-by-step flow diagram matching the interface theme below the current cell, with nodes, "
                    "edges, moving packets, step text and ‹ › navigation. The spec is validated before sending. Errors "
                    "identify the step and IDs involved. Returns a FlowWidget handle (goto, status, redraw).\n\n" + FLOW_SPEC)

    async def list(self):
        """Open widgets: id, title, pinned, version, cellId, pending (unread events), handlers (names handled by w.on),
        wake (names that start a turn)."""
        return await host_request("ui.list", {})

    async def close(self, widget_id):
        """Close a widget by ID (see ui.list()), even without its handle."""
        return await host_request("ui.close", {"id": str(widget_id)})


ui = UI()

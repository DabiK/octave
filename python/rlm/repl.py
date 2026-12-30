"""Minimal CPython REPL runtime speaking newline-delimited JSON over stdio.

Entry point: ``python -m rlm.repl``. The protocol is documented in repl.md
next to this file. Cells execute with top-level await in one persistent
``__main__`` namespace on a single asyncio event loop.
"""

from __future__ import annotations

import _thread
import ast
import asyncio
import codecs
import contextvars
import ctypes
import functools
import inspect
import io
import json
import linecache
import os
import pickle
import platform
import select
import signal
import subprocess
import sys
import threading
import time
import traceback
import types
import uuid
import weakref
from collections.abc import Awaitable, Callable
from typing import Any

from . import file_guard
from .bash import _kill_live_handles, _rehydrate_persistent_shells

PROTOCOL_VERSION = 3

DEFAULT_SNAPSHOT_MAX_BYTES = 256 * 1024 * 1024
DEFAULT_SNAPSHOT_MAX_VARIABLE_BYTES = 16 * 1024 * 1024

# Each record holds a JSON list of names and the dill pickle of those names together.
_SNAPSHOT_MAGIC = b"OCTAVE-KERNEL-SNAPSHOT-V3\n"

# Stream writes must fit one protocol frame: the host buffers whole lines
# before its per-execution truncation, and raw fd writes already arrive as
# 64 KiB pump chunks.
_STREAM_FRAME_TEXT_CAP = 64 * 1024
# The host truncates results at a smaller per-execution maxChars, so this only
# bounds a pathological repr or exception text in transit.
_RESULT_TEXT_CAP = 1_048_576
_RESULT_TRUNCATION_MARKER = f"\n[... result truncated at {_RESULT_TEXT_CAP} characters ...]"
# Oversized display and host_request payloads fail the cell instead of wedging host memory.
_PAYLOAD_CAP = 16 * 1024 * 1024

# Names the session bootstrap re-creates on every start; never snapshotted.
_ALWAYS_SKIP = {"rlm", "mcp", "bash", "asyncio", "In", "Out", "get_ipython", "exit", "quit", "open"}

_protocol_fd: int = -1
# The host's stderr before _setup_fds captures fd 2: the only channel that can
# report a dropped protocol frame without feeding it back into the protocol.
_host_stderr_fd: int = -1
_write_lock = threading.Lock()
_loop: asyncio.AbstractEventLoop | None = None
_serve_task: asyncio.Task[Any] | None = None


class _CellExecution:
    def __init__(self) -> None:
        self.finished = asyncio.Event()
        self.owner: asyncio.Task[Any] | None = None


# Asyncio tasks copy cell context at creation, so detached tasks retain their
# output attribution and completion barrier. Threads start with a fresh context.
_current_cell: contextvars.ContextVar[str | None] = contextvars.ContextVar("_current_cell", default=None)
_current_cell_execution: contextvars.ContextVar[_CellExecution | None] = contextvars.ContextVar(
    "_current_cell_execution", default=None
)
# Work that belongs to the kernel, not to a cell (a widget's handler): its host
# requests say so, and the host binds them to the kernel's lifetime instead of
# the cell that happens to run when they arrive.
_detached: contextvars.ContextVar[bool] = contextvars.ContextVar("_detached", default=False)


def detached_context() -> contextvars.Context:
    """A fresh context for a task that outlives any cell: no cell id, no
    completion barrier, and host requests marked detached."""
    context = contextvars.Context()
    context.run(_detached.set, True)
    return context


def _host_data(data: dict[str, Any]) -> dict[str, Any]:
    return {**data, "detached": True} if _detached.get() else data
# Running cell body tasks by request id. A backgrounded cell keeps its entry
# while a newer cell runs beside it; both share the loop at await points.
_active: dict[str, asyncio.Task[Any]] = {}
_interrupted: set[str] = set()
_cell_counter = 0
_pending_host: dict[str, "asyncio.Future[dict[str, Any]]"] = {}
# Synchronous host requests by id: [reply-ready event, reply]. The reader
# thread fills them directly, so a blocked loop thread is no obstacle.
_pending_host_sync: dict[str, list[Any]] = {}
_host_sync_closed = False
# Set on the loop thread once stdin hits EOF or a shutdown request arrives; no
# host reply can arrive after that, so waiting (and future) host_request calls fail.
_host_closed = False

# Interrupt bookkeeping shared between the reader thread and the loop thread.
_interrupt_lock = threading.Lock()
_inflight: set[str] = set()
_pending_interrupts: dict[str, Any] = {"ids": set(), "any": False}
# Requests whose interrupt the SIGINT handler delivers. A set, not one slot:
# the host stops every running cell at once, and SIGINTs sent before the
# handler runs coalesce into one handler call.
_sigint_targets: set[str] = set()
_finishing_rid: str | None = None
_handoff_interrupted: set[str] = set()
# Execute handlers run as tasks so a new cell can start while a backgrounded
# one waits at an await point; shutdown cancels the set.
_cell_tasks: "set[asyncio.Task[None]]" = set()
# The request behind each running cell's `<cell-N>` code file: names the cell
# that holds the kernel in a KernelBusy refusal.
_cell_files: dict[str, str] = {}
# How long a new cell waits for a running cell's synchronous code to reach
# an await point before the kernel refuses it.
_SYNC_CELL_ADMISSION_WAIT_S = 5.0
_KERNEL_BUSY_SYNC_CELL = (
    "cell '{holder}' is running blocking code and holds the kernel, so this cell did not run. "
    'Run await repl.wait("{holder}") on its own before retrying this cell.'
)
_KERNEL_BUSY_UNKNOWN_CELL = (
    "a backgrounded cell is running blocking code and holds the kernel, so this cell did not run. "
    "Wait for it to finish or reach an await point before retrying this cell."
)


def _send(event: dict[str, Any]) -> None:
    """Write one protocol frame; the locked single write keeps frames atomic.

    The frame is atomic against the interrupt path too: SIGINT is blocked on
    the main thread for the write, so an abort signal that
    arrives meanwhile stays pending and lands after the last byte. Without
    that mask, a KeyboardInterrupt raised inside the write loop leaves a
    partial frame on the wire, and the next frame's bytes complete a corrupt
    line that the host answers by replacing the kernel. The interrupt path
    targets the main thread, so other threads need no mask; platforms without
    `pthread_sigmask` (Windows) park the Python SIGINT handler across the
    write and re-deliver any deferred interrupt once the frame finishes.
    """
    data = (json.dumps(event, separators=(",", ":")) + "\n").encode()
    on_main = threading.current_thread() is threading.main_thread()
    mask_sigint = on_main and hasattr(signal, "pthread_sigmask")
    defer_sigint = (
        on_main
        and not mask_sigint
        and hasattr(signal, "signal")
        and hasattr(signal, "SIGINT")
    )
    deferred = False
    deferred_frame: types.FrameType | None = None
    previous_handler: Any = None
    with _write_lock:
        view = memoryview(data)
        previous_mask = (
            signal.pthread_sigmask(signal.SIG_BLOCK, {signal.SIGINT}) if mask_sigint else None
        )
        if defer_sigint:

            def _defer_sigint(signum: int, frame: types.FrameType | None) -> None:
                nonlocal deferred, deferred_frame
                deferred = True
                deferred_frame = frame

            previous_handler = signal.signal(signal.SIGINT, _defer_sigint)
        try:
            while view:
                view = view[os.write(_protocol_fd, view) :]
        except OSError as err:
            try:
                os.write(_host_stderr_fd, f"rlm.repl: dropped protocol frame: {err}\n".encode())
            except OSError:
                pass
        finally:
            if previous_mask is not None:
                signal.pthread_sigmask(signal.SIG_SETMASK, previous_mask)
            if defer_sigint and previous_handler is not None:
                signal.signal(signal.SIGINT, previous_handler)
    if deferred:
        if callable(previous_handler):
            previous_handler(signal.SIGINT, deferred_frame)
        elif previous_handler is not getattr(signal, "SIG_IGN", None):
            _thread.interrupt_main()


def _check_payload(event: str, data: dict[str, Any]) -> None:
    """Fail the calling cell when a `data` payload would not fit one protocol frame.

    Strict-dumps validation: default allow_nan=True would let NaN/Infinity
    serialize as non-JSON text and tear the host's protocol framing (a
    non-serializable value raises TypeError here before any bytes are
    written, so NaN is the only corruption vector). The encoded length
    enforces the frame cap; _send re-serializes.
    """
    if len(json.dumps(data, allow_nan=False)) > _PAYLOAD_CAP:
        raise ValueError(f"{event} payload exceeds the {_PAYLOAD_CAP}-character frame cap")


def emit(data: dict[str, Any]) -> None:
    """Ship one display event carrying a dict of MIME type -> JSON payload.

    Thread-safe; the event is tagged with the cell running at call time.
    """
    if not isinstance(data, dict) or not data or not all(isinstance(k, str) for k in data):
        raise TypeError("emit() requires a non-empty dict keyed by MIME type strings")
    _check_payload("display", data)
    _send({"event": "display", "id": _current_cell.get(), "data": data})


def is_active() -> bool:
    """True when this process serves the repl protocol (not merely imported)."""
    return _protocol_fd >= 0


def current_cell_id() -> str | None:
    """The id of the cell whose code (or a task it started) is running here."""
    return _current_cell.get()


def current_cell_completion_context() -> tuple[asyncio.Event, asyncio.Task[Any] | None] | None:
    """Return the calling cell's completion barrier and owning execution task."""
    execution = _current_cell_execution.get()
    if execution is None:
        return None
    return execution.finished, execution.owner


def active_cell_task() -> asyncio.Task[Any] | None:
    """A live cell body task, the newest when cells run side by side, or None
    between cells (global state, not the cell contextvar — detached tasks keep
    stale context copies)."""
    with _interrupt_lock:
        tasks = list(_active.values())
    return next((task for task in reversed(tasks) if not task.done()), None)


def _loop_cell_files() -> list[str]:
    """The `<cell-N>` code files on the loop thread's stack, innermost first.

    A cell waiting at an await point has no frame on the main thread's
    stack; a cell running synchronous code (or blocked in a sync call) does.
    Read from the reader thread, so the answer is a snapshot.
    """
    files: list[str] = []
    frame = sys._current_frames().get(threading.main_thread().ident)  # noqa: SLF001
    while frame is not None:
        if frame.f_code.co_filename.startswith("<cell-"):
            files.append(frame.f_code.co_filename)
        frame = frame.f_back
    return files


def _beside_sync_cell() -> bool:
    """Whether a cell is running and the loop thread is inside cell code."""
    with _interrupt_lock:
        if not _active:
            return False
    return bool(_loop_cell_files())


def _kernel_busy_message() -> str:
    """The refusal naming the cell whose code holds the loop thread.

    The outermost running cell's frame names it: inner frames can belong to
    functions defined by earlier cells, finished or still running.
    """
    files = _loop_cell_files()
    with _interrupt_lock:
        holders = [_cell_files[name] for name in files if name in _cell_files]
    if not holders:
        return _KERNEL_BUSY_UNKNOWN_CELL
    return _KERNEL_BUSY_SYNC_CELL.format(holder=holders[-1])


def _admit_concurrent(req: dict[str, Any], queue: asyncio.Queue[dict[str, Any]], ns: dict[str, Any]) -> None:
    """The one guard on concurrent cells, on its own thread.

    A self-contained wait uses the host bridge directly. Other cells need
    the loop to reach an await point or finish its current cell. Wait a bounded
    time for it, then refuse instead of queueing behind code that may never
    yield. An interrupt for the waiting cell ends the wait at once.
    """
    assert _loop is not None
    rid = req["id"]
    if "repl" in req["code"] and "wait" in req["code"]:
        try:
            plan = getattr(sys.modules.get("harness_repl"), "direct_wait", None)
            wait = plan(req["code"], ns) if plan is not None else None
        except Exception:
            # If the facade was modified, let Python handle the call normally.
            wait = None
        if wait is not None:
            _run_direct_wait(rid, wait)
            return
    deadline = time.monotonic() + _SYNC_CELL_ADMISSION_WAIT_S
    while _beside_sync_cell():
        with _interrupt_lock:
            interrupted = rid in _pending_interrupts["ids"]
        if interrupted or time.monotonic() >= deadline:
            _finish_request(rid)
            if interrupted:
                _send({"event": "error", "id": rid, "ename": "KeyboardInterrupt", "evalue": "", "traceback": ["KeyboardInterrupt\n"]})
            else:
                _send({"event": "error", "id": rid, "ename": "KernelBusy", "evalue": _kernel_busy_message(), "traceback": []})
            _send({"event": "done", "id": rid, "status": "error"})
            return
        time.sleep(0.02)
    _post_to_loop(queue.put_nowait, req)


async def host_request(data: dict[str, Any]) -> dict[str, Any]:
    """Send one typed request to the host and await its raw reply dict."""
    if _loop is None:
        raise RuntimeError("repl runtime is not serving")
    if _host_closed:
        raise RuntimeError("host connection closed; host_request cannot be answered")
    data = _host_data(data)
    _check_payload("host_request", data)
    rid = uuid.uuid4().hex
    future: asyncio.Future[dict[str, Any]] = _loop.create_future()
    _pending_host[rid] = future
    try:
        _send({"event": "host_request", "id": rid, "owner": current_cell_id(), "data": data})
        return await future
    finally:
        _pending_host.pop(rid, None)


def host_request_sync(data: dict[str, Any]) -> dict[str, Any]:
    """Send one typed request to the host and block until its raw reply.

    For synchronous APIs (a harness write in a cell): the reader thread
    resolves the reply without the event loop, so blocking the loop thread
    here cannot deadlock."""
    if _loop is None:
        raise RuntimeError("repl runtime is not serving")
    if _host_closed:
        raise RuntimeError("host connection closed; host_request cannot be answered")
    data = _host_data(data)
    _check_payload("host_request", data)
    rid = uuid.uuid4().hex
    slot: list[Any] = [threading.Event(), None]
    _pending_host_sync[rid] = slot
    try:
        if _host_sync_closed:
            raise RuntimeError("host connection closed; host_request cannot be answered")
        _send({"event": "host_request", "id": rid, "owner": current_cell_id(), "data": data})
        slot[0].wait()
        return slot[1]
    finally:
        _pending_host_sync.pop(rid, None)


def _fail_pending_sync_host_requests() -> None:
    """Reader-thread half of teardown for synchronous waiters: no reply can
    arrive anymore, and their thread may be the loop thread itself."""
    global _host_sync_closed
    _host_sync_closed = True
    for slot in list(_pending_host_sync.values()):
        if slot[0].is_set():
            continue  # its reply already arrived
        slot[1] = {"status": "error", "error": "host connection closed; host_request cannot be answered"}
        slot[0].set()


def _fail_pending_host_requests() -> None:
    """Loop-thread half of teardown: no host reply can arrive anymore, so every
    awaiting cell must unblock or the queued shutdown would never be served."""
    global _host_closed
    _host_closed = True
    for future in _pending_host.values():
        if not future.done():
            future.set_exception(RuntimeError("host connection closed; host_request cannot be answered"))


def teardown_started() -> bool:
    """Whether the kernel's shutdown teardown already began: an explicit
    shutdown request or a host EOF, both of which set the flag BEFORE any
    pending host request is failed (the loop thread's teardown half), so a
    transport failure that arrives after it is host loss, not a business
    verdict. The flag is set only on the kernel's real shutdown path, never
    by an exception handler."""
    return _host_closed


def _post_to_loop(callback: Callable[..., Any], *args: Any) -> None:
    """Hand work from another thread to the loop. main() closes the loop as its
    last step, while the reader thread may still see a late frame or the host's
    EOF: nothing is left to run it, and nothing to report."""
    assert _loop is not None
    try:
        _loop.call_soon_threadsafe(callback, *args)
    except RuntimeError:
        if not _loop.is_closed():
            raise


def _resolve_host_reply(rid: str, data: dict[str, Any]) -> None:
    """Reader-thread half of the host bridge; late/unknown replies are dropped."""
    assert _loop is not None
    slot = _pending_host_sync.get(rid)
    if slot is not None:
        slot[1] = data
        slot[0].set()
        return

    def deliver() -> None:
        future = _pending_host.get(rid)
        if future is not None and not future.done():
            future.set_result(data)

    _post_to_loop(deliver)


class _Pump:
    """Reads one captured-output pipe and ships its bytes as stream events."""

    def __init__(self, read_fd: int, write_fd: int, stream: str) -> None:
        self._read_fd = read_fd
        # Private write end: a cell closing/reclaiming fd 1/2 cannot hijack drain tokens.
        self._token_fd = os.dup(write_fd)
        self._stream = stream
        self._decoder = codecs.getincrementaldecoder("utf-8")("replace")
        self._lock = threading.Lock()
        self._watch: tuple[bytes, threading.Event] | None = None
        self._buf = b""
        self._thread = threading.Thread(target=self._run, daemon=True)
        self._thread.start()

    def drain(self) -> None:
        """Block until every byte written to the fd so far has been shipped."""
        token = b"\xff<drain:" + uuid.uuid4().hex.encode() + b">\xff"
        seen = threading.Event()
        with self._lock:
            self._watch = (token, seen)
        try:
            os.write(self._token_fd, token)
            # Backstop only: a dead pump (read end closed under it) can never set seen.
            while not seen.wait(0.1):
                if not self._thread.is_alive():
                    return
        except OSError:
            return
        finally:
            with self._lock:
                self._watch = None

    def _run(self) -> None:
        while True:
            try:
                chunk = os.read(self._read_fd, 65536)
            except OSError:
                break
            if not chunk:
                break
            self._feed(chunk)

    def _feed(self, chunk: bytes) -> None:
        data = self._buf + chunk
        self._buf = b""
        with self._lock:
            watch = self._watch
        if watch is None:
            self._emit(data)
            return
        token, seen = watch
        while True:
            i = data.find(token)
            if i == -1:
                break
            self._emit(data[:i])
            self._finish_decode()
            seen.set()
            data = data[i + len(token) :]
        # Hold back a tail that could be the start of a token split across reads.
        hold = 0
        for k in range(min(len(data), len(token) - 1), 0, -1):
            if data.endswith(token[:k]):
                hold = k
                break
        if hold:
            self._buf = data[len(data) - hold :]
            data = data[: len(data) - hold]
        self._emit(data)

    def _emit(self, data: bytes) -> None:
        if not data:
            return
        text = self._decoder.decode(data)
        if text:
            # Raw fd bytes have no provable owner (os.write, C extensions,
            # subprocesses, threads from earlier cells): never credit a cell.
            _send({"event": self._stream, "id": None, "text": text})

    def _finish_decode(self) -> None:
        text = self._decoder.decode(b"", final=True)
        self._decoder = codecs.getincrementaldecoder("utf-8")("replace")
        if text:
            _send({"event": self._stream, "id": None, "text": text})


class _TaggedBuffer(io.RawIOBase):
    """Binary proxy for _TaggedWriter.buffer: bytes go to the raw fd channel.

    Byte ownership cannot be proven at this layer, so buffer writes ride the
    captured pipe and surface as id:null stream events (drained before done
    like any other raw fd write).
    """

    def __init__(self, fallback_fd: int) -> None:
        self._fallback_fd = fallback_fd

    def write(self, data: Any) -> int:
        # memoryview (unlike bytes()) rejects int, matching a real buffer's TypeError.
        view = memoryview(data).cast("B")
        total = len(view)
        # Pipe writes can be short for payloads above the pipe capacity.
        while view:
            view = view[os.write(self._fallback_fd, view) :]
        return total

    def flush(self) -> None:
        pass

    def fileno(self) -> int:
        return self._fallback_fd

    def writable(self) -> bool:
        return True


class _TaggedWriter(io.TextIOBase):
    """sys.stdout/sys.stderr replacement tagging writes with the writer's cell id.

    Python-level writes carry write-time provenance from the _current_cell
    contextvar (asyncio tasks inherit the spawning cell's id; user threads see
    None) and ship straight to the protocol, bypassing the fd pipe. fileno()
    and .buffer expose the captured pipe so subprocesses, C-level writers, and
    sys.stdout.buffer.write() keep working through the raw channel
    (null-attributed).
    """

    def __init__(self, stream: str, fallback_fd: int) -> None:
        self._stream = stream
        self._fallback_fd = fallback_fd
        # Keeps one write()'s frames contiguous under concurrent writers.
        self._frame_lock = threading.Lock()
        self._buffer = _TaggedBuffer(fallback_fd)

    def write(self, text: str) -> int:
        if not isinstance(text, str):
            raise TypeError(f"write() argument must be str, not {type(text).__name__}")
        if text:
            cell_id = _current_cell.get()
            with self._frame_lock:
                for start in range(0, len(text), _STREAM_FRAME_TEXT_CAP):
                    _send(
                        {
                            "event": self._stream,
                            "id": cell_id,
                            "text": text[start : start + _STREAM_FRAME_TEXT_CAP],
                        }
                    )
        return len(text)

    def flush(self) -> None:
        pass

    def fileno(self) -> int:
        return self._fallback_fd

    def writable(self) -> bool:
        return True

    @property
    def buffer(self) -> _TaggedBuffer:
        return self._buffer

    @property
    def encoding(self) -> str:
        return "utf-8"

    @property
    def errors(self) -> str:
        return "replace"


def _consume_task_exception(task: asyncio.Task[Any]) -> None:
    """Retrieve a killed task's exception so no never-retrieved noise is logged."""
    if not task.cancelled():
        task.exception()


def _sigint_handler(signum: int, frame: types.FrameType | None) -> None:
    # Handler runs in the main (loop) thread: current_task is whose step the signal interrupted.
    running = asyncio.current_task(_loop) if _loop is not None else None
    raise_now = False
    # No lock (the main thread may hold it): the lookup by target id drops a
    # SIGINT delayed past its request's finish, so it cannot hit a later cell.
    for target in tuple(_sigint_targets):
        task = _active.get(target)
        if task is None or task.done():
            if task is not None:
                # Handoff: the task is done but _run_guarded's finally has not run
                # yet, so the main thread may be inside loop internals where raising
                # would kill the serve loop. Record it; the finishing phase consumes it.
                _handoff_interrupted.add(target)
            elif target == _finishing_rid:
                # Post-run repr/drain is synchronous main-thread work: raise into it.
                raise_now = True
            continue
        _interrupted.add(target)
        if running is task:
            # The active request's own step (sync bytecode or an EINTR-woken syscall): raise into it.
            raise_now = True
            continue
        # Loop idle in select() or another task mid-step: cancel the active task (same thread, safe).
        task.cancel()
        if (
            running is not None
            and running is not _serve_task
            and running not in _cell_tasks
            and running not in _active.values()
        ):
            # A background task blocked in sync code occupies the only thread and would keep the
            # cancel from ever running: raise into it to unwind its step; it dies with the KI.
            # Another cell's body is never such a task: the cancel runs when that cell yields.
            running.add_done_callback(_consume_task_exception)
            raise_now = True
    if raise_now:
        raise KeyboardInterrupt


def _request_interrupt(target: str | None) -> None:
    """Deliver an interrupt now, or park it for the request it targets.

    Runs on the reader thread. Without a target id the interrupt applies to
    the newest running request, else to the next queued one; with a target id
    it applies to that request only. A request finishing its post-run repr/drain
    is still interrupted (never parked: parking would hit the NEXT request).
    Interrupts for finished or unknown requests are dropped.
    """
    with _interrupt_lock:
        rid = next(reversed(_active), None) if target is None else target
        task = _active.get(rid) if rid is not None else None
        if task is not None:
            # Active, or in the done-task handoff before _run_guarded's finally:
            # either way the rid still owns the interrupt (parking here would
            # leak it onto the next request); the handler decides delivery.
            _sigint_targets.add(rid)
        elif _finishing_rid is not None and (target is None or target == _finishing_rid):
            _sigint_targets.add(_finishing_rid)
        elif target is not None:
            if target in _inflight:
                _pending_interrupts["ids"].add(target)
            return
        elif _inflight:
            _pending_interrupts["any"] = True
            return
        else:
            return
    # SIGINT must land on the main thread, where cells execute. POSIX sends it
    # via signal.pthread_kill; Windows lacks pthread_kill, so _thread.interrupt_main
    # trips the same main-thread _sigint_handler (breaking pure-Python sync cells,
    # Windows time.sleep, and the finishing repr/drain while preserving
    # _sigint_targets revalidation).
    if hasattr(signal, "pthread_kill"):
        signal.pthread_kill(threading.main_thread().ident, signal.SIGINT)
    else:
        _thread.interrupt_main()
    if _loop is not None:
        # Wake the selector so a cancel scheduled by the handler runs promptly.
        _post_to_loop(lambda: None)


def _consume_pending_interrupt(rid: str) -> bool:
    """Check-and-clear any interrupt parked for this request."""
    pending = _pending_interrupts["any"] or rid in _pending_interrupts["ids"]
    _pending_interrupts["any"] = False
    _pending_interrupts["ids"].discard(rid)
    return pending


def _consume_handoff_interrupt(rid: str) -> bool:
    """Check-and-clear an interrupt that landed in the done-task handoff."""
    with _interrupt_lock:
        pending = rid in _handoff_interrupted
        _handoff_interrupted.discard(rid)
        return pending


def _finish_locked(rid: str) -> None:
    """Drop a finished request; a parked untargeted interrupt survives while others are inflight."""
    global _finishing_rid
    if _finishing_rid == rid:
        _finishing_rid = None
    # An unconsumed handoff interrupt dies with its request (state requests
    # have no cancellable post-run work); it must never hit the next request.
    _handoff_interrupted.discard(rid)
    _interrupted.discard(rid)
    # The target dies with its request: a later request reusing this id must
    # not match a stale target when a delayed/external SIGINT arrives.
    _sigint_targets.discard(rid)
    _inflight.discard(rid)
    _pending_interrupts["ids"].discard(rid)
    if not _inflight:
        _pending_interrupts["any"] = False


def _finish_request(rid: str) -> None:
    with _interrupt_lock:
        _finish_locked(rid)


_RUNTIME_FILE = __file__


def _cell_stack(stack: traceback.StackSummary) -> traceback.StackSummary | None:
    """Frames from the first cell frame on, minus runtime-internal frames.

    Returns None when no cell frame exists (e.g. a compile-time SyntaxError).
    """
    start = next((i for i, f in enumerate(stack) if f.filename.startswith("<cell-")), None)
    if start is None:
        return None
    return traceback.StackSummary.from_list([f for f in stack[start:] if f.filename != _RUNTIME_FILE])


def _safe_str(exc: BaseException) -> str:
    try:
        return str(exc)
    except BaseException:  # noqa: BLE001 - a broken __str__ must not kill the runtime
        return "<exception str() failed>"


def _cap_text(text: str) -> str:
    if len(text) > _RESULT_TEXT_CAP:
        return text[:_RESULT_TEXT_CAP] + _RESULT_TRUNCATION_MARKER
    return text


def _cap_traceback_lines(lines: list[str]) -> list[str]:
    """Bound the aggregate, not just each entry: an exception chain can carry
    thousands of entries, and per-entry caps alone would still let one error
    event exceed the host's protocol line limit. Keep the newest entries — the
    outermost exception carries the actionable failure — and lead with a
    truncation marker."""
    total = sum(len(line) for line in lines)
    if total <= _RESULT_TEXT_CAP:
        return lines
    kept: list[str] = []
    remaining = _RESULT_TEXT_CAP
    for line in reversed(lines):
        if len(line) > remaining:
            if not kept:
                # Never drop the newest entry: it names the raised exception.
                kept.append(line)
            break
        kept.append(line)
        remaining -= len(line)
    kept.reverse()
    kept.insert(
        0,
        f"[... traceback truncated: kept the newest {len(kept)} of {len(lines)} entries "
        f"to fit {_RESULT_TEXT_CAP} characters ...]\n",
    )
    return kept


def _error_event(cell_id: str, exc: BaseException) -> dict[str, Any]:
    # No cell frame (e.g. SyntaxError): exception-only keeps filename, source, and caret.
    te = traceback.TracebackException.from_exception(exc)
    stack = _cell_stack(te.stack)
    if stack is None:
        lines = traceback.format_exception_only(type(exc), exc)
    else:
        te.stack = stack
        lines = list(te.format())
    return {
        "event": "error",
        "id": cell_id,
        "ename": type(exc).__name__,
        "evalue": _cap_text(_safe_str(exc)),
        "traceback": _cap_traceback_lines([_cap_text(line) for line in lines]),
    }


def _interrupt_event(cell_id: str, exc: BaseException) -> dict[str, Any]:
    """Report a cancelled await-suspended cell as a KeyboardInterrupt."""
    stack = _cell_stack(traceback.extract_tb(exc.__traceback__))
    lines = []
    if stack:
        lines = ["Traceback (most recent call last):\n"]
        lines.extend(stack.format())
    lines.append("KeyboardInterrupt\n")
    return {"event": "error", "id": cell_id, "ename": "KeyboardInterrupt", "evalue": "", "traceback": lines}


def _compile_cell(code: str, filename: str) -> tuple[list[types.CodeType], bool]:
    """Compile a cell; a trailing expression compiles separately in eval mode."""
    linecache.cache[filename] = (len(code), None, code.splitlines(keepends=True), filename)
    tree = ast.parse(code, filename)
    trailing: ast.Expression | None = None
    if tree.body and isinstance(tree.body[-1], ast.Expr):
        trailing = ast.Expression(tree.body.pop().value)
    flags = ast.PyCF_ALLOW_TOP_LEVEL_AWAIT
    codes: list[types.CodeType] = []
    if tree.body:
        codes.append(compile(tree, filename, "exec", flags=flags, dont_inherit=True))
    if trailing is not None:
        codes.append(compile(trailing, filename, "eval", flags=flags, dont_inherit=True))
    return codes, trailing is not None


async def _run_codes(codes: list[types.CodeType], ns: dict[str, Any]) -> Any:
    value: Any = None
    for code_obj in codes:
        value = eval(code_obj, ns)  # noqa: S307 - executing the model's cell is the runtime's job
        if code_obj.co_flags & inspect.CO_COROUTINE:
            value = await value
    return value


class WaitInterrupted(BaseException):
    """End the waiting cell on steering, even across ordinary except Exception handlers."""


async def _run_guarded(task: asyncio.Task[Any], rid: str) -> tuple[str, Any, dict[str, Any] | None]:
    """Await a request task; returns (status, value, error event or None)."""
    with _interrupt_lock:
        _interrupted.discard(rid)
        _active[rid] = task
        if _consume_pending_interrupt(rid):
            # Interrupt parked before activation: cancel before the first step.
            _interrupted.add(rid)
            task.cancel()
    try:
        value = await task
        return "ok", value, None
    except WaitInterrupted:
        return "wait_interrupted", None, None
    except asyncio.CancelledError as exc:
        if rid in _interrupted:
            return "error", None, _interrupt_event(rid, exc)
        return "error", None, _error_event(rid, exc)
    except BaseException as exc:  # noqa: BLE001 - every cell failure becomes an error event
        return "error", None, _error_event(rid, exc)
    finally:
        with _interrupt_lock:
            global _finishing_rid
            # The rid stays inflight and interrupt-targetable through the
            # post-run repr/drain; the handler closes the window via _finish_request.
            # Set before clearing _active: the lock-free handler must always see
            # the rid in one of the two slots, never a torn in-between state.
            _finishing_rid = rid
            _active.pop(rid, None)


async def _handle_execute(req: dict[str, Any], ns: dict[str, Any]) -> None:
    global _cell_counter
    # The runtime's OWN bootstrap execute runs with the file guard suppressed.
    runtime_bootstrap = bool(req.get("runtime_bootstrap"))
    cell_id = req["id"]
    _cell_counter += 1
    filename = f"<cell-{_cell_counter}>"
    with _interrupt_lock:
        _cell_files[filename] = cell_id
    execution = _CellExecution()
    cell_token = _current_cell.set(cell_id)
    execution_token = _current_cell_execution.set(execution)
    suppress_token = file_guard.enter_suppress() if runtime_bootstrap else None
    try:
        codes, has_trailing = _compile_cell(req["code"], filename)
        assert _loop is not None
        task = _loop.create_task(_run_codes(codes, ns))
        execution.owner = task
        status, value, error = await _run_guarded(task, cell_id)
        result_text: str | None = None
        try:
            if _consume_handoff_interrupt(cell_id) and status == "ok":
                # SIGINT landed between the task's completion and the finishing
                # phase: it targeted this request, so cancel its remaining work.
                status, error = "error", _error_event(cell_id, KeyboardInterrupt())
            if status == "ok" and has_trailing and value is not None:
                try:
                    ns["_"] = value
                    result_text = repr(value)
                except BaseException as exc:  # noqa: BLE001 - a broken __repr__ is a cell error
                    status, error = "error", _error_event(cell_id, exc)
            if result_text is not None:
                result_text = _cap_text(result_text)
            _drain_output()
        finally:
            # Close the interrupt window before the protocol sends so a
            # handler-raised KeyboardInterrupt can never tear a frame mid-_send.
            _finish_request(cell_id)
        if result_text is not None:
            _send({"event": "result", "id": cell_id, "text": result_text})
        if error is not None:
            _send(error)
        _send({"event": "done", "id": cell_id, "status": status})
    finally:
        if suppress_token is not None:
            file_guard.exit_suppress(suppress_token)
        execution.owner = None
        execution.finished.set()
        with _interrupt_lock:
            del _cell_files[filename]
        _current_cell_execution.reset(execution_token)
        _current_cell.reset(cell_token)


def _drain_output() -> None:
    # Per-stream, and ValueError too: a cell may close sys.stdout/sys.stderr, and
    # flushing a closed file raises ValueError, or rebind them to a flush-less
    # object (AttributeError); neither may kill the serve loop nor skip flushing
    # the other stream.
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.flush()
        except (OSError, ValueError, AttributeError):
            pass
    _pump_out.drain()
    _pump_err.drain()


class _SnapshotSizeLimitExceeded(Exception):
    pass


class _NotPlainData(Exception):
    pass


class _CappedWriter:
    def __init__(self, sink: Any, limit: int) -> None:
        self._sink = sink
        self._limit = limit
        self.written = 0

    def write(self, chunk: Any) -> int:
        size = len(chunk)
        if self.written + size > self._limit:
            raise _SnapshotSizeLimitExceeded()
        self._sink.write(chunk)
        self.written += size
        return size


_ATOMS = (int, float, complex, str, bytes, bool, type(None), type(Ellipsis), type(NotImplemented))
# Compared by identity: a metaclass may redefine __eq__, even to raise.
_ATOM_IDS = frozenset(map(id, _ATOMS))
# Plain data: a pickle made only of these loads wherever Python runs.
_PLAIN_IDS = _ATOM_IDS | frozenset(map(id, (dict, list, set, frozenset, tuple, bytearray)))


# Classes of the standard library whose objects rebuild from plain data, without code of the user.
# A closed list: an object of another class may raise when it loads, such as an exception whose
# __init__ wants other arguments than those it keeps.
_VALUE_CLASSES = frozenset({
    "datetime.date", "datetime.datetime", "datetime.time", "datetime.timedelta", "datetime.timezone",
    "decimal.Decimal", "fractions.Fraction", "uuid.UUID", "re.Pattern",
    "pathlib.PurePosixPath", "pathlib.PosixPath", "pathlib.PureWindowsPath", "pathlib.WindowsPath",
    "collections.OrderedDict", "collections.Counter", "collections.deque",
})


def _loads_anywhere(obj: Any, kind: type) -> bool:
    """Plain data, an object of a class of _VALUE_CLASSES, or a class, function or module of the
    standard library written by name: loading it runs no code of the user and cannot raise."""
    if id(kind) in _PLAIN_IDS:
        return True
    try:
        if isinstance(obj, types.ModuleType):
            return obj.__name__.partition(".")[0] in sys.stdlib_module_names
        if isinstance(obj, (type, types.FunctionType, types.BuiltinFunctionType)):
            return obj.__module__.partition(".")[0] in sys.stdlib_module_names and _written_in_place(obj)
        return f"{kind.__module__}.{kind.__qualname__}" in _VALUE_CLASSES and _written_in_place(kind)
    except Exception:  # noqa: BLE001 - e.g. a dead weakref.proxy: it may fail to load
        return False


def _written_in_place(obj: Any) -> bool:
    """Objects every pickle writes for itself: atoms, tuples of atoms, modules, and the classes and
    functions found by name. Two names never share them, so one never depends on the other's load."""
    kind = type(obj)
    if id(kind) in _ATOM_IDS:
        return True
    try:
        if kind is tuple:
            return all(id(type(item)) in _ATOM_IDS for item in obj)
        if isinstance(obj, types.ModuleType):
            return True
        if kind is types.BuiltinFunctionType:
            return isinstance(obj.__self__, types.ModuleType)
        if isinstance(obj, type) or kind is types.FunctionType:
            # dill writes by name only what it finds by name: a nested function is copied.
            found: Any = sys.modules.get(obj.__module__) if obj.__module__ != "__main__" else None
            for part in obj.__qualname__.split("."):
                found = getattr(found, part, None)
            return found is obj
        return False
    except Exception:  # noqa: BLE001 - e.g. a dead weakref.proxy: share it, never inspect it again
        return False


def _read_snapshot_records(fh: Any, max_bytes: int, max_variable_bytes: int) -> list[tuple[Any, bytes]]:
    """Framing damage is a corrupt snapshot: a restore error, never a partial namespace.
    Length fields are bounds-checked before their reads, so a corrupt header cannot force a huge
    allocation or a sparse multi-gigabyte file an OOM."""
    fh.seek(0, os.SEEK_END)
    size = fh.tell()
    fh.seek(len(_SNAPSHOT_MAGIC))
    records: list[tuple[Any, bytes]] = []
    total = 0
    while fh.tell() < size:
        header = fh.read(4)
        if len(header) < 4:
            raise ValueError("truncated snapshot record")
        key_len = int.from_bytes(header, "little")
        if fh.tell() + key_len + 8 > size or key_len > max_bytes:
            raise ValueError("truncated snapshot record")
        key = json.loads(fh.read(key_len))
        # A name, the index of shared objects (null), or a rescue record ([owner, user]).
        if not (type(key) is str or key is None or (type(key) is list and len(key) == 2
                                                     and all(type(part) is int and part >= 0 for part in key))):
            raise ValueError("unknown snapshot record key")
        raw_len = fh.read(8)
        blob_len = int.from_bytes(raw_len, "little")
        if len(raw_len) < 8 or fh.tell() + blob_len > size:
            raise ValueError("truncated snapshot record")
        if blob_len > max_variable_bytes:
            raise ValueError("snapshot record exceeds the per-variable byte cap")
        total += blob_len
        if total > max_bytes:
            raise ValueError("snapshot payload exceeds the aggregate byte cap")
        blob = fh.read(blob_len)
        if len(blob) < blob_len:
            raise ValueError("truncated snapshot record")
        records.append((key, blob))
    return records


def _snapshot_state(
    ns: dict[str, Any],
    path: str,
    manifest_path: str,
    excluded: Any = (),
    max_bytes: int = DEFAULT_SNAPSHOT_MAX_BYTES,
    max_variable_bytes: int = DEFAULT_SNAPSHOT_MAX_VARIABLE_BYTES,
    on_shared: Any = None,
    retry: Any = None,
    on_name: Any = None,
) -> dict[str, Any]:
    """Write the public names of ns to path, one pickle per name, in namespace order.

    An object that an earlier name already pickled is written as a persistent reference to it,
    not copied: two names keep sharing it, an instance keeps its class, a function stored in a
    list stays the same function. Functions keep the live namespace as their globals
    (dill recurse=False), so a restored method reads and rebinds the variables of the kernel it
    is restored into. A name that fails to pickle is skipped alone.

    A name that holds more than plain data, values of _VALUE_CLASSES and classes, functions and
    modules of the standard library may fail to load. For each later name that refers inside it,
    a rescue record copies just the objects that later name uses: it loads even when their owner
    does not. After the names come the index of the objects later names refer to,
    and the rescue records, as far as the budget allows. Each name may take max_variable_bytes,
    shared objects counting for the first name that holds them; max_bytes bounds the file.
    path and manifest_path must not exist: callers write into a fresh private directory.
    """
    import datetime

    try:
        import dill
    except Exception as err:  # noqa: BLE001 - dill is provisioned by the host, not a hard dep
        return {"error": f"dill unavailable: {err}"}

    names = [name for name in list(ns) if isinstance(name, str) and not name.startswith("_")
             and name not in _ALWAYS_SKIP and name not in excluded]
    records: list[tuple[bytes, bytes]] = []
    skipped: list[dict[str, str]] = []
    budget = max_bytes - len(_SNAPSHOT_MAGIC)
    # id -> saved name position << 32 | memo index, for every object a saved name pickled: plain
    # ints, which the garbage collector does not track. alive keeps those objects until the end,
    # so no id is reused by another object meanwhile.
    shared: dict[int, int] = {}
    if on_shared is not None:
        # Dictionnaire vivant des objets des noms déjà sauvés avec succès, pour la vérification d'une poignée.
        on_shared(shared)
    alive: list[Any] = []
    roots: list[int] = []  # memo index of each saved value, -1 if it has none
    risky: list[bool] = []  # the saved name holds more than plain data, or refers to such a name
    later: dict[int, set[int]] = {}  # position -> memo indices that later names refer to
    rescue: dict[tuple[int, int], dict[int, Any]] = {}  # (owner, user) -> objects of owner that user refers to
    hits: dict[int, Any] = {}
    refcount, weakrefs = sys.getrefcount, weakref.getweakrefcount

    def scan(memo: dict[int, Any], value: Any, position: int, single: int) -> tuple[bool, int]:
        """Register the objects of a memo that a later name may refer to: value, an object held by
        more than `single` references here, and the target of a weak reference. Return whether
        one of them may fail to load, and the highest count among the objects other than value.
        A position below 0 only counts."""
        risk, most = False, 0
        for index, obj in memo.values():
            count = refcount(obj)
            kind = type(obj)
            if obj is not value and count > most:
                most = count
            if not _loads_anywhere(obj, kind):
                risk = True
            if position >= 0 and (obj is value or count > single or (
                    kind is not dict and kind is not list and weakrefs(obj))) and (
                    kind is dict or kind is list or (id(kind) not in _ATOM_IDS and not _written_in_place(obj))):
                shared[id(obj)] = position << 32 | index
                alive.append(obj)
        return risk, most

    class Pickler(dill.Pickler):
        # Called for every object pickled: lookups bound as locals.
        def persistent_id(self, obj: Any, lookup: Any = shared.get, identity: Any = id, seen: Any = hits) -> Any:
            hit = lookup(identity(obj))
            if hit is not None:
                seen[hit] = obj
            return hit

    class PlainPickler(pickle.Pickler):
        """The C pickler, several times faster: for plain data, the memo of dill and its bytes, but for the
        opcodes that close a batch of 1000 items. It stops at any other object, before its code runs, and
        at a long non-ASCII text: it would leave a UTF-8 copy in it for the rest of its life."""
        def persistent_id(self, obj: Any, lookup: Any = shared.get, identity: Any = id, seen: Any = hits) -> Any:
            if type(obj) is str and len(obj) > 4096 and not obj.isascii():
                raise _NotPlainData
            hit = lookup(identity(obj))
            if hit is not None:
                seen[hit] = obj
            return hit

        def reducer_override(self, obj: Any) -> Any:
            raise _NotPlainData

    class RescuePickler(dill.Pickler):
        owner = 0

        def persistent_id(self, obj: Any) -> Any:
            hit = shared.get(id(obj))
            return hit if hit is not None and hit >> 32 < self.owner else None

    # The count of an object held by its parent alone, read by the same code: it depends on how
    # the interpreter loads the loop variable (a borrowed reference counts one less).
    probe = [[]]
    pickler = Pickler(io.BytesIO(), protocol=5, recurse=False)
    pickler.dump(probe)
    single = scan(pickler.memo, probe, -1, 0)[1]

    for name in names:
        if on_name is not None:
            on_name(name)
        value = ns[name]
        key = json.dumps(name).encode("utf-8")
        cap = min(max_variable_bytes, budget - 12 - len(key))
        failed: Exception | None = None
        memo = pickler = None  # scan() counts references: no other memo may hold the same objects
        buffer = io.BytesIO()
        plain = PlainPickler(_CappedWriter(buffer, cap), protocol=5)
        hits.clear()
        try:
            plain.dump(value)
            memo = plain.memo.copy()
        except _SnapshotSizeLimitExceeded as err:
            failed = err
        except Exception:  # noqa: BLE001 - dill copies this name, or says why it cannot
            pass
        plain = None  # and its buffer, before dill fills another one
        if memo is None and failed is None:
            buffer = io.BytesIO()
            pickler = Pickler(_CappedWriter(buffer, cap), protocol=5, recurse=False)
            hits.clear()
            try:
                pickler.dump(value)
                memo = pickler.memo
            except Exception as err:  # noqa: BLE001 - skip this name, keep the others
                failed = err
        if failed is not None and retry is not None and retry(name):
            # Seconde copie du même nom avec un pickler neuf, sous un mode allégé préparé par le rappel.
            try:
                buffer = io.BytesIO()
                pickler = Pickler(_CappedWriter(buffer, cap), protocol=5, recurse=False)
                hits.clear()
                pickler.dump(value)
                failed, memo = None, pickler.memo
            except Exception as err:  # noqa: BLE001 - la raison retenue est celle de la seconde copie
                failed = err
            finally:
                retry(None)
        if failed is not None:
            if not isinstance(failed, _SnapshotSizeLimitExceeded):
                why = f"{type(failed).__name__}: {_safe_str(failed)[:200]}"
            else:
                why = "exceeds per-variable snapshot size cap" if cap == max_variable_bytes else "exceeds aggregate snapshot size cap"
            skipped.append({"name": name, "reason": why})
            continue
        position = len(records)
        risk = False
        for hit, obj in hits.items():
            owner, index = hit >> 32, hit & 0xFFFFFFFF
            later.setdefault(owner, set()).add(index)
            if risky[owner]:
                risk = True
                if index != roots[owner]:
                    rescue.setdefault((owner, position), {})[index] = obj
        # An object held by its parent alone is reached by no other name: it is never shared.
        if scan(memo, value, position, single)[0]:
            risk = True
        roots.append(memo.get(id(value), (-1,))[0])
        risky.append(risk)
        blob = buffer.getvalue()
        records.append((key, blob))
        budget -= 12 + len(key) + len(blob)
    hits.clear()

    # The names come first in the budget; without these records, a restore keeps every object
    # and a name fails along with the name whose objects it uses.
    extras: list[tuple[bytes, bytes]] = []
    index = json.dumps({str(owner): sorted(indices) for owner, indices in later.items()}).encode("utf-8")
    if len(index) <= min(max_variable_bytes, budget - 16):
        extras.append((b"null", index))
        budget -= 16 + len(index)
    for (owner, user), objects in rescue.items():
        key = json.dumps([owner, user]).encode("utf-8")
        cap = min(max_variable_bytes, budget - 12 - len(key))
        if cap <= 0:
            break
        buffer = io.BytesIO()
        pickler = RescuePickler(_CappedWriter(buffer, cap), protocol=5, recurse=False)
        pickler.owner = owner
        try:
            pickler.dump(objects)
        except Exception:  # noqa: BLE001 - without its rescue, user fails along with owner
            continue
        extras.append((key, buffer.getvalue()))
        budget -= 12 + len(key) + len(extras[-1][1])

    def private_file(target: str) -> Any:
        return open(target, "xb", opener=lambda file, flags: os.open(file, flags, 0o600))

    total = len(_SNAPSHOT_MAGIC)
    try:
        with private_file(path) as fh:
            fh.write(_SNAPSHOT_MAGIC)
            for key, blob in records + extras:
                fh.write(len(key).to_bytes(4, "little") + key + len(blob).to_bytes(8, "little"))
                fh.write(blob)
                total += 12 + len(key) + len(blob)
        saved = sorted(json.loads(key) for key, _ in records)
        manifest = {"version": 1, "savedNames": saved, "skipped": skipped, "bytes": total,
                    "pythonVersion": sys.version.split()[0],
                    "timestamp": datetime.datetime.now(datetime.timezone.utc).isoformat()}
        with private_file(manifest_path) as fh:
            fh.write(json.dumps(manifest).encode("utf-8"))
    except OSError as err:
        return {"error": f"write failed: {err}"}
    return {"saved": saved, "skipped": skipped, "bytes": total}


class _RestoredFileStub(io.IOBase):
    """Closed placeholder for a file handle that a snapshot restore revived.

    Keeps the saved name and mode for inspection; read, write and the other
    I/O calls raise ValueError("I/O operation on closed file.") like any
    closed file. It never touches the path it names.
    """

    # The kernel runs as __main__: named by its import path, the stub pickles by reference.
    __module__ = "rlm.repl"

    def __init__(self, name: Any, mode: Any) -> None:
        super().__init__()
        self.name = name
        self.mode = mode
        self.close()

    def read(self, size: int = -1) -> Any:
        self._checkClosed()

    def write(self, data: Any) -> Any:
        self._checkClosed()

    def __repr__(self) -> str:
        return f"<closed file {self.name!r} mode={self.mode!r} (restored from snapshot)>"


def _popen_getstate(process: Any) -> Any:
    """Like BashHandle, a process whose exit was not seen refuses to be copied. Restored, it is no longer
    our child: poll() would answer 0, as if it had succeeded, even while it runs or after it failed."""
    if process.returncode is None:
        raise TypeError("cannot pickle 'Popen' object: its exit was not seen")
    return object.__getstate__(process)


def _snapshot_unpickler(dill: Any) -> type:
    """Unpickler that never reopens a pickled file handle in this kernel.

    dill saves a file object as _create_filehandle(name, mode, ...), and its
    revival reopens name with the saved mode: "w"/"w+" truncate the user's
    file (even for a handle that was closed when saved), "x" fails the name
    when the file exists and creates it when it does not, and a pipe/socket-backed
    file comes back as its raw fd NUMBER, which reopening and closing kills
    for whatever owns that fd now (e.g. the event loop's self-pipe). Raw fd
    records fail just that name; path records revive as a closed stub.
    """
    create_filehandle = dill._dill._create_filehandle

    def stub_filehandle(name: Any, mode: Any, *args: Any) -> Any:
        if isinstance(name, int):
            raise pickle.UnpicklingError(
                f"refusing to reopen raw file descriptor {name} from a snapshot"
            )
        return _RestoredFileStub(name, mode)

    class GuardedUnpickler(dill.Unpickler):
        def find_class(self, module: str, name: str) -> Any:
            target = super().find_class(module, name)
            return stub_filehandle if target is create_filehandle else target

    return GuardedUnpickler


def _restore_state(ns: dict[str, Any], path: str) -> dict[str, Any]:
    """Load every name of a snapshot into ns, in order, binding each as soon as it loads: code that
    runs while a later name loads (a __reduce__ function, a __setstate__) finds the earlier ones.

    A reference to an object of an earlier name resolves to the object that name loaded. The failed
    names are tried once more at the end, in order, for a name they needed that comes later in the
    file. In that final pass only, a reference to a name still lost takes the rescue record of the
    referring name, a copy of the objects it uses: a name fails only if an object it reaches does
    not load.
    """
    try:
        import dill
    except Exception as err:  # noqa: BLE001
        return {"error": f"dill unavailable: {err}"}
    try:
        with open(path, "rb") as fh:
            if fh.read(len(_SNAPSHOT_MAGIC)) != _SNAPSHOT_MAGIC:
                return {"error": "unknown snapshot format"}
            records = _read_snapshot_records(fh, DEFAULT_SNAPSHOT_MAX_BYTES, DEFAULT_SNAPSHOT_MAX_VARIABLE_BYTES)
    except Exception as err:  # noqa: BLE001 - a corrupt snapshot restores nothing
        return {"error": f"load failed: {_safe_str(err)}"}

    names = [(key, blob) for key, blob in records if type(key) is str]
    rescues = {(key[0], key[1]): blob for key, blob in records if type(key) is list}
    keep: dict[int, set[int]] | None = None  # without the index, every object stays
    for key, blob in records:
        if key is None:
            try:
                keep = {int(owner): {int(index) for index in indices} for owner, indices in json.loads(blob).items()}
            except Exception:  # noqa: BLE001
                keep = None
    memos: list[dict[int, Any] | None] = [None] * len(names)
    rescued: dict[tuple[int, int], dict[int, Any]] = {}
    failed: dict[str, str] = {}

    class Loader(_snapshot_unpickler(dill)):
        before = 0  # references must point to an earlier name
        rescue = False  # an owner that failed is final: take the rescue copy

        def persistent_load(self, pid: Any) -> Any:
            owner, index = divmod(pid, 1 << 32) if type(pid) is int else (-1, 0)
            if not 0 <= owner < self.before:
                raise pickle.UnpicklingError("refers to an unknown name")
            table = memos[owner]
            if table is None and self.rescue:
                table = salvage(owner, self.before)
            if table is None:
                raise pickle.UnpicklingError(f"refers to {names[owner][0]}, not restored")
            if index not in table:
                raise pickle.UnpicklingError(f"refers to {names[owner][0]}, not restored")
            return table[index]

    def read(blob: bytes, before: int, rescue: bool) -> tuple[Any, Any]:
        loader = Loader(io.BytesIO(blob), ignore=True)
        loader.before, loader.rescue = before, rescue
        return loader.load(), loader

    def salvage(owner: int, user: int) -> dict[int, Any]:
        if (owner, user) not in rescued:
            rescued[(owner, user)] = {}
            if (owner, user) in rescues:
                try:
                    objects = read(rescues[(owner, user)], owner, True)[0]
                except Exception:  # noqa: BLE001 - user then fails along with owner
                    objects = None
                if type(objects) is dict:
                    rescued[(owner, user)] = objects
        return rescued[(owner, user)]

    def load(position: int, rescue: bool) -> None:
        name, blob = names[position]
        try:
            ns[name], loader = read(blob, position, rescue)
        except Exception as err:  # noqa: BLE001 - this name alone fails
            failed[name] = f"{type(err).__name__}: {_safe_str(err)[:200]}"
            return
        memo = loader.memo.copy()
        memos[position] = memo if keep is None else {index: memo[index] for index in keep.get(position, ()) if index in memo}
        failed.pop(name, None)

    # The second pass is final, in order: an owner retried before the names that use its objects
    # either loads or is lost, and only then do they take their rescue copies.
    for position in range(len(names)):
        load(position, False)
    for position, (name, _) in enumerate(names):
        if name in failed:
            load(position, True)
    restored = sorted(name for position, (name, _) in enumerate(names) if memos[position] is not None)
    return {"restored": restored, "failed": [{"name": name, "reason": why} for name, why in failed.items()]}


async def _handle_request(
    handler: Callable[[dict[str, Any], dict[str, Any]], Awaitable[None]],
    req: dict[str, Any],
    ns: dict[str, Any],
) -> None:
    # Backstop: one broken request (e.g. RecursionError in compile) fails alone, never the serve loop.
    try:
        await handler(req, ns)
    except BaseException as exc:  # noqa: BLE001 - any per-request failure becomes error+done
        rid = req["id"]
        with _interrupt_lock:
            # Only a still-inflight request (never reached _run_guarded, e.g. compile
            # failure) owns a parked interrupt; after _run_guarded finished it, a parked
            # "any" belongs to the next request and must survive.
            if rid in _inflight:
                _consume_pending_interrupt(rid)
            _finish_locked(rid)
        _send(_error_event(rid, exc))
        _send({"event": "done", "id": rid, "status": "error"})


async def _serve(queue: asyncio.Queue[dict[str, Any]], ns: dict[str, Any]) -> None:
    while True:
        req = await queue.get()
        # A cell may have rebound SIGINT; the
        # protocol handler must own it before each request. Mid-cell rebinds remain
        # that cell's own problem for that cell only.
        signal.signal(signal.SIGINT, _sigint_handler)
        rtype = req.get("type")
        if rtype == "shutdown":
            rid = req.get("id")
            cells = set(_cell_tasks)
            # A cell still running at shutdown gets a short grace (a cell
            # whose host request just failed finishes with that error), then
            # its handler reports the cancellation as its error and done.
            if cells:
                await asyncio.wait(cells, timeout=0.5)
                if _cell_tasks:
                    for task in list(_cell_tasks):
                        task.cancel()
                    await asyncio.wait(set(_cell_tasks), timeout=0.5)
            # Kill live bash children now; atexit would wait on parked executor threads.
            _kill_live_handles()
            if isinstance(rid, str):
                _send({"event": "done", "id": rid, "status": "ok"})
            return
        if rtype == "execute":
            # A task, not an inline await: a new cell may start while a
            # backgrounded one waits at an await point. The host admits a
            # second execute only beside a backgrounded cell.
            task = asyncio.get_running_loop().create_task(_handle_request(_handle_execute, req, ns))
            _cell_tasks.add(task)
            task.add_done_callback(_cell_tasks.discard)


def _handle_bash_activity(req: dict[str, Any]) -> None:
    """Out-of-band: a running cell must not block inspection or cancellation."""
    from .bash import activity_request

    rid = req["id"]
    try:
        response = activity_request(req["action"], req.get("activityId"), req.get("lines", 50))
        frame = {"event": "done", "id": rid, "status": "ok", **response}
        _cap_bash_activity_frame(frame)
        _send(frame)
    except (KeyError, ValueError) as exc:
        _send({"event": "done", "id": rid, "status": "error", "reason": str(exc)})


def _cap_bash_activity_frame(frame: dict[str, Any]) -> None:
    """Keep the serialized response under the 16 KiB wire cap.

    json escaping can expand one character to six bytes (uXXXX-style), so
    the byte slices in `activity_request` cannot bound the frame alone. Trim
    from the oldest end: a tail keeps its newest lines, a list keeps its
    newest rows.
    """
    from .bash import _cap_activity_rows, _cap_tail_text

    tail = frame.get("tail")
    if isinstance(tail, str):
        frame["tail"] = _cap_tail_text(frame, tail, min_keep=0)
        return
    rows = frame.get("activities")
    if isinstance(rows, list):
        _cap_activity_rows(frame, rows)



_REQUIRED_FIELDS = {
    "execute": ("id", "code"),
    "bash_activity": ("id", "action"),
    "shutdown": (),
}


def _protocol_error(message: str) -> None:
    _send({"event": "error", "id": None, "ename": "ProtocolError", "evalue": message, "traceback": []})


def _run_direct_wait(rid: str, wait: Callable[[], Any]) -> None:
    """The reader must remain free to deliver host replies and interrupts."""
    token = _current_cell.set(rid)
    status, error, output = "ok", None, None
    try:
        output, text = wait()
    except WaitInterrupted:
        status = "wait_interrupted"
    except BaseException as exc:
        status, error = "error", _error_event(rid, exc)
    finally:
        _current_cell.reset(token)
        with _interrupt_lock:
            interrupted = _consume_pending_interrupt(rid)
            _finish_locked(rid)
    if interrupted:
        status, error = "error", _interrupt_event(rid, KeyboardInterrupt())
    if error:
        _send(error)
    elif output == "result":
        _send({"event": "result", "id": rid, "text": _cap_text(text)})
    elif output == "stdout":
        for start in range(0, len(text), _STREAM_FRAME_TEXT_CAP):
            _send({"event": "stdout", "id": rid, "text": text[start : start + _STREAM_FRAME_TEXT_CAP]})
    _send({"event": "done", "id": rid, "status": status})


def _handle_request_line(raw: bytes, queue: asyncio.Queue[dict[str, Any]], ns: dict[str, Any]) -> None:
    assert _loop is not None
    req = json.loads(raw)
    if not isinstance(req, dict):
        raise ValueError("request is not a JSON object")
    rtype = req.get("type")
    if rtype == "interrupt":
        if "id" in req and not isinstance(req["id"], str):
            _protocol_error("interrupt request id must be a string")
            return
        _request_interrupt(req.get("id"))
        return
    if rtype == "host_reply":
        # Bypass the FIFO queue: the awaiting cell IS the in-flight
        # execute, so a queued reply would deadlock behind it.
        rid = req.get("id")
        data = req.get("data")
        if isinstance(rid, str) and isinstance(data, dict):
            _resolve_host_reply(rid, data)
        else:
            _protocol_error("host_reply request needs string id and dict data")
        return
    if not isinstance(rtype, str) or rtype not in _REQUIRED_FIELDS:
        _protocol_error(f"unknown request type: {rtype!r}")
        return
    missing = [f for f in _REQUIRED_FIELDS[rtype] if not isinstance(req.get(f), str)]
    if missing:
        _protocol_error(f"{rtype} request needs string fields: {', '.join(missing)}")
        return
    if rtype == "bash_activity":
        if req["action"] not in ("list", "tail", "kill"):
            _protocol_error("unknown bash activity action")
            return
        if req["action"] != "list" and not isinstance(req.get("activityId"), str):
            _protocol_error("bash activity tail/kill requires string activityId")
            return
        if len(req["id"]) > 256 or len(req.get("activityId") or "") > 256:
            # Frame metadata rides every response: an unbounded id would
            # leave no room for the capped payload.
            _protocol_error("bash activity ids must stay under 256 characters")
            return
        # Like host_reply, this bypasses the cell FIFO. Handles remain owned
        # by the runtime, not by an arbitrary PID supplied by the client.
        _handle_bash_activity(req)
        return
    if rtype == "execute":
        with _interrupt_lock:
            # A reused in-flight id would corrupt interrupt/finish bookkeeping.
            concurrent = bool(_inflight)
            duplicate = req["id"] in _inflight
            if not duplicate:
                _inflight.add(req["id"])
        # The protocol write can block on backpressure: never send under the lock.
        if duplicate:
            _protocol_error(f"duplicate in-flight request id: {req['id']!r}")
            return
        # Also covers yield_time_ms=0, when the first cell has not reached the
        # loop yet. A wait queued on that loop could get stuck behind it.
        if concurrent and ("repl" in req["code"] and "wait" in req["code"] or _beside_sync_cell()):
            try:
                threading.Thread(target=_admit_concurrent, args=(req, queue, ns), daemon=True).start()
            except RuntimeError as exc:
                _finish_request(req["id"])
                _send(_error_event(req["id"], exc))
                _send({"event": "done", "id": req["id"], "status": "error"})
            return
    if rtype == "shutdown":
        # No host reply follows a shutdown; a cell awaiting host_request
        # must fail now or it would block _serve from ever consuming this.
        _fail_pending_sync_host_requests()
        _post_to_loop(_fail_pending_host_requests)
    _post_to_loop(queue.put_nowait, req)


def _read_requests(stdin_fd: int, queue: asyncio.Queue[dict[str, Any]], ns: dict[str, Any]) -> None:
    assert _loop is not None
    with os.fdopen(stdin_fd, "rb") as stream:
        for raw in stream:
            raw = raw.strip()
            if not raw:
                continue
            try:
                # The whole per-line handling sits inside the backstop: hostile
                # input (RecursionError from pathological nesting, unhashable
                # field types, ...) must never kill the reader thread.
                _handle_request_line(raw, queue, ns)
            except BaseException as err:  # noqa: BLE001
                _protocol_error(f"{type(err).__name__}: {_safe_str(err)}")
    # Host closed stdin: shut the runtime down.
    _fail_pending_sync_host_requests()
    _post_to_loop(_fail_pending_host_requests)
    _post_to_loop(queue.put_nowait, {"type": "shutdown"})


def _resolve_owner_pid() -> int:
    raw = os.environ.get("PRIME_AGENT_KERNEL_OWNER_PID", "")
    try:
        owner = int(raw)
    except ValueError:
        owner = 0
    return owner if owner > 0 else os.getppid()


def _owner_alive_posix(owner: int, initial_ppid: int) -> bool:
    # Reparenting is the race-free parent-death signal when the owner is the
    # parent; the kill-0 probe covers an env-designated non-parent owner.
    if initial_ppid == owner and os.getppid() != initial_ppid:
        return False
    try:
        os.kill(owner, 0)
    except ProcessLookupError:
        return False
    except OSError:
        pass  # EPERM etc.: alive but unprobeable
    return True


def _wait_owner_posix(owner: int, initial_ppid: int) -> None:
    # Blocks until the owner exits: the OS exit notification (kqueue NOTE_EXIT
    # on macOS/BSD, a pidfd on Linux) wakes this thread once, with no polling.
    # Registration binds whichever process holds the pid right now, so the
    # liveness check after it catches a parent owner that died (and whose pid
    # may be reused) before the watch existed.
    try:
        if hasattr(select, "kqueue"):
            kq = select.kqueue()
            # max_events=0 makes a registration error raise (ESRCH for a gone
            # owner) instead of arriving as an EV_ERROR event.
            kq.control(
                [select.kevent(owner, select.KQ_FILTER_PROC, select.KQ_EV_ADD, select.KQ_NOTE_EXIT)],
                0,
                0,
            )
            wait_for_exit = functools.partial(kq.control, None, 1)
        else:
            poller = select.poll()
            poller.register(os.pidfd_open(owner), select.POLLIN)
            wait_for_exit = poller.poll
    except ProcessLookupError:
        return  # already gone
    except (AttributeError, OSError):
        # Slow fallback, only where exit notification is unavailable: Linux
        # before 5.3, a seccomp filter denying pidfd_open, a CPython built
        # without os.pidfd_open.
        while _owner_alive_posix(owner, initial_ppid):
            time.sleep(30.0)
        return
    if _owner_alive_posix(owner, initial_ppid):
        wait_for_exit()


def _wait_owner_windows(owner: int) -> None:
    # Blocks until the owner exits. os.kill(pid, 0) on Windows TERMINATES the
    # target, so a SYNCHRONIZE handle wait is the only sound probe.
    from ctypes import wintypes

    SYNCHRONIZE = 0x00100000
    INFINITE = 0xFFFFFFFF
    k32 = ctypes.WinDLL("kernel32", use_last_error=True)
    k32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    k32.OpenProcess.restype = wintypes.HANDLE
    k32.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
    k32.WaitForSingleObject.restype = wintypes.DWORD
    k32.CloseHandle.argtypes = [wintypes.HANDLE]
    k32.CloseHandle.restype = wintypes.BOOL
    handle = k32.OpenProcess(SYNCHRONIZE, False, owner)
    if not handle:
        return  # already gone (or unprobeable): exit rather than run ownerless
    try:
        k32.WaitForSingleObject(handle, INFINITE)
    finally:
        k32.CloseHandle(handle)


def _owner_watchdog(owner: int, initial_ppid: int) -> None:
    if os.name == "nt":
        _wait_owner_windows(owner)
    else:
        _wait_owner_posix(owner, initial_ppid)
    # Event-loop-independent by design: a synchronous cell monopolizes the
    # loop, so the queued EOF shutdown can never run; hard-exit from here.
    try:
        _kill_live_handles()
    except BaseException:  # noqa: BLE001
        pass
    os._exit(1)


def _start_owner_watchdog() -> None:
    threading.Thread(
        target=_owner_watchdog, args=(_resolve_owner_pid(), os.getppid()), daemon=True
    ).start()


_pump_out: _Pump
_pump_err: _Pump


def _setup_fds() -> int:
    """Reserve stdout for the protocol; route fds 1/2 through captured pipes."""
    global _protocol_fd, _pump_out, _pump_err, _host_stderr_fd
    _protocol_fd = os.dup(1)
    os.set_inheritable(_protocol_fd, False)
    _host_stderr_fd = os.dup(2)
    os.set_inheritable(_host_stderr_fd, False)
    out_r, out_w = os.pipe()
    err_r, err_w = os.pipe()
    os.dup2(out_w, 1)
    os.dup2(err_w, 2)
    os.close(out_w)
    os.close(err_w)
    sys.stdout = _TaggedWriter("stdout", fallback_fd=os.dup(1))
    sys.stderr = _TaggedWriter("stderr", fallback_fd=os.dup(2))
    stdin_fd = os.dup(0)
    devnull = os.open(os.devnull, os.O_RDONLY)
    os.dup2(devnull, 0)
    os.close(devnull)
    sys.stdin = open(os.devnull, "r")  # user input() sees EOF, never protocol frames
    _pump_out = _Pump(out_r, 1, "stdout")
    _pump_err = _Pump(err_r, 2, "stderr")
    return stdin_fd


def main() -> None:
    global _loop, _serve_task
    stdin_fd = _setup_fds()
    _start_owner_watchdog()

    # Alias the executing module so an in-cell `from rlm.repl import emit`
    # binds the live module, not a second copy. The package attribute too:
    # dill finds a class of this module by getattr(rlm, "repl").
    sys.modules.setdefault("rlm.repl", sys.modules[__name__])
    if "rlm" in sys.modules and not hasattr(sys.modules["rlm"], "repl"):
        sys.modules["rlm"].repl = sys.modules["rlm.repl"]
    # A real __main__ module makes dill pickle user functions/classes by value.
    user_module = types.ModuleType("__main__")
    user_module.__dict__["__builtins__"] = __builtins__
    sys.modules["__main__"] = user_module
    subprocess.Popen.__getstate__ = _popen_getstate  # type: ignore[method-assign]

    _loop = asyncio.new_event_loop()
    asyncio.set_event_loop(_loop)
    queue: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
    # The kernel owns its signal mask. A host that blocks SIGINT on the
    # spawning thread (tokio-style signal handling) leaks that mask through
    # fork+exec — an inherited-blocked SIGINT silences the whole interrupt
    # machinery: a user interrupt raises a signal that never delivers, and a
    # stuck cell wedges the session until the agent clock. Unblock before
    # arming the handler.
    if hasattr(signal, "pthread_sigmask"):
        signal.pthread_sigmask(signal.SIG_UNBLOCK, {signal.SIGINT})
    signal.signal(signal.SIGINT, _sigint_handler)
    # A closed terminal (or Ctrl+\) signals its whole process group. Dying with the host
    # would orphan the commands the kernel started: outlive it, so that the host closes
    # the kernel or the owner watchdog ends it. A handler, unlike SIG_IGN, is not
    # inherited by the programs a cell runs; a bare fork gets the default back.
    for name in ("SIGHUP", "SIGQUIT"):
        if hangup := getattr(signal, name, None):
            signal.signal(hangup, lambda *_: None)
            os.register_at_fork(after_in_child=functools.partial(signal.signal, hangup, signal.SIG_DFL))
    file_guard.install()
    threading.Thread(target=_read_requests, args=(stdin_fd, queue, user_module.__dict__), daemon=True).start()

    _send({"event": "ready", "protocol": PROTOCOL_VERSION, "python": platform.python_version()})

    _serve_task = _loop.create_task(_serve(queue, user_module.__dict__))
    # On the loop, so re-attached shells can deliver their completion notices.
    _loop.call_soon(_rehydrate_persistent_shells)
    # A KeyboardInterrupt or SystemExit escaping a cell or background task stops
    # run_until_complete; the task that raised already holds it, so resume serving.
    while not _serve_task.done():
        try:
            _loop.run_until_complete(_serve_task)
        except (KeyboardInterrupt, SystemExit):
            continue
    _loop.close()


if __name__ == "__main__":
    main()

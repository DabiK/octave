"""Optional local workflow traces for Octave and standalone Python scripts."""
# Keep the standalone copy in showcase/factory/.agents/skills/factory/observe.py in sync.
from contextlib import contextmanager, ExitStack, suppress
from contextvars import ContextVar
from functools import wraps
import inspect
import json
import os
from pathlib import Path
import re
import sys
import threading
import time
import uuid

if os.name == "posix":
    import fcntl

_SESSION_ID = re.compile(r"^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$")


def _pin_directory(path, stack):
    # Le skill reste copiable seul. Sur Windows, interdire le renommage et
    # les changements de point de jonction jusqu'à la création du journal.
    import ctypes as c
    from ctypes import wintypes as w
    import stat
    kernel = c.WinDLL("kernel32", use_last_error=True)
    kernel.CreateFileW.restype = w.HANDLE
    handle = kernel.CreateFileW(str(path), 0x81, 1, None, 3, 0x02200000, None)
    if handle == w.HANDLE(-1).value:
        raise c.WinError(c.get_last_error())
    stack.callback(kernel.CloseHandle, w.HANDLE(handle))
    tag = (w.DWORD * 2)()  # FileAttributeTagInfo
    if not kernel.GetFileInformationByHandleEx(w.HANDLE(handle), 9, tag, c.sizeof(tag)):
        raise c.WinError(c.get_last_error())
    if tag[0] & stat.FILE_ATTRIBUTE_REPARSE_POINT or not tag[0] & stat.FILE_ATTRIBUTE_DIRECTORY:
        raise ValueError()


def _open_trace(root, session):
    parts = [".harness-state", "workflows"]
    if session and _SESSION_ID.fullmatch(session):
        parts.append(session)
    with ExitStack() as stack:
        folder = root
        for part in parts:
            folder = folder / part
            try:
                folder.mkdir(mode=0o700)
            except FileExistsError:
                pass
            if os.name == "nt":
                _pin_directory(folder, stack)
        return open(folder / (uuid.uuid4().hex + ".jsonl"), "x", encoding="utf-8",
                    opener=lambda path, flags: os.open(path, flags, 0o600))


class _Run:
    """One log per root call. The OS releases its lock even after a crash."""

    # Keep the ContextVar on the module class, out of serialized REPL functions.
    # Factory imports this module as "observe" and shares the native call tree.
    scope = (sys.modules["harness_observe"]._Run.scope
             if __name__ == "observe" and "harness_observe" in sys.modules
             else ContextVar("octave_observation", default=None))

    def __init__(self):
        self.lock = threading.RLock()
        self.count = 0
        self.file = _open_trace(Path.cwd(), os.environ.get("OCTAVE_SESSION_ID"))
        try:
            if os.name == "nt":
                import msvcrt
                # Verrou obligatoire Windows : réserver un octet hors des données
                # (même offset dans gui/server/read-workflows.py).
                fd = self.file.fileno()
                os.lseek(fd, 1 << 30, os.SEEK_SET)
                msvcrt.locking(fd, msvcrt.LK_NBLCK, 1)
                os.lseek(fd, 0, os.SEEK_SET)
            else:
                fcntl.flock(self.file, fcntl.LOCK_EX)
        except OSError:
            self.file.close()
            raise

    def write(self, **fields):
        self.file.write(json.dumps(dict(time=time.time(), **fields), ensure_ascii=False) + "\n")
        self.file.flush()
        os.fsync(self.file.fileno())


@contextmanager
def _span(metadata):
    run, parent = _Run.scope.get() or (None, None)
    root = False
    try:
        if run is None or run.file.closed:
            run, parent, root = _Run(), None, True
        with run.lock:
            run.count += 1
            number = run.count
            if number <= 256:
                run.write(id=number, parent=parent, **metadata)
            elif number == 257:
                run.write(truncated=True)
    except (OSError, ValueError):
        if root:
            with suppress(OSError): run.file.close()
        yield
        return
    token = _Run.scope.set((run, number))
    status = "interrupted"
    try:
        yield
        status = "done"
    except Exception:
        status = "failed"
        raise
    finally:
        _Run.scope.reset(token)
        with run.lock:
            try:
                if number <= 256:
                    run.write(id=number, status=status)
            except (OSError, ValueError):
                pass
            finally:
                if root:
                    with suppress(OSError): run.file.close()


def observe(*, kind="step", name=None):
    """Trace a function or coroutine in the Workflows panel. No import needed in python_repl.

    @observe(name="Check")
    def check(value):
        return value > 0

    @observe(kind="workflow", name="Review")
    async def review():
        return check(42)

    Call the decorated function (e.g. await review()) to start a trace.
    Nested calls become steps. Await concurrent steps before the parent returns.
    Names, kinds and function names are public. Keep secrets out of them.
    Only metadata, timing and status are recorded under .harness-state/workflows
    in the current directory. The panel shows runs from the current conversation.
    """
    def decorate(fn):
        if inspect.isgeneratorfunction(fn) or inspect.isasyncgenfunction(fn):
            raise TypeError("Decorate the function that consumes the generator instead.")
        metadata = dict(kind=kind[:48], name=(name or fn.__name__)[:120], function=fn.__name__[:120])
        if inspect.iscoroutinefunction(fn):
            @wraps(fn)
            async def wrapped(*args, **kwargs):
                with _span(metadata):
                    return await fn(*args, **kwargs)
        else:
            @wraps(fn)
            def wrapped(*args, **kwargs):
                with _span(metadata):
                    return fn(*args, **kwargs)
        wrapped.__octave__ = metadata.copy()
        return wrapped
    return decorate

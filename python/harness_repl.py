"""Read retained output of this runtime through the existing host bridge."""
import ast
import asyncio
import math
from pathlib import Path
from rlm import host_request, host_request_sync
from rlm.repl import WaitInterrupted, current_cell_id, current_cell_completion_context
from harness_record import record


class Repl:
    """Retained output and images in this kernel. Run print(repl) for a quick reference."""

    _images = False

    def _configure(self, images):
        Repl._images = images
        Repl.image.__doc__ = ("Attach a PNG or JPEG image from a cell to the next model call."
                              if images else "repl.image unavailable with this kernel or model.")

    def __repr__(self):
        return ("repl: await repl.wait('cell-3') alone displays the result even if busy. timeout=0 checks now. "
                "p = await repl.read('cell-3', channel='stdout', offset=0, limit=2000) reads retained output "
                "(p.text, p.next). " + ("Use await repl.image('capture.png') to attach an image to your next model call."
                                       if self._images else "repl.image unavailable."))

    async def wait(self, cell, timeout=None):
        """Wait for a local cell without rerunning it. timeout is in seconds, 0 checks now.

        Use await repl.wait("cell-3") alone to display the record even when synchronous
        code holds the kernel. Assignment and print(r) also work. Only this wait pauses yielding.
        r.id, r.status (running/ok/error), r.stdout and r.stderr (new since yield or
        last wait), r.result (repr), r.error and r.truncated describe the capture.
        Use repl.read to reread retained output. A new message ends the waiting cell without stopping its target.
        """
        context = current_cell_completion_context()
        if context is None or asyncio.current_task() is not context[1]:
            raise RuntimeError("Call await repl.wait directly from a foreground cell.")
        payload = _wait_args(cell, timeout)
        try:
            return _wait_result(await host_request("repl.wait", payload))
        except asyncio.CancelledError:
            await host_request("repl.cancel_wait")
            raise

    async def image(self, path):
        """Attach a local image to the next model call. Attach it again if needed."""
        return record(await host_request("repl.image", dict(path=str(Path(path).absolute()), cell=current_cell_id())))

    async def read(self, cell, channel='stdout', offset=0, limit=2000):
        """Read one retained page (1 to 32,768 UTF-16 code units) without rerunning the cell.

        Channels include stdout, stderr, result, error.ename, error.evalue and error.traceback.
        Use p.text or p['text'] for the page. p.next is the next offset or None.
        Cell ids are local to this kernel. Its last 64 completed cells remain readable until
        the kernel closes. Missing or expired cells raise an explicit error.
        Check captureTruncated and upstreamOmitted for data loss. This API cannot recover lost data.
        Keep pages in Python and print only useful excerpts.
        """
        return record(await host_request('repl.read', dict(cell=cell, channel=channel, offset=offset, limit=limit)))


repl = Repl()


def _wait_args(cell, timeout=None):
    if not isinstance(cell, str) or not cell:
        raise ValueError("Expected a local cell id.")
    if timeout is not None and (type(timeout) not in (int, float) or not math.isfinite(timeout)
                                or not 0 <= timeout <= 2147483):
        raise ValueError("timeout must be finite seconds from 0 to 2147483.")
    return dict(cell=cell, timeout=timeout)


def _wait_result(result):
    if result.get("interrupted"):
        raise WaitInterrupted()
    return record(result)


_native_wait = Repl.wait


def _wait_display(body, name):
    """Accept only the returned record or its data fields. No user expressions."""
    match body:
        case [ast.Expr(value=ast.Name(id=ident))] if ident == name:
            return "result", []
        case [ast.Expr(value=ast.Call(func=ast.Name(id="print"), args=items, keywords=[]))]:
            fields = []
            for item in items:
                match item:
                    case ast.Name(id=ident) if ident == name:
                        fields.append(None)
                    case ast.Attribute(value=ast.Name(id=ident), attr=field) if ident == name and not field.startswith("_"):
                        fields.append(field)
                    case _:
                        return None
            return "stdout", fields
        case []:
            return None, []
    return None


def direct_wait(code, ns):
    """Recognize a self-contained native wait without evaluating arbitrary code."""
    if ns.get("repl") is not repl or "wait" in vars(repl) or Repl.wait is not _native_wait:
        return None
    try:
        body = ast.parse(code).body
    except (SyntaxError, ValueError, RecursionError):
        return None
    name = None
    fields = []
    match body:
        case [ast.Expr(value=ast.Call(func=ast.Name(id="print"), args=[value], keywords=[]))]:
            output, fields = "stdout", [None]
        case [ast.Expr(value=value)]:
            output = "result"
        case [ast.Assign(targets=[ast.Name(id=name)], value=value), *tail] if name != "__debug__":
            display = _wait_display(tail, name)
            if display is None:
                return None
            output, fields = display
        case _:
            return None
    if output == "stdout" and ("print" in ns or name == "print"):
        return None
    match value:
        case ast.Await(value=ast.Call(func=ast.Attribute(value=ast.Name(id="repl"), attr="wait"), args=args, keywords=keywords)):
            pass
        case _:
            return None
    if not all(isinstance(arg, ast.Constant) for arg in [*args, *(k.value for k in keywords)]):
        return None
    kwargs = {k.arg: k.value.value for k in keywords}
    if len(kwargs) != len(keywords) or None in kwargs:
        return None

    def run():
        payload = _wait_args(*(arg.value for arg in args), **kwargs)
        result = _wait_result(host_request_sync("repl.wait", payload))
        if name is not None:
            ns[name] = result
        if output == "result":
            ns["_"] = result
            return output, repr(result)
        if output == "stdout":
            values = (result if field is None else getattr(result, field) for field in fields)
            return output, " ".join(map(str, values)) + "\n"
        return None, None

    return run

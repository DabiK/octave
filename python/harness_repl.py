"""Read retained output of this runtime through the existing host bridge."""
import asyncio
import math
from pathlib import Path
from rlm import host_request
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
        return ("repl: r = await repl.wait('cell-3') waits for a background cell, timeout=0 checks it. "
                "p = await repl.read('cell-3', channel='stdout', offset=0, limit=2000) reads retained output "
                "(p.text, p.next). " + ("Use await repl.image('capture.png') to attach an image to your next model call."
                                       if self._images else "repl.image unavailable."))

    async def wait(self, cell, timeout=None):
        """Wait for a local cell without rerunning it. timeout is in seconds, 0 checks now.

        Use directly in the foreground cell. Only this wait pauses its yield timer.
        r.id, r.status (running/ok/error), r.stdout and r.stderr (new since yield or
        last wait), r.result (repr), r.error and r.truncated describe the capture.
        Use repl.read to reread retained output. A new message ends the waiting cell without stopping its target.
        """
        context = current_cell_completion_context()
        if context is None or asyncio.current_task() is not context[1]:
            raise RuntimeError("Call await repl.wait directly from a foreground cell.")
        if not isinstance(cell, str) or not cell:
            raise ValueError("Expected a local cell id.")
        if timeout is not None and (type(timeout) not in (int, float) or not math.isfinite(timeout)
                                    or not 0 <= timeout <= 2147483):
            raise ValueError("timeout must be finite seconds from 0 to 2147483.")
        try:
            result = await host_request("repl.wait", dict(cell=cell, timeout=timeout))
            if result.get("interrupted"):
                raise WaitInterrupted()
            return record(result)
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

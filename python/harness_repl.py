"""Read retained output of this runtime through the existing host bridge."""
from rlm import host_request


class Repl:
    async def read(self, cell, channel='stdout', offset=0, limit=2000):
        """One retained page (1..4096 UTF-16 units), not another execution.

        Channels: stdout, stderr, result, error.ename, error.evalue, error.traceback.
        IDs are runtime-local. Last 64 completed cells survive later executions,
        until runtime close. Missing/expired cells fail explicitly. next is an
        offset or None. captureTruncated and upstreamOmitted describe lost/unknown
        data; this API cannot restore it. Keep pages in Python; print useful text.
        """
        return await host_request('repl.read', dict(cell=cell, channel=channel, offset=offset, limit=limit))


repl = Repl()

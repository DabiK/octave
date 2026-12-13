"""Read retained output of this runtime through the existing host bridge."""
from pathlib import Path
from rlm import host_request
from rlm.repl import current_cell_id


class Repl:
    async def image(self, path):
        """Joindre une image locale au prochain appel du modèle. La relire si nécessaire."""
        return await host_request("repl.image", dict(path=str(Path(path).absolute()), cell=current_cell_id()))

    async def read(self, cell, channel='stdout', offset=0, limit=2000):
        """Relire une page conservée (1 à 32 768 unités UTF-16) sans réexécution.

        Channels: stdout, stderr, result, error.ename, error.evalue, error.traceback.
        IDs are runtime-local. Last 64 completed cells survive later executions,
        until runtime close. Missing/expired cells fail explicitly. next is an
        offset or None. captureTruncated and upstreamOmitted describe lost/unknown
        data; this API cannot restore it. Keep pages in Python; print useful text.
        """
        return await host_request('repl.read', dict(cell=cell, channel=channel, offset=offset, limit=limit))


repl = Repl()

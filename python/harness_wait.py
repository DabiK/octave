"""Cancel waits independently of the work they observe."""
import asyncio
import math
import uuid
from typing import NamedTuple
from rlm import host_request


async def wait_request(operation, data):
    token = uuid.uuid4().hex
    try:
        return await host_request(operation, {**data, "waitId": token})
    except asyncio.CancelledError:
        await host_request("wait.cancel", {"waitId": token})
        raise


async def acknowledge(handoffs):
    """Acknowledge only delivered rounds, even after a concurrent delete or follow-up."""
    from rlm.repl import current_cell_id
    if handoffs:
        await host_request("task.ack", {"handoffs": handoffs, "cell": current_cell_id()})


class Event(NamedTuple):
    source: object
    result: object


async def _worker(source, **options):
    from harness_task import task
    if not hasattr(task, 'wait'):
        raise RuntimeError("Waiting for workers is unavailable to this agent.")
    return await task._remises('task.wait', source, peek=True, **options)


async def _wait(source):
    if isinstance(source, asyncio.Future):
        return await asyncio.shield(source)
    if hasattr(source, "rlm_child_id"):
        return await _worker(source)
    return await (source._ready() if hasattr(source, "_take") else source.wait())


async def _read(source):
    """Return what the source already has, or None. Never wait for it."""
    if hasattr(source, "rlm_child_id"):
        result = await _worker(source, timeout_ms=0)
        return None if result.status == "running" else result
    if hasattr(source, "_take"):
        return source._take()
    if hasattr(source, "_handle"):
        return source._handle.poll()
    return getattr(source, "answer", None)


async def wait_any(*sources, timeout=None):
    """Return Event(source, result) for the first source to finish. Use a process or Future from this kernel.
    Workers must be your direct children and task.wait must be available.
    Questions are only available to the interactive main agent during a turn.
    With no timeout, wait indefinitely, even for a worker that takes minutes. No polling is needed.
    With a timeout in seconds, return None on expiry. Other operations remain active.
    Ties are resolved in argument order.
    """
    if not sources:
        raise ValueError("sources requires at least one worker, process or question handle, or a Future.")
    if timeout is not None and (type(timeout) not in (float, int) or not math.isfinite(timeout) or timeout < 0):
        raise ValueError("timeout must be a nonnegative number of seconds or None.")
    clock = asyncio.get_running_loop().time
    deadline = None if timeout is None else clock() + timeout
    while True:
        waits = [asyncio.create_task(_wait(source)) for source in sources]
        try:
            done, _ = await asyncio.wait(waits, timeout=None if deadline is None else max(0, deadline - clock()),
                                         return_when=asyncio.FIRST_COMPLETED)
        finally:
            for future in waits:
                future.cancel()
            await asyncio.gather(*waits, return_exceptions=True)
        # Au terme du délai, une source peut être prête sans que sa réponse ait eu le temps d'arriver : la lire une fois.
        expired = deadline is not None and clock() >= deadline
        for source, future in zip(sources, waits):
            if future not in done and not expired:
                continue
            result = future.result() if future in done else None
            if future not in done or hasattr(source, "_take"):
                result = await _read(source)
                if result is None:  # rien, ou un événement qu'une autre attente a pris entre-temps
                    continue
            if hasattr(source, "rlm_child_id"):
                await acknowledge({result._worker_id: result._handoff_id})
            return Event(source, result)
        if expired:
            return None

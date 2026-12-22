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


async def _wait(source):
    if isinstance(source, asyncio.Future):
        return await asyncio.shield(source)
    if hasattr(source, "rlm_child_id"):
        from harness_task import task
        if not hasattr(task, 'wait'):
            raise RuntimeError("Waiting for workers is unavailable to this agent.")
        return await task._remises('task.wait', source, peek=True)
    return await source.wait()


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
    waits = [asyncio.create_task(_wait(source)) for source in sources]
    try:
        done, _ = await asyncio.wait(waits, timeout=timeout, return_when=asyncio.FIRST_COMPLETED)
        for source, future in zip(sources, waits):
            if future in done:
                result = future.result()
                if hasattr(source, "rlm_child_id"):
                    await acknowledge({result._worker_id: result._handoff_id})
                return Event(source, result)
    finally:
        for future in waits:
            future.cancel()
        await asyncio.gather(*waits, return_exceptions=True)

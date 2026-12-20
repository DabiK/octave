"""Les attentes sont annulables indépendamment du travail qu'elles observent."""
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


class Event(NamedTuple):
    source: object
    result: object


async def _wait(source):
    if isinstance(source, asyncio.Future):
        return await asyncio.shield(source)
    if hasattr(source, "rlm_child_id"):
        from harness_task import task
        if not hasattr(task, 'wait'):
            raise RuntimeError("Attente de worker indisponible pour cet agent.")
        return await task.wait(source)
    return await source.wait()


async def wait_any(*sources, timeout=None):
    """Première source terminée : Event(source, result). Processus ou Future de ce Python.
    Worker uniquement pour ses propres enfants directs si task.wait existe.
    Question uniquement pour le principal interactif pendant le tour.
    Sans timeout, attend sans limite, même un worker de plusieurs minutes : inutile de boucler.
    Avec timeout en secondes, None à l'expiration. Les autres opérations restent actives.
    À égalité, priorité à l'ordre des arguments.
    """
    if not sources:
        raise ValueError("sources : au moins une poignée de worker, de processus, de question ou une Future requise.")
    if timeout is not None and (type(timeout) not in (float, int) or not math.isfinite(timeout) or timeout < 0):
        raise ValueError("timeout : durée positive ou nulle en secondes, ou None, requis.")
    waits = [asyncio.create_task(_wait(source)) for source in sources]
    try:
        done, _ = await asyncio.wait(waits, timeout=timeout, return_when=asyncio.FIRST_COMPLETED)
        for source, future in zip(sources, waits):
            if future in done:
                return Event(source, future.result())
    finally:
        for future in waits:
            future.cancel()
        await asyncio.gather(*waits, return_exceptions=True)

"""Commandes d'arrière-plan du kernel, avec les mêmes garanties que le Bash embarqué."""
import asyncio
import math
from rlm import bash as _bash, host_request


class Job:
    def __init__(self, command):
        self._handle = _bash(command)
        self.pid = self._handle.pid  # détacher la durée de vie du processus de celle de l'attente
        self._notification = None

    def __reduce__(self):
        raise TypeError("Processus local au kernel, non transférable")

    def __repr__(self):
        return f"Job(pid={self.pid}, running={self._handle.running})"

    async def status(self):
        result = self._handle.poll()
        return dict(pid=self.pid, running=self._handle.running,
                    exit_code=None if result is None else result.exit_code)

    async def tail(self, lines=30):
        """Lire les dernières lignes de la sortie fusionnée et bornée."""
        if type(lines) is not int or lines < 1:
            raise ValueError("Nombre de lignes positif requis")
        return self._handle.tail(lines)

    async def wait(self, timeout=None):
        """Attendre le résultat Bash. Un délai dépassé laisse la commande en vie."""
        if timeout is not None and (isinstance(timeout, bool) or not isinstance(timeout, (int, float))
                                    or not math.isfinite(timeout) or timeout <= 0):
            raise ValueError("Délai positif en secondes ou None requis")
        async with asyncio.timeout(timeout):
            result = await self._handle
            if self._notification is not None:
                await asyncio.shield(self._notification)
            return result

    async def stop(self):
        """Arrêter le groupe et récupérer son résultat."""
        self._handle.kill(grace=0.5)
        async with asyncio.timeout(5):
            result = await self.wait()
            # Le shell peut être sorti alors que le groupe termine encore ses descendants.
            while self._handle.running:
                await asyncio.sleep(0.02)
            return result

    async def notify_on_exit(self):
        """Un seul avis au prochain appel naturel de cet agent, sans sortie de commande."""
        if self._notification is None:
            self._notification = asyncio.create_task(self._notify())

    async def _notify(self):
        result = await self._handle
        await host_request("process.exit", dict(pid=self.pid, code=result.exit_code))


class Processes:
    def __init__(self):
        self._jobs = {}

    async def start(self, command):
        """Démarrer une commande au premier plan du shell, sans &. Retour immédiat."""
        if not isinstance(command, str) or not command.strip():
            raise ValueError("Commande non vide requise")
        if len(self._jobs) >= 32:
            expired = next((pid for pid, job in self._jobs.items() if not job._handle.running), None)
            if expired is None:
                raise RuntimeError("32 processus actifs, arrêter une commande avant de continuer")
            del self._jobs[expired]
        job = Job(command)
        self._jobs[job.pid] = job
        return job

    async def list(self):
        return [await job.status() for job in self._jobs.values()]

    def get(self, pid):
        return self._jobs[pid]


process = Processes()

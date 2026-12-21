"""Start background commands with the same guarantees as the kernel’s built-in Bash."""
import asyncio
import math
from rlm import bash as _bash, host_request
from harness_record import Record


class _Finished:
    """The result of a command that ended, in a kernel that did not run it."""
    running = False

    def __init__(self, result, text):
        self.result = result
        # Un descendant a pu écrire après la fin de la commande : tail() le montre, le résultat non.
        self.text = result.output if text == result.output else text

    def poll(self):
        return self.result

    def tail(self, lines):
        return "\n".join(self.text.splitlines()[-lines:])

    def kill(self, grace=None):
        """Nothing is left to stop, and the pid may belong to another process by now."""

    async def _wait(self):
        return self.result

    def __await__(self):
        return self._wait().__await__()


class Job:
    """Background command. Await j.status(), j.tail(30), j.wait(timeout=30), j.stop() or j.notify_on_exit()."""

    def __init__(self, command):
        self._handle = _bash(command)
        self.pid = self._handle.pid  # détacher la durée de vie du processus de celle de l'attente
        self._notification = None

    def __getstate__(self):
        # Lire les champs privés : poll() et tail() retireraient l'avis de fin de commande.
        handle = self._handle
        if not isinstance(handle, _Finished):
            if not handle._done.is_set() or not handle._reaped:
                raise TypeError("This process, or one it started, is still running in the current kernel and cannot be transferred.")
            handle = _Finished(handle._result, handle._buffer.text())
        return {"_handle": handle, "pid": self.pid, "_notification": None}

    def __repr__(self):
        return f"Job(pid={self.pid}, running={self._handle.running})"

    async def status(self):
        """Return pid, running and exit_code (None while the command is running)."""
        result = self._handle.poll()
        return Record(pid=self.pid, running=self._handle.running,
                    exit_code=None if result is None else result.exit_code)

    async def tail(self, lines=30):
        """Read the last lines of the bounded, merged output."""
        if type(lines) is not int or lines < 1:
            raise ValueError("lines must be a positive integer.")
        return self._handle.tail(lines)

    async def wait(self, timeout=None):
        """Wait for the Bash result. If the wait times out, the command keeps running."""
        if timeout is not None and (isinstance(timeout, bool) or not isinstance(timeout, (int, float))
                                    or not math.isfinite(timeout) or timeout <= 0):
            raise ValueError("timeout must be a positive number of seconds or None.")
        async with asyncio.timeout(timeout):
            result = await self._handle
            if self._notification is not None:
                await asyncio.shield(self._notification)
            return result

    async def stop(self):
        """Stop the process group and return its result."""
        self._handle.kill(grace=0.5)
        async with asyncio.timeout(5):
            result = await self.wait()
            # Le shell peut être sorti alors que le groupe termine encore ses descendants.
            while self._handle.running:
                await asyncio.sleep(0.02)
            return result

    async def notify_on_exit(self):
        """Send one notice on the agent’s next regular call, without command output."""
        if self._notification is None:
            self._notification = asyncio.create_task(self._notify())

    async def _notify(self):
        result = await self._handle
        await host_request("process.exit", dict(pid=self.pid, code=result.exit_code))


class Processes:
    """Background commands in this kernel. Run print(process) for a quick reference."""

    def __repr__(self):
        return ("process: j = await process.start('command') returns immediately. Use await j.status(), await j.tail(30), "
                "await j.wait(timeout=30), await j.stop(), await j.notify_on_exit(), await process.list() or process.get(pid).")

    def __init__(self):
        self._jobs = {}

    async def start(self, command):
        """Run a foreground shell command without & and return immediately."""
        if not isinstance(command, str) or not command.strip():
            raise ValueError("command must be a nonempty string.")
        if len(self._jobs) >= 32:
            expired = next((pid for pid, job in self._jobs.items() if not job._handle.running), None)
            if expired is None:
                raise RuntimeError("32 processes are running. Stop one before starting another.")
            del self._jobs[expired]
        job = Job(command)
        self._jobs[job.pid] = job
        return job

    async def list(self):
        """List the status of retained commands (up to 32) in launch order."""
        return [await job.status() for job in self._jobs.values()]

    def get(self, pid):
        """Find a command handle by pid."""
        try:
            return self._jobs[pid]
        except KeyError:
            raise KeyError(f"No command retained for pid {pid!r}. Use await process.list() to find known pids.") from None


process = Processes()

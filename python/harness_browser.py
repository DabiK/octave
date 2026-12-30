"""Run Playwright in a Windows Job owned by this kernel, not by one bash() call.

The shell Job must terminate *all* descendants at command exit, including
Playwright's detached daemon. Only the bundled CLI can be launched here;
its job survives a successful CLI call but dies with the kernel, even on crash.
"""
import json
import os
from multiprocessing import AuthenticationError
from multiprocessing.connection import Client, Listener
from pathlib import Path
import secrets
import sys
import threading
import time


def _relay(conn, job, proc):
    from rlm import _winjob

    # The shell client disappears on cancellation or timeout.
    done = threading.Event()

    def monitor():
        while not done.wait(0.1):
            try:
                if not conn.poll():
                    continue
            except OSError:
                pass
            _winjob.terminate(job)
            return

    watcher = threading.Thread(target=monitor, daemon=True)
    try:
        if not proc.resume():
            raise OSError('Could not resume Playwright')
        watcher.start()
        while chunk := proc.stdout.read1(65536):
            conn.send_bytes(chunk)
        return proc.wait()
    finally:
        done.set()
        if watcher.ident is not None:
            watcher.join()
        proc.stdout.close()
        proc.close()


def _run(conn, command, env):
    from rlm import _winjob

    job = None
    try:
        with conn:
            cwd, args = json.loads(conn.recv_bytes(256 * 1024))
            if not isinstance(cwd, str) or not os.path.isabs(cwd) or not isinstance(args, list) or not all(
                isinstance(arg, str) and '\0' not in arg for arg in args
            ):
                return
            job = _winjob.create_job()
            if not job:
                return
            proc = _winjob.spawn_in_job(job, [*command, *args], cwd, env)
            code = _relay(conn, job, proc)
            conn.send_bytes(b'')
            conn.send_bytes(str(code).encode())
        while code == 0 and _winjob.is_empty(job) is False:
            time.sleep(1)
    except (OSError, EOFError, ValueError, TypeError):
        return
    finally:
        if job:
            _winjob.close(job)


def start():
    node = os.environ.pop('OCTAVE_PLAYWRIGHT_NODE')
    cli = str(Path(__file__).resolve().parents[1] / 'scripts' / 'bin' / 'playwright.mjs')
    env = dict(os.environ)
    key = secrets.token_bytes(32)
    listener = Listener(f'\\\\.\\pipe\\octave-{secrets.token_hex(16)}', family='AF_PIPE', authkey=key)
    os.environ['OCTAVE_PLAYWRIGHT_PIPE'] = listener.address
    os.environ['OCTAVE_PLAYWRIGHT_TOKEN'] = key.hex()

    def serve():
        while True:
            try:
                connection = listener.accept()
            except (AuthenticationError, EOFError, OSError):
                continue
            threading.Thread(target=_run, args=(connection, [node, cli], env), daemon=True).start()

    threading.Thread(target=serve, daemon=True).start()


def _client():
    key = bytes.fromhex(os.environ['OCTAVE_PLAYWRIGHT_TOKEN'])
    with Client(os.environ['OCTAVE_PLAYWRIGHT_PIPE'], family='AF_PIPE', authkey=key) as conn:
        # Never unpickle requests or responses, even on this authenticated pipe.
        conn.send_bytes(json.dumps([os.getcwd(), sys.argv[1:]]).encode())
        while chunk := conn.recv_bytes():
            sys.stdout.buffer.write(chunk)
        return int(conn.recv_bytes())


if __name__ == '__main__':
    try:
        sys.exit(_client())
    except (AuthenticationError, EOFError, OSError, ValueError):
        sys.exit('Could not launch the bundled Playwright CLI in the Windows kernel.')

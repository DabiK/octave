"""Install, disable, rebuild or verify Octave's local discovery index."""

import argparse
import hashlib
import json
import os
import re
import struct
import subprocess
import sys
import tempfile
from contextlib import contextmanager
from http.client import HTTPException
from pathlib import Path

import check_catalog

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "python"))
import harness_discovery as d


def check_bundle(path):
    """Verify the shipped bytes and catalog without contacting Ollama."""
    with path.open("rb") as f:
        header = json.loads(f.readline(1024))
    digest = header.get("digest") if isinstance(header, dict) else None
    if not isinstance(digest, str) or not re.fullmatch("[0-9a-f]{64}", digest):
        raise ValueError("Invalid model digest in discovery index")
    d._load(path, [row["name"] for row in d._rows()], digest)
    return digest


def _matches(path, names, digest):
    try:
        d._load(path, names, digest)
        return True
    except (OSError, ValueError):
        return False


def _generate(rows, digest):
    docs = [d.DOCUMENT + d.document(row, "both") for row in rows]
    raw = bytearray()
    for i in range(0, len(docs), 12):
        for vec in d.embed(docs[i : i + 12], timeout=60):
            raw.extend(struct.pack(f"<{d.DIM}f", *vec))
    header = (json.dumps(d._header(digest)) + "\n").encode()
    return header + raw + hashlib.sha256(raw).digest()


def _publish(path, content, verify=None):
    path.parent.mkdir(parents=True, exist_ok=True)
    pending = tempfile.NamedTemporaryFile(dir=path.parent, delete=False)
    temp = Path(pending.name)
    try:
        with pending:
            pending.write(content)
        if verify:
            verify(temp)
        os.replace(temp, path)
    finally:
        temp.unlink(missing_ok=True)


def _local_model():
    try:
        return d.model_digest()
    except d.ModelMissing:
        print(f"Downloading {d.MODEL} via local Ollama (about 622 MB)…", flush=True)
        subprocess.run(
            ["ollama", "pull", d.MODEL], env={**os.environ, "OLLAMA_HOST": "127.0.0.1:11434"}, check=True
        )
        return d.model_digest()


def _install_index(build):
    # Maintainer builds only use the installed model. Downloading requires the install action.
    digest = d.model_digest() if build else _local_model()
    rows = d._rows()
    names = [row["name"] for row in rows]
    path = d.BUNDLE if build else d.INDEX
    if not build and _matches(path, names, digest):
        print("Local discovery index already current.")
    else:
        bundled = not build and _matches(d.BUNDLE, names, digest)
        data = d.BUNDLE.read_bytes() if bundled else _generate(rows, digest)

        def verify(temp):
            d._load(temp, names, digest)
            if d.model_digest() != digest:
                raise ValueError("Model changed during indexing")

        _publish(path, data, verify)
        action = "Installed bundled" if bundled else "Built"
        print(f"{action} index for {len(rows)} capabilities ({len(data)} bytes). Model {d.MODEL}, {digest}.")


@contextmanager
def _exclusive(folder):
    folder.mkdir(parents=True, exist_ok=True)
    if os.name == "nt":
        # Win32 cannot lock the directory itself. Lock a stable byte across
        # publications. O_TEMPORARY removes the file at last close, even on crash.
        import msvcrt

        try:
            fd = os.open(folder / ".setup.lock", os.O_RDWR | os.O_CREAT | os.O_TEMPORARY)
        except PermissionError as error:
            # Delete-on-close may deny a concurrent open before locking() runs.
            if not (folder / ".setup.lock").exists():
                raise
            raise BlockingIOError from error
        try:
            try:
                msvcrt.locking(fd, msvcrt.LK_NBLCK, 1)
            except PermissionError as error:
                raise BlockingIOError from error
            yield
        finally:
            os.close(fd)
        return

    import fcntl

    # The directory inode stays stable across atomic index and marker replacements.
    fd = os.open(folder, os.O_RDONLY)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield
    finally:
        os.close(fd)


def main(*, build=False, disable=False, check=False):
    if not disable:
        check_catalog.check()
    if check:
        print(
            f"Verified {len(d._rows())} capabilities and bundled vectors for {d.MODEL}, {check_bundle(d.BUNDLE)}."
        )
        return

    marker = d.INDEX.with_name("enabled.json")
    with _exclusive(d.BUNDLE.parent if build else marker.parent):
        if disable:
            # Stored rather than removed: the installer tells a refusal from a choice nobody has made.
            _publish(marker, b'{"version":1,"enabled":false}\n')
            print("Discovery disabled for new sessions. The model and index remain installed.")
            return
        _install_index(build)
        if not build:
            _publish(marker, b'{"version":1,"enabled":true}\n')
            print("Discovery enabled for new sessions.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    action = parser.add_mutually_exclusive_group()
    action.add_argument(
        "--disable", action="store_true", help="Disable discovery, keeping the model and index."
    )
    action.add_argument(
        "--build", action="store_true", help="Rebuild the versioned index using the local model."
    )
    action.add_argument("--check", action="store_true", help="Check catalog and bundled index offline.")
    args = parser.parse_args()
    try:
        main(**vars(args))
    except BlockingIOError:
        sys.exit("Another discovery operation is running. Wait for it to finish and try again.")
    except (
        AssertionError,
        OSError,
        ValueError,
        KeyError,
        TypeError,
        HTTPException,
        subprocess.CalledProcessError,
    ) as e:
        if args.check:
            sys.exit(
                f"Discovery verification failed ({e}). Update the catalog and run npm run build:discovery."
            )
        if args.disable:
            sys.exit(f"Could not disable discovery ({e}).")
        sys.exit(
            f"Local discovery setup failed ({e}). Check Ollama on 127.0.0.1:11434 and the {d.MODEL} model."
        )

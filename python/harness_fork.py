"""Namespace copy for forks, on the vendor snapshot/restore functions.

Called from inside a cell: the fork request itself runs in the parent's cell,
so the copy cannot go through the kernel's queued snapshot request.
"""
import json
import os
import shutil
import sys
import tempfile
from rlm import file_guard
from rlm import repl as _repl

# Facades rebound by the child's own bootstrap; never reported as lost variables.
FACADES = ('task', 'repl', 'environment', 'shared')


def _namespace():
    return sys.modules['__main__'].__dict__


def snapshot():
    """Copy the public names of the live namespace into a private directory."""
    directory = tempfile.mkdtemp(prefix='harness-fork-')
    try:
        with file_guard.suppress():
            result = _repl._snapshot_state(
                _namespace(), os.path.join(directory, 'state.bin'), os.path.join(directory, 'manifest.json'),
                _repl.DEFAULT_SNAPSHOT_MAX_BYTES, _repl.DEFAULT_SNAPSHOT_MAX_VARIABLE_BYTES, False)
        if 'error' in result:
            raise RuntimeError(f"fork: copie Python impossible ({result['error']})")
    except BaseException:
        shutil.rmtree(directory, ignore_errors=True)
        raise
    skipped = [row['name'] for row in result['skipped'] if row['name'] not in FACADES]
    return {'directory': directory, 'saved': len(result['saved']), 'skipped': skipped[:64]}


def restore(directory):
    """Load a snapshot into this namespace and print one JSON line for the host."""
    with file_guard.suppress():
        result = _repl._restore_state(_namespace(), os.path.join(directory, 'state.bin'))
    if 'error' in result or result.get('reason'):
        raise RuntimeError(f"fork: restauration impossible ({result.get('error') or result.get('reason')})")
    failed = [row['name'] for row in result['failed'] if row['name'] not in FACADES]
    print(json.dumps({'restored': len(result['restored']), 'failed': failed[:64]}))

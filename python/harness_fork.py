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
FACADES = ('task', 'repl', 'environment', 'shared', 'process', 'user', 'web', 'wait_any')
_INITIAL_IMPORT_PATH = tuple(sys.path)
_INTERNAL_NAMES = {'_', '__name__', '__doc__', '__package__', '__loader__', '__spec__', '__builtins__'}


def _namespace():
    return sys.modules['__main__'].__dict__


def _ui_facade():
    """The widgets facade exists only when the GUI engine enables it; an agent variable named ui is kept."""
    return 'harness_ui' in sys.modules and _namespace().get('ui') is sys.modules['harness_ui'].ui


def _write_snapshot(directory, excluded=()):
    namespace = _namespace()
    if excluded:
        namespace = {name: value for name, value in namespace.items() if isinstance(name, str) and name not in excluded}
    with file_guard.suppress():
        result = _repl._snapshot_state(
            namespace, os.path.join(directory, 'state.bin'), os.path.join(directory, 'manifest.json'),
            _repl.DEFAULT_SNAPSHOT_MAX_BYTES, _repl.DEFAULT_SNAPSHOT_MAX_VARIABLE_BYTES, False)
    if 'error' in result:
        raise RuntimeError(f"copie Python impossible ({result['error']})")
    return result


def snapshot_for_resume(directory, team, compaction):
    rebound = (*FACADES, 'sys', 'bind_shared', 'SharedConflict', 'SharedPermissionError', 'SharedValueError')
    if 'harness_reminder' in sys.modules and _namespace().get('reminder') is sys.modules['harness_reminder'].reminder:
        rebound += ('reminder',)
    if _ui_facade():
        rebound += ('ui',)
    if team:
        rebound += ('team',)
    if compaction:
        rebound += ('compaction',)
    path = sys.path
    try:
        # Le modèle peut avoir modifié sys.path depuis le bootstrap.
        sys.path = [*path, *(entry for entry in _INITIAL_IMPORT_PATH if entry not in path)]
        _write_snapshot(directory, rebound)
    finally:
        sys.path = path
    private = sorted(name for name in _namespace() if isinstance(name, str) and name.startswith('_')
                     and name not in _INTERNAL_NAMES and not name.startswith('_harness_'))
    if private:
        with file_guard.suppress(), open(os.path.join(directory, 'manifest.json'), 'r+') as output:
            manifest = json.load(output)
            manifest['skipped'].extend({'name': name, 'reason': 'nom privé'} for name in private)
            output.seek(0)
            json.dump(manifest, output)
            output.truncate()


def snapshot():
    """Copy the public names of the live namespace into a private directory."""
    directory = tempfile.mkdtemp(prefix='harness-fork-')
    try:
        result = _write_snapshot(directory, ("process", "user", "web", "wait_any") + (("ui",) if _ui_facade() else ()))
    except BaseException:
        shutil.rmtree(directory, ignore_errors=True)
        raise
    skipped = [row['name'] for row in result['skipped'] if row['name'] not in FACADES]
    return {'directory': directory, 'saved': len(result['saved']), 'skipped': skipped[:64]}


def restore(directory, report_path=None):
    """Load a snapshot and return its report to the host."""
    with file_guard.suppress():
        result = _repl._restore_state(_namespace(), os.path.join(directory, 'state.bin'))
    if 'error' in result or result.get('reason'):
        raise RuntimeError(f"fork: restauration impossible ({result.get('error') or result.get('reason')})")
    report = {'restored': len(result['restored']), 'failed': [row['name'] for row in result['failed'] if row['name'] not in FACADES]}
    if report_path is None:
        report['failed'] = report['failed'][:64]
        print(json.dumps(report))
    else:
        with file_guard.suppress(), open(report_path, 'x', opener=lambda path, flags: os.open(path, flags, 0o600)) as output:
            json.dump(report, output)

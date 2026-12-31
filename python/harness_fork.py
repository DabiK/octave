"""Namespace copy for forks and resume, on the kernel's _snapshot_state/_restore_state.

Called from inside a cell: the fork request itself runs in the parent's cell.
"""
import json
import os
import shutil
import sys
import tempfile
from rlm import file_guard
from rlm import repl as _repl

# Facades rebound by the child's own bootstrap; never reported as lost variables.
FACADES = ('task', 'repl', 'environment', 'shared', 'process', 'user', 'web', 'wait_any', 'decide', 'advise')
_INITIAL_IMPORT_PATH = tuple(sys.path)
_INTERNAL_NAMES = {'_', '__name__', '__doc__', '__package__', '__loader__', '__spec__', '__builtins__',
                   '__warningregistry__'}


def _namespace():
    return sys.modules['__main__'].__dict__


def _ui_facade():
    """The widgets facade exists only when the GUI engine enables it; an agent variable named ui is kept."""
    return 'harness_ui' in sys.modules and _namespace().get('ui') is sys.modules['harness_ui'].ui


def _schedule_facade():
    """Only the main agent of a saved session has it; an agent variable named schedule is kept."""
    module = sys.modules.get('harness_schedule')
    return module is not None and _namespace().get('schedule') is module.schedule


def _bot_facades():
    """Facades of a persistent agent's main session; agent variables with the same names are kept."""
    module = sys.modules.get('harness_bot')
    return tuple(name for name in module.NAMES if _namespace().get(name) is getattr(module, name)) if module else ()


def _write_snapshot(directory, excluded=(), on_shared=None, retry=None, on_name=None):
    # Le compte d'octets vérifiés et les réductions valent pour la copie en cours, de reprise ou de branche.
    ui_module = sys.modules.get('harness_ui')
    if ui_module is not None:
        ui_module._verified_bytes = 0
        ui_module._reductions = 0
        ui_module._resume_no_handlers = False
    observation = sys.modules.get('harness_observe')
    if observation and _namespace().get('observe') is observation.observe:
        excluded = (*excluded, 'observe')
    if _schedule_facade():
        excluded = (*excluded, 'schedule')
    plugins = sys.modules.get('harness_plugins')
    if plugins and _namespace().get('plugins') is plugins.plugins:
        excluded = (*excluded, 'plugins')
    excluded = (*excluded, *_bot_facades())
    discovery = sys.modules.get('harness_discovery')
    if discovery and isinstance(_namespace().get('discover'), discovery.Discovery):
        excluded = (*excluded, 'discover')
    # The live namespace itself: functions keep it as their globals.
    with file_guard.suppress():
        result = _repl._snapshot_state(
            _namespace(), os.path.join(directory, 'state.bin'), os.path.join(directory, 'manifest.json'), set(excluded),
            on_shared=on_shared, retry=retry, on_name=on_name)
    if 'error' in result:
        raise RuntimeError(f"could not copy Python state ({result['error']})")
    return result


def _running_commands():
    """Commands this kernel started that will stop with it, in launch order."""
    module = sys.modules.get('rlm.bash')
    if module is None:
        return []
    with module._live_lock:
        handles = [handle for handle in module._activity_handles.values() if type(handle) is module.BashHandle]
    return [' '.join(handle.command.split())[:300] for handle in handles if handle.running][:32]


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
        ui_module = sys.modules.get('harness_ui')
        previous_mode = getattr(ui_module, '_resume_copy', False) if ui_module is not None else False
        reduction_baseline = 0

        def expose_shared(shared):
            if ui_module is not None:
                ui_module._resume_shared = shared

        def before_name(name):
            nonlocal reduction_baseline
            if ui_module is not None:
                reduction_baseline = ui_module._reductions

        def retry_no_handlers(name):
            if ui_module is None:
                return False
            if name is None:
                ui_module._resume_no_handlers = False
                return False
            if ui_module._reductions <= reduction_baseline:
                return False
            ui_module._resume_no_handlers = True
            return True

        try:
            if ui_module is not None:
                ui_module._resume_copy = True
                ui_module._resume_no_handlers = False
                ui_module._resume_shared = {}
            _write_snapshot(directory, rebound,
                            on_shared=expose_shared if ui_module is not None else None,
                            retry=retry_no_handlers if ui_module is not None else None,
                            on_name=before_name if ui_module is not None else None)
        finally:
            if ui_module is not None:
                ui_module._resume_copy = previous_mode
                ui_module._resume_shared = set()
                ui_module._resume_no_handlers = False
    finally:
        sys.path = path
    private = sorted(name for name in _namespace() if isinstance(name, str) and name.startswith('_')
                     and name not in _INTERNAL_NAMES and not name.startswith('_harness_'))
    with file_guard.suppress(), open(os.path.join(directory, 'manifest.json'), 'r+') as output:
        manifest = json.load(output)
        manifest['skipped'].extend({'name': name, 'reason': 'private name'} for name in private)
        # Même vide : une sauvegarde sans cette liste, plus ancienne, ne dit pas ce qui tournait.
        manifest['running'] = _running_commands()
        output.seek(0)
        json.dump(manifest, output)
        output.truncate()


def snapshot():
    """Copy the public names of the live namespace into a private directory."""
    directory = tempfile.mkdtemp(prefix='harness-fork-')
    try:
        # Façades sans état à copier : le bootstrap de la branche les relie après la restauration.
        excluded = FACADES + ("team",)
        if _ui_facade():
            excluded += ("ui",)
        if 'harness_compaction' in sys.modules and _namespace().get('compaction') is sys.modules['harness_compaction'].compaction:
            excluded += ('compaction',)
        result = _write_snapshot(directory, excluded)
    except BaseException:
        shutil.rmtree(directory, ignore_errors=True)
        raise
    skipped = [row['name'] for row in result['skipped'] if row['name'] not in FACADES]
    return {'directory': directory, 'saved': len(result['saved']), 'skipped': skipped[:64]}


def restore(directory, report_path=None):
    """Load a snapshot and return its report to the host. A copy of an older format loses all its names."""
    path = sys.path
    try:
        # Le dossier de lancement n'entre dans sys.path qu'au bootstrap, qui suit : ses modules s'importent déjà ici.
        if os.getcwd() not in path:
            sys.path = [*path, os.getcwd()]
        with file_guard.suppress():
            result = _repl._restore_state(_namespace(), os.path.join(directory, 'state.bin'))
            if result.get('error') == 'unknown snapshot format':
                with open(os.path.join(directory, 'manifest.json')) as manifest:
                    result = {'restored': [], 'failed': [{'name': name} for name in json.load(manifest)['savedNames']]}
    finally:
        sys.path = path
    if 'error' in result:
        raise RuntimeError(f"fork: could not restore Python state ({result['error']})")
    report = {'restored': len(result['restored']), 'failed': [row['name'] for row in result['failed'] if row['name'] not in FACADES]}
    # A user binding takes precedence over the optional search facade.
    if 'discover' in result['restored']:
        report['discoverShadowed'] = True
    if report_path is None:
        report['failed'] = report['failed'][:64]
        print(json.dumps(report))
    else:
        with file_guard.suppress(), open(report_path, 'x', opener=lambda path, flags: os.open(path, flags, 0o600)) as output:
            json.dump(report, output)

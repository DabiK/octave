import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, win32 } from "node:path";
import test from "node:test";
import { windowsKernelVariables } from "../src/kernel-environment.ts";
import { PythonRuntime } from "../src/python-runtime.ts";

const home = "C:\\Users\\Renée Test", bin = "C:\\Octave Test\\scripts\\bin", tmp = win32.join(home, "runtime");
const git = "D:\\Program Files\\Git\\bin\\bash.exe";

test("Windows shell: explicit Git Bash or known installs only, no WSL, cwd, relative PATH or host credentials", () => {
  const source = { ProgramFiles: "D:\\Program Files", SystemRoot: "C:\\Windows", Path: "C:\\Tools;.;;project",
    OPENAI_API_KEY: "must-not-inherit", NODE_OPTIONS: "--bad-option", BASH_ENV: "project" };
  const env = windowsKernelVariables(source, tmp, home, bin, candidate => candidate === git);
  assert.equal(env.PRIME_AGENT_BASH_SHELL, git);
  assert.equal(env.COMSPEC, "C:\\Windows\\System32\\cmd.exe");
  assert.equal(env.USERPROFILE, home);
  assert.equal(env.LOCALAPPDATA, win32.join(tmp, "cache"));
  assert.deepEqual(env.PATH!.split(";").slice(0, 2), [bin, "C:\\Tools"]);
  assert.ok(env.PATH!.split(";").every(entry => win32.isAbsolute(entry)));
  for (const key of ["OPENAI_API_KEY", "NODE_OPTIONS", "BASH_ENV"]) assert.equal(env[key], undefined);
  assert.throws(() => windowsKernelVariables(source, tmp, home, bin, () => false), /Git for Windows/);
  for (const shell of ["bash.exe", "\\bash.exe", "D:bash.exe"]) {
    assert.throws(() => windowsKernelVariables({ ...source, OCTAVE_GIT_BASH: shell }, tmp, home, bin, () => true), /absolute path/);
  }
  const other = win32.join(home, "Portable Git", "bin", "bash.exe");
  assert.equal(windowsKernelVariables({ ...source, OCTAVE_GIT_BASH: other }, tmp, home, bin, () => true).PRIME_AGENT_BASH_SHELL, other);
});

test("native kernel: shell, background job, cancellation and Python snapshot across paths with spaces", { timeout: 30_000 }, async t => {
  const cwd = mkdtempSync(join(tmpdir(), "octave été "));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  writeFileSync(join(cwd, "bash.exe"), "not a shell");
  const parent = await PythonRuntime.start(undefined, undefined, cwd);
  try {
    const saved = await parent.execute(`import os, json
from harness_shell import bash, environment
from harness_process import process
import harness_fork as _fork
if os.name == 'nt':
    assert os.path.isabs(environment()['shell']['executable'])
    assert os.environ['SYSTEMROOT'] and os.environ['COMSPEC']
    assert os.environ['USERPROFILE'] == os.environ['HOME']
_command = await bash('printf "été" | cat; git --version; exit 19', timeout=10)
assert _command.exit_code == 19 and _command.output.startswith('étégit version '), _command
_job = await process.start('sleep 60')
assert (await _job.status()).running
await _job.stop()
assert not (await _job.status()).running
try:
    await bash('sleep 60', timeout=0.2)
    raise AssertionError('timeout did not stop the command')
except TimeoutError:
    pass
valeur = ["été", 42]
print(json.dumps(_fork.snapshot()['directory']))`);
    assert.equal(saved.status, "ok", saved.error?.evalue);
    const snapshot = JSON.parse(saved.stdout);
    const child = await PythonRuntime.start(undefined, undefined, cwd);
    try {
      const restored = await child.execute(`import harness_fork as _fork
_fork.restore(${JSON.stringify(snapshot)})
assert valeur == ["été", 42]
valeur.append(43)`);
      assert.equal(restored.status, "ok", restored.error?.evalue);
      const unchanged = await parent.execute('assert valeur == ["été", 42]');
      assert.equal(unchanged.status, "ok", unchanged.error?.evalue);
    } finally { await child.close(); }
  } finally { await parent.close(); }
});

test("Documents sortants : remplacer un parent par une jonction ne donne pas accès à l’extérieur", async t => {
  const root = mkdtempSync(join(tmpdir(), "octave docs ")), project = join(root, "projet");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(project);
  const runtime = await PythonRuntime.start(undefined, undefined, project);
  try {
    const result = await runtime.execute(`import os, pathlib, harness_bot
from unittest.mock import patch
assert harness_bot._PROJECT.samefile(pathlib.Path.cwd())
folder = harness_bot._PROJECT / 'docs'
other = folder.parent.parent / 'externe'
folder.mkdir()
other.mkdir()
(folder / 'été.bin').write_bytes(b'ok')
(other / 'été.bin').write_bytes(b'outside')
assert harness_bot._documents(['docs/été.bin'])[0]['data'] == 'b2s='
swapped = []
def swap():
    folder.rename(folder.with_name('ancien'))
    if os.name == 'nt':
        import _winapi
        _winapi.CreateJunction(str(other), str(folder))
    else:
        folder.symlink_to(other)
    assert folder.samefile(other)
    swapped.append(True)
original = type(folder).lstat
def racing(path):
    info = original(path)
    if path == folder and not swapped: swap()
    return info
if os.name != 'nt': swap()
refusal = None
with patch.object(type(folder), 'lstat', racing):
    try: returned = harness_bot._documents(['docs/été.bin'])
    except ValueError as error: refusal = str(error)
assert swapped, 'The parent was never replaced'
assert folder.is_junction() or folder.is_symlink()
if refusal is None:
    raise AssertionError('Read outside the project' if returned[0]['data'] == 'b3V0c2lkZQ==' else 'Unexpected original file')
if os.name == 'nt': assert refusal == 'Cannot verify a file inside the project.', refusal`);
    assert.equal(result.status, "ok", result.error?.evalue);
  } finally { await runtime.close(); }
});

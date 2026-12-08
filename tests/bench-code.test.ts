import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, cp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gradeNavigation, loadNavigation } from "../tools/bench-code/navigation.ts";
import { loadPatchCase, requiredTests } from "../tools/bench-code/patch-grader.ts";

const navigation = new URL("../tools/bench-code/cases/repoqa-black/manifest.json", import.meta.url).pathname;
const patch = new URL("../tools/bench-code/upstream/swe-pro-v2/instance_ansible__ansible-0ea40e09d1b35bcb69ff4d9cecf3d0defa4b36e8-v30a923fb5c164d6cd18280c02422f75e611e8fb2/manifest.json", import.meta.url).pathname;

test("RepoQA frozen real first case: corpus only candidate, syntax exact oracle, wrong and malformed outputs", async () => {
  const loaded = await loadNavigation(navigation);
  assert.equal(loaded.task.repo, "psf/black");
  assert.equal(loaded.task.datasetRevision, "e6728df0ffcd912173dce77de9a2aeaa2687f033");
  assert.equal(loaded.inputs.length, 28);
  assert.equal(loaded.inputs.reduce((n, f) => n + f.bytes, 0), 429942);
  assert.ok(loaded.inputs.every(f => f.path.endsWith(".py")));
  assert.doesNotMatch(loaded.prompt, /_merge_string_group/);
  const gold = JSON.parse(loaded.gold);
  const oracle = "```python\n" + gold.function.trimEnd() + "\n```";
  assert.equal((await gradeNavigation(oracle, loaded.gold)).status, "correct");
  // Whitespace, comments and quote style do not change AST; source semantics and docstrings do.
  assert.equal((await gradeNavigation(oracle.replace("merged_string_idx_dict", "different_name"), loaded.gold)).status, "incorrect");
  for (const answer of ["", "explanation\n" + oracle, "```python\nimport os\n```", "```python\ndef x(:\n```", oracle + oracle])
    assert.equal((await gradeNavigation(answer, loaded.gold)).status, "invalid_format");
  assert.equal((await gradeNavigation("```python\ndef malicious():\n    __import__('os')._exit(27)\n```", loaded.gold)).status, "incorrect");
});

test("SWE Pro is V2 pinned by digest and immutable verifier hashes; no vacuous test lists", async () => {
  const loaded = await loadPatchCase(patch);
  assert.equal(loaded.task.revision, "66f92766bba642462d4bbe5479e83f91f9211862");
  assert.match(loaded.task.image, /@sha256:/);
  assert.equal(requiredTests(JSON.parse(await readFile(join(loaded.root, "tests/config.json"), "utf8"))).length, 16);
  assert.throws(() => requiredTests({ fail_to_pass: [], pass_to_pass: ["p"] }), /Empty/);
  assert.throws(() => requiredTests({ fail_to_pass: "__import__('os')", pass_to_pass: ["p"] }));
});

test("both loaders reject changed corpus, prompt, verifier or traversal before execution", async () => {
  const root = await mkdtemp(join(tmpdir(), "codebench-validate-"));
  try {
    await cp(join(navigation, ".."), join(root, "navigation"), { recursive: true });
    await writeFile(join(root, "navigation/corpus/src/black/trans.py"), "tampered");
    await assert.rejects(loadNavigation(join(root, "navigation/manifest.json")), /hash mismatch/);
    await cp(join(patch, ".."), join(root, "patch"), { recursive: true });
    await writeFile(join(root, "patch/tests/test.sh"), "echo 1");
    await assert.rejects(loadPatchCase(join(root, "patch/manifest.json")), /provenance mismatch/);
    const manifest = JSON.parse(await readFile(join(root, "patch/manifest.json"), "utf8"));
    manifest.files[0].path = "../outside";
    await writeFile(join(root, "patch/manifest.json"), JSON.stringify(manifest));
    await assert.rejects(loadPatchCase(join(root, "patch/manifest.json")), /allowlist/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

import test from "node:test";
import assert from "node:assert/strict";
import { DockerScope, capturePatch } from "../tools/bench-code/docker.ts";

test("trusted Docker patch capture includes source + new files and ignores malicious candidate Git metadata", {
  skip: !process.env.CODEBENCH_TEST_IMAGE,
}, async () => {
  const image = process.env.CODEBENCH_TEST_IMAGE!;
  const scope = await DockerScope.create(), name = scope.name();
  try {
    scope.must(await scope.call(["create", "--name", name, "--platform", "linux/amd64", "--network", "none", image, "/bin/bash", "-c", "exec tail -f /dev/null"]));
    scope.must(await scope.call(["start", name]));
    scope.must(await scope.call(["exec", name, "/bin/bash", "-c",
      "printf '\n# capture-fixture\n' >> /app/lib/ansible/utils/vars.py; printf 'new fixture\n' > /app/new-fixture.txt; printf 'invalid hostile git config' > /app/.git/config; printf 'bogus' > /app/.git/HEAD"]));
    scope.must(await scope.call(["kill", name]));
    const patch = await capturePatch(scope, name, image);
    assert.match(patch, /^diff --git a\/lib\/ansible\/utils\/vars.py b\/lib\/ansible\/utils\/vars.py/m);
    assert.match(patch, /\+# capture-fixture/);
    assert.match(patch, /^diff --git a\/new-fixture.txt b\/new-fixture.txt/m);
    assert.doesNotMatch(patch, /invalid hostile git config|bogus|diff --git .*\.git\//);
  } finally { await scope.close(); }
});

test("Codex official full-access profile reads, edits and executes only inside an unprivileged mount-free Docker fixture", {
  skip: !process.env.CODEBENCH_TEST_IMAGE,
}, async () => {
  const scope = await DockerScope.create(), name = scope.name();
  try {
    scope.must(await scope.call(["create", "--name", name, "--platform", "linux/amd64", "--network", "none", "--cap-drop", "ALL",
      "--security-opt", "no-new-privileges", process.env.CODEBENCH_TEST_IMAGE!, "codex", "sandbox", "-P", ":danger-full-access", "-C", "/app", "/bin/sh", "-c",
      "test -r lib/ansible/utils/vars.py; printf 'print(42)\\n' > .codebench-probe.py; test \"$(python .codebench-probe.py)\" = 42"]));
    const execution = scope.must(await scope.call(["start", "--attach", name]));
    assert.equal(execution.exitCode, 0);
    const mounts = scope.must(await scope.call(["inspect", "--format", "{{json .Mounts}}", name]));
    assert.equal(mounts.stdout.trim(), "[]");
    const privileged = scope.must(await scope.call(["inspect", "--format", "{{.HostConfig.Privileged}}", name]));
    assert.equal(privileged.stdout.trim(), "false");
  } finally { await scope.close(); }
});

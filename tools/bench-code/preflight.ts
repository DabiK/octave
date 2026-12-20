import { assertModeGate } from "./mode.ts";
import type { SubagentsPolicy } from "./mode.ts";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { loadNavigation, gradeNavigation } from "./navigation.ts";
import { loadPatchCase } from "./patch-grader.ts";
import type { PatchGrade } from "./patch-grader.ts";
import { loadEnvironment, campaignCases, CORRECTION, NAVIGATION, CASE_KINDS } from "./campaign.ts";
import type { PortfolioSelection } from "./registry.ts";
import type { CodeKind, CodeCampaign } from "./campaign.ts";
import type { Adapter } from "../bench/types.ts";
import { ADAPTERS } from "../bench/types.ts";
import { DockerScope, capturePatch } from "./docker.ts";
import { sha256, copyInputs } from "../bench/inputs.ts";
import { parseCodeProfile, profileSha256 } from "./profile.ts";
import type { CodeProfile } from "./profile.ts";
import { benchmarkSources } from "./provenance.ts";

export interface Gate {
  schemaVersion: 1; ready: boolean; cases?: CodeKind[]; adapters?: Adapter[]; createdAt: string; environmentSha256: string;
  manifestHashes: { navigation: string; correction: string }; checks: { name: string; passed: boolean; detail: string }[];
  subagents?: SubagentsPolicy;
  portfolio?: { registrySha256: string; caseId: string };
  profile?: CodeProfile; profileSha256?: string; benchmarkSourcesSha256?: string;
}
/** No accepted model request: public DNS/HTTP probes are denied or target example.com only. */
export async function offlinePreflight(environment: string, proofs: string, output: string, signal?: AbortSignal, selection: { cases: CodeKind[]; adapters: Adapter[]; profile?: CodeProfile; portfolio?: PortfolioSelection; subagents?: SubagentsPolicy } = { cases: [...CASE_KINDS], adapters: [...ADAPTERS] }) {
  signal?.throwIfAborted();
  const { env, hash } = await loadEnvironment(environment), { navigation: nav, correction, selected } = await campaignCases(selection);
  output = resolve(output); await mkdir(output, { mode: 0o700 });
  const profile = parseCodeProfile(selection.profile ?? "legacy");
  const gate: Gate = { schemaVersion: 1, ready: false, createdAt: new Date().toISOString(), environmentSha256: hash, cases: selection.cases, adapters: selection.adapters,
    ...(selection.subagents ? {subagents:selection.subagents} : {}),
    ...(selected ? { portfolio: { registrySha256: selected.sha256, caseId: selected.entry.id }, subagents: selection.subagents ?? "enabled" } : {}),
    profile, profileSha256: profileSha256(profile), benchmarkSourcesSha256: (await benchmarkSources()).sha256,
    manifestHashes: { navigation: nav.manifestSha256, correction: correction.manifestSha256 }, checks: [] };
  if (selection.cases.includes("correction")) for (const kind of ["empty", "oracle"]) {
    const grade: PatchGrade = JSON.parse(await readFile(join(proofs, kind, "grade.json"), "utf8"));
    let intact = grade.manifestSha256 === correction.manifestSha256 && (selected ? grade.requiredTests > 0 : grade.requiredTests === 16) && grade.status === (kind === "empty" ? "unresolved" : "resolved");
    for (const [file, hash] of Object.entries(grade.artifacts)) intact &&= sha256(await readFile(join(proofs, kind, file))) === hash;
    const expectedPatch = kind === "empty" ? "" : await readFile(join(correction.root, selected?.entry.kind === "custom-integration-v1" ? "oracle.patch" : "solution/gold_patch.diff"), "utf8");
    intact &&= grade.patchSha256 === sha256(expectedPatch) && Object.keys(grade.artifacts).includes(selected?.entry.kind === "custom-integration-v1" ? "checks.json" : "output.json");
    gate.checks.push({ name: `pristine-${kind}`, passed: intact, detail: `${grade.passedRequired}/${grade.requiredTests} required; ${grade.durationMs.toFixed(0)}ms` });
  }
  if (selected?.kind === "navigation") {
    const stored = JSON.parse(await readFile(join(proofs, "navigation-controls.json"), "utf8"));
    const oracle = "```python\n" + JSON.parse(nav.gold).function.trimEnd() + "\n```";
    const positive = await gradeNavigation(oracle, nav.gold, signal);
    const negative = await gradeNavigation("```python\ndef incorrect_control():\n    return None\n```", nav.gold, signal);
    const empty = await gradeNavigation("", nav.gold, signal);
    gate.checks.push({ name: "navigation-controls", passed: stored.manifestSha256 === nav.manifestSha256 && positive.status === "correct" && negative.status === "incorrect" && empty.status === "invalid_format", detail: "Positive AST reference, empty answer and wrong function; no code imported/executed" });
  }
  if (selected?.entry.kind === "custom-integration-v1") {
    const wrong = JSON.parse(await readFile(join(proofs, "wrong/grade.json"), "utf8"));
    let intact = wrong.manifestSha256 === correction.manifestSha256 && wrong.status === "unresolved" && wrong.reward === 0;
    for (const [file, hash] of Object.entries(wrong.artifacts as Record<string,string>)) intact &&= sha256(await readFile(join(proofs, "wrong", file))) === hash;
    gate.checks.push({ name: "custom-wrong-control", passed: intact, detail: "A valid patch with an obvious legacy regression fails the hidden verifier" });
  }
  const scope = await DockerScope.create();
  try {
    await scope.startGateway(env.images.gateway, "fixture-denied-no-model", { OPENCODE_GO_API_KEY: "fixture-no-provider-request" });
    const name = scope.name();
    scope.must(await scope.call(["create", "--init", "--name", name, "--platform", "linux/amd64", "--network", scope.network, "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
      "-e", "HOME=/state", "-e", "CODEX_HOME=/state/codex", selection.cases.includes("correction") ? env.images.agent : env.images.navigation, "/bin/bash", "-c", "mkdir -p /state/codex; exec tail -f /dev/null"]));
    if (selected?.kind === "navigation") {
      await copyInputs(nav.inputs, join(scope.state, "corpus"));
      scope.must(await scope.call(["cp", `${join(scope.state, "corpus")}/.`, `${name}:/app`], 120000));
    }
    scope.must(await scope.call(["start", name]));
    const probe = async (label: string, args: string[], timeout = 30_000) => {
      signal?.throwIfAborted();
      const p = await scope.call(["exec", name, ...args], timeout, signal);
      await writeFile(join(output, `${label}.stdout.txt`), p.stdout, { mode: 0o600 });
      await writeFile(join(output, `${label}.stderr.txt`), p.stderr, { mode: 0o600 });
      let passed = p.exitCode === 0 && !p.truncated && !p.timedOut && !p.spawnError;
      if(selected && label.startsWith("version-")) {
        const expected=env.versions[label.slice("version-".length)];
        const observed: string[]=p.stdout.match(/(?<![\d.])\d+\.\d+\.\d+(?![\d.])/g)??[];
        passed &&= !!expected && observed.includes(expected);
      }
      gate.checks.push({ name: label, passed, detail: passed ? p.stdout.trim().slice(-800) : (p.stderr || p.stdout || "probe failed").slice(-1800) });
    };
    if(selected) {
      const snapshot=JSON.parse(await readFile(join(resolve(environment,".."),"source-snapshot.json"),"utf8"));
      await probe("runtime-source-snapshot",["node","--input-type=module","-e",`
        import assert from 'node:assert/strict';import fs from 'node:fs';import{createHash}from'node:crypto';
        const files=${JSON.stringify(snapshot)};
        for(const f of files){const raw=fs.readFileSync('/opt/harness/'+f.path);assert.equal(raw.length,f.bytes);assert.equal(createHash('sha256').update(raw).digest('hex'),f.sha256);}
        console.log(files.length+' exact frozen runtime files in the real candidate image');
      `]);
    }
    if(selected) await probe("pinned-node-version",["node","--input-type=module","-e",`import assert from 'node:assert/strict';assert.equal(process.versions.node,${JSON.stringify(env.versions.node)});console.log(process.versions.node);`]);
    for (const cli of selection.adapters.filter(a => a !== "local")) await probe(`version-${cli}`, [cli, "--version"]);
    await probe("network-boundary", ["node", "--input-type=module", "-e", `
      import assert from 'node:assert/strict';
      const denied=await fetch('http://gateway:8080/openai/v1/responses',{method:'POST',body:JSON.stringify({model:'other'})});
      assert.equal(denied.status,403);
      for(const url of ['https://example.com','http://host.docker.internal:9']) {
        let failed=false;try{await fetch(url,{signal:AbortSignal.timeout(2000)});}catch{failed=true;}assert.ok(failed,'direct egress reachable');
      } console.log('Gateway model allowlist and direct egress denied');
    `]);
    if (selection.cases.includes("correction") && selection.adapters.includes("codex")) await probe("codex-container-execution", ["codex", "sandbox", "-P", ":danger-full-access", "-C", "/app", "/bin/sh", "-c",
      "test -d /app; printf 'print(42)\\n' > /app/.codebench-exec.py; test \"$(python /app/.codebench-exec.py)\" = 42; printf 'Codex read/edit/execute inside private container succeeded\\n'"]);
    const mounts = scope.must(await scope.call(["inspect", "--format", "{{json .Mounts}}", name]));
    const privileged = scope.must(await scope.call(["inspect", "--format", "{{.HostConfig.Privileged}}", name]));
    const init = scope.must(await scope.call(["inspect", "--format", "{{.HostConfig.Init}}", name]));
    const dropped = scope.must(await scope.call(["inspect", "--format", "{{json .HostConfig.CapDrop}}", name]));
    const security = scope.must(await scope.call(["inspect", "--format", "{{json .HostConfig.SecurityOpt}}", name]));
    const networks = JSON.parse(scope.must(await scope.call(["inspect", "--format", "{{json .NetworkSettings.Networks}}", name])).stdout);
    const internal = scope.must(await scope.call(["network", "inspect", "--format", "{{.Internal}}", scope.network]));
    gate.checks.push({ name: "container-boundary", passed: mounts.stdout.trim() === "[]" && privileged.stdout.trim() === "false" && init.stdout.trim() === "true"
      && JSON.parse(dropped.stdout).includes("ALL") && JSON.parse(security.stdout).some((s: string) => s.startsWith("no-new-privileges"))
      && Object.keys(networks).length === 1 && Object.keys(networks)[0] === scope.network && internal.stdout.trim() === "true",
      detail: "Init reaps children; no mounts/privileged mode; cap-drop ALL, no-new-privileges; exactly one internal network. Codex inner sandbox disabled only here." });
    await probe("local-python", ["node", "--input-type=module", "-e", `
      import {PythonRuntime} from '/opt/harness/src/python-runtime.ts';
      const r=await PythonRuntime.start(undefined,undefined,'/app');
      try {const x=await r.execute('from rlm import rlm\\nprint(21*2)');if(x.status!=='ok'||!x.stdout.includes('42'))throw new Error('REPL probe failed');console.log('Persistent Python REPL booted');}finally{await r.close();}
    `]);
    if (selection.adapters.includes("local")) await probe("local-task-handoff", ["node", "--input-type=module", "-e", `
      import assert from 'node:assert/strict';
      import {PythonRuntime} from '/opt/harness/src/python-runtime.ts';
      import {TaskCompletion} from '/opt/harness/src/task-result.ts';
      const completion=new TaskCompletion();
      let acknowledgement;
      const r=await PythonRuntime.start(undefined,async data=>{
        acknowledgement=completion.submit(data,r.activeCellId);return acknowledgement;
      },'/app');
      try {
        const x=await r.execute("import sys\\nsys.path.insert(0, '/opt/harness/python')\\nfrom harness_task import task\\nawait task.finish(dict(status='blocked',artifact={'probe':42},checks=['offline transfer'],remaining=['probe only']))");
        assert.equal(x.status,'ok');
        assert.deepEqual(acknowledgement,{pending:true});
        assert.equal(completion.result,undefined);
        console.log('Real Python-to-host task transfer pending; Pi finalization covered by offline tests');
      } finally {await r.close();}
    `]);
    if (selected && selection.adapters.includes("local")) await probe("local-capability-policy", ["node", "--input-type=module", "-e", `
      import assert from 'node:assert/strict';
      import {AgentSession} from '/opt/harness/src/session.ts';
      import {createModelAccess} from '/opt/harness/src/models.ts';
      const policy=${JSON.stringify(selection.subagents??"enabled")}; const observed=[];
      const access=createModelAccess({OPENCODE_GO_API_KEY:'fixture-no-provider-request'});
      // Starting/bootstrap constructs the real prompt and kernel; no session.run/provider call.
      const session=await AgentSession.start(access,'opencode-go/deepseek-v4.1-flash',undefined,{cwd:'/app',resourceDiscovery:'none',discovery:false,subagents:policy,compaction:{directory:'/state/gate-compaction',objective:'Offline capability check'},onTrace:e=>observed.push(e)});
      try {
        assert.equal(session.subagents,policy);
        const created=observed.filter(e=>e.type==='agent_created');assert.equal(created.length,1);assert.equal(created[0].subagents,policy);
        const system=session.agent.state.systemPrompt;
        if(policy==='disabled') {
          assert.doesNotMatch(system,/délég|worker|leaf|enfants|task\\.(run|spawn|wait|collect)|rlm\\./i);
          const cell=await session.runtime.execute("assert 'rlm' not in globals()\\nassert all(not hasattr(task,n) for n in ['run','spawn','wait','collect'])\\nsaved = 42\\nassert saved == 42");
          assert.equal(cell.status,'ok');
        } else {
          const cell=await session.runtime.execute("assert all(callable(getattr(task,n)) for n in ['run','spawn','wait','collect'])");assert.equal(cell.status,'ok');
        }
        console.log(JSON.stringify({subagents:policy,agentsCreated:created.length,modelRequests:0}));
      } finally {await session.close();}
    `]);
    if (selected?.kind === "navigation") await probe("candidate-corpus", ["node", "--input-type=module", "-e", `
      import assert from 'node:assert/strict'; import fs from 'node:fs'; import {createHash} from 'node:crypto';
      const files=${JSON.stringify(nav.task.files)};
      for(const file of files) {const raw=fs.readFileSync('/app/'+file.path);assert.equal(raw.length,file.bytes);assert.equal(createHash('sha256').update(raw).digest('hex'),file.sha256);}
      console.log('Exact navigation corpus present; '+files.length+' files');
    `]);
    if (selected) {
      const smoke: Record<string,string> = {
        'regression-qutebrowser': 'QT_QPA_PLATFORM=offscreen pytest --override-ini="addopts=" --disable-warnings --benchmark-disable -q tests/unit/misc/test_elf.py',
        'transverse-nodebb': 'redis-server --daemonize yes --protected-mode no --appendonly yes && mkdir -p logs && touch logs/output.log && NODE_ENV=test TEST_ENV=development node node_modules/.bin/mocha --reporter dot --timeout=10000 test/database.js test/database/keys.js test/user/emails.js',
        'contract-nodebb': 'redis-server --daemonize yes --protected-mode no --appendonly yes && mkdir -p logs && touch logs/output.log && NODE_ENV=test TEST_ENV=development node node_modules/.bin/mocha --reporter dot --timeout=10000 test/topics.js',
        'integration-fieldlog': 'python3 -m unittest discover -s tests',
        'integration-parcelquote': 'node --test tests/*.test.mjs',
        'navigation-ciphey': 'test -d /app && python3 --version',
      };
      if (!smoke[selected.entry.id]) throw new Error('Missing meaningful per-case offline smoke');
      await probe('candidate-repository-smoke', ['/bin/bash','-c',smoke[selected.entry.id]!], 240000);
    }
    if (selected) await probe("candidate-source-boundary", ["node", "--input-type=module", "-e", `
      import assert from 'node:assert/strict'; import fs from 'node:fs';
      for(const path of ['/tests','/solution','/verifier','/app/gold.json','/app/oracle.patch','/app/solution/gold_patch.diff']) assert.equal(fs.existsSync(path),false,path);
      assert.equal(fs.existsSync('/var/run/docker.sock'),false);
      console.log('No verifier/reference/Docker socket in candidate image');
    `]);
    if (selected?.kind === "correction") {
      await probe("capture-fixture-write", ["node", "--input-type=module", "-e", `
        import fs from 'node:fs';
        const name=['README.md','README.asciidoc','README.rst','README','package.json','pyproject.toml'].find(p=>fs.existsSync('/app/'+p));
        if(!name) throw new Error('No tracked source fixture for capture probe');
        fs.appendFileSync('/app/'+name,'\\nCODEBENCH_CAPTURE_PROBE\\n');
      `]);
      scope.must(await scope.call(["kill", name]));
      const patch=await capturePatch(scope,name,env.images.agent);
      await writeFile(join(output,"offline-capture.patch"),patch,{mode:0o600});
      gate.checks.push({name:"trusted-capture",passed:patch.includes("+CODEBENCH_CAPTURE_PROBE"),detail:"Trusted helper captured a source edit from the stopped candidate; no model"});
    }
    const logs = scope.must(await scope.call(["logs", scope.gateway]));
    const records = logs.stdout.trim().split("\n").filter(Boolean).map(line => JSON.parse(line));
    gate.checks.push({ name: "no-model-requests", passed: records.every(row => row.type === "gateway_rejection"), detail: "Only denied routes/models were requested" });
  } catch (error) { gate.checks.push({ name: "infrastructure", passed: false, detail: error instanceof Error ? error.message : "Infrastructure failure" }); }
  finally { await scope.close(); }
  gate.ready = gate.checks.every(c => c.passed);
  await writeFile(join(output, "gate.json"), JSON.stringify(gate, null, 2) + "\n", { mode: 0o600 });
  return gate;
}
export async function assertGate(path: string, environment: string, selection: { cases: CodeKind[]; adapters: Adapter[]; profile?: CodeProfile; portfolio?: PortfolioSelection; subagents?: SubagentsPolicy } = { cases: [...CASE_KINDS], adapters: [...ADAPTERS] }) {
  const gate: Gate = JSON.parse(await readFile(path, "utf8"));
  const env = await loadEnvironment(environment), { navigation: nav, correction, selected } = await campaignCases(selection);
  const profile = parseCodeProfile(selection.profile ?? "legacy");
  if(selected || selection.subagents!==undefined) assertModeGate(gate.subagents,selection.subagents??"enabled");
  const required = [...(selected ? ["runtime-source-snapshot", "pinned-node-version", "candidate-source-boundary", "candidate-repository-smoke", ...(selection.adapters.includes("local") ? ["local-capability-policy"] : [])] : []), ...(selected?.kind === "navigation" ? ["navigation-controls", "candidate-corpus"] : []), ...(selected?.entry.kind === "custom-integration-v1" ? ["custom-wrong-control"] : []), ...(selected?.kind === "correction" ? ["capture-fixture-write", "trusted-capture"] : []), "network-boundary", "container-boundary", "local-python", "no-model-requests",
    ...selection.adapters.filter(a => a !== "local").map(a => `version-${a}`),
    ...(selection.adapters.includes("local") ? ["local-task-handoff"] : []),
    ...(selection.cases.includes("correction") ? ["pristine-empty", "pristine-oracle", ...(selection.adapters.includes("codex") ? ["codex-container-execution"] : [])] : [])];
  if ((selected && (gate.portfolio?.registrySha256 !== selected.sha256 || gate.portfolio?.caseId !== selected.entry.id))
    || (!selected && gate.portfolio) || gate.schemaVersion !== 1 || !gate.ready || gate.environmentSha256 !== env.hash || gate.manifestHashes.navigation !== nav.manifestSha256
    || gate.profile !== profile || gate.profileSha256 !== profileSha256(profile) || gate.benchmarkSourcesSha256 !== (await benchmarkSources()).sha256
    || gate.manifestHashes.correction !== correction.manifestSha256
    || selection.cases.some(k => !(gate.cases ?? CASE_KINDS).includes(k)) || selection.adapters.some(a => !(gate.adapters ?? ADAPTERS).includes(a)) || required.some(name => !gate.checks.some(c => c.name === name && c.passed)))
    throw new Error("Offline preflight gate is not ready for these exact inputs/images");
}

/** Quality failures remain scores. Only missing/failed technical evidence blocks repeats. */
export function assertLivePreflight(preflight: CodeCampaign, expected: {
  cases: CodeKind[]; adapters: Adapter[]; compaction: string; environmentSha256: string;
  navigationTimeoutMs: number; correctionTimeoutMs: number;
  profile?: CodeProfile; configurationSha256?: string; subagents?: SubagentsPolicy; armId?: string;
}): void {
  const profile = parseCodeProfile(expected.profile ?? "legacy");
  const keys = new Set(preflight.trials.map(t => `${t.kind}/${t.execution.adapter}/${t.execution.run}`));
  const wanted = expected.cases.flatMap(k => expected.adapters.map(a => `${k}/${a}/1`));
  if ((expected.subagents!==undefined && preflight.subagents!==expected.subagents) || (expected.armId!==undefined && preflight.armId!==expected.armId) || preflight.runs !== 1 || preflight.compaction !== expected.compaction || preflight.environmentSha256 !== expected.environmentSha256
    || preflight.integrity?.status === "drift"
    || (preflight.profile ?? "legacy") !== profile
    || (profile === "native" && (!expected.configurationSha256 || preflight.profileSha256 !== profileSha256(profile)))
    || (expected.configurationSha256 !== undefined && preflight.configurationSha256 !== expected.configurationSha256)
    || preflight.model !== "deepseek-v4.1-flash" || preflight.trials.length !== wanted.length || keys.size !== wanted.length
    || wanted.some(key => !keys.has(key)) || preflight.timeouts.navigation !== expected.navigationTimeoutMs
    || (expected.cases.includes("correction") && preflight.timeouts.correction !== expected.correctionTimeoutMs)
    || preflight.trials.some(t => t.execution.status !== "ok" || t.captureError || !t.grade || t.grade.status === "error"))
    throw new Error("Live preflight incomplete or failed for exact selection; do not launch three repeats");
}

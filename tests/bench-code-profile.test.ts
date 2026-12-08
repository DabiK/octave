import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { normalizeContext } from "@earendil-works/pi-ai";
import { createModelAccess, DEFAULT_MODEL } from "../src/models.ts";
import { benchmarkAccess } from "../tools/bench-code/model-access.ts";
import { parseCodeProfile, profileSessionOptions, profileSha256 } from "../tools/bench-code/profile.ts";
import { configurationIdentity, benchmarkSources } from "../tools/bench-code/provenance.ts";
import { assertLivePreflight } from "../tools/bench-code/preflight.ts";
import type { CodeCampaign } from "../tools/bench-code/campaign.ts";

test("native codebench worker: root and child exceed 32 calls, native payload, natural final answer", { timeout: 15000 }, () => {
  const root = mkdtempSync(join(tmpdir(), "codebench-native-fixture-")), fixture = join(root, "fetch.mjs");
  writeFileSync(fixture, `import fs from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
const open=fs.openSync;
fs.openSync=(path,...args)=>open(path==='/state/local-trace.jsonl'?process.env.OFFLINE_TRACE:path,...args);
syncBuiltinESMExports();
const counts=new Map();
globalThis.fetch=async(input,init)=>{
 const body=JSON.parse(init.body), session=new Headers(init.headers).get('x-opencode-session');
 const n=(counts.get(session)??0)+1;counts.set(session,n);
 const parent=body.messages.some(m=>m.role==='user'&&JSON.stringify(m.content).includes('parent-loop'));
 console.log(JSON.stringify({type:'fixture_payload',session,parent,n,maxTokens:body.max_tokens}));
 const code=parent&&n===1?"h = await rlm.spawn('child-loop', name='loop')\\nrow, = await rlm.collect(h, timeout_ms=10000)\\nassert row.status == 'done', row":"0";
 const delta=n===36?{role:'assistant',content:'done'}:{role:'assistant',tool_calls:[{index:0,id:'call-'+n,type:'function',function:{name:'python_repl',arguments:JSON.stringify({code})}}]};
 const chunk={id:'offline',object:'chat.completion.chunk',created:0,model:body.model,choices:[{index:0,delta,finish_reason:n===36?'stop':'tool_calls'}]};
 return new Response('data: '+JSON.stringify(chunk)+'\\n\\ndata: [DONE]\\n\\n',{headers:{'content-type':'text/event-stream'}});
};`);
  try {
    const result = spawnSync(process.execPath, ["--import", fixture, resolve("tools/bench-code/local-worker.ts"), DEFAULT_MODEL], {
      cwd: root, encoding: "utf8", timeout: 12000, input: "parent-loop",
      env: { ...process.env, CODEBENCH_PROFILE: "native", CODEBENCH_COMPACTION: "off", CODEBENCH_TRIAL_ID: "offline-native",
        OPENCODE_GO_API_KEY: "test-only", OPENCODE_API_KEY: "", OFFLINE_TRACE: join(root, "trace.jsonl") },
    });
    assert.ifError(result.error); assert.equal(result.status, 0, result.stdout + result.stderr);
    const events = result.stdout.trim().split("\n").map(line => JSON.parse(line));
    const requests = events.filter(e => e.type === "fixture_payload");
    assert.equal(requests.length, 72); assert.equal(requests.filter(e => e.parent).length, 36);
    const nativeMax = createModelAccess({ OPENCODE_GO_API_KEY: "test-only" }).resolve(DEFAULT_MODEL).maxTokens;
    assert.ok(requests.every(e => e.maxTokens === nativeMax));
    assert.equal(events.find(e => e.type === "benchmark_profile").policy.localMaxModelCallsPerAgent, null);
    assert.equal(events.find(e => e.type === "result").answer, "done");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("native preserves explicit compaction budget; policy and exact preflight fingerprints cannot mix", async t => {
  assert.throws(() => parseCodeProfile("automatic"));
  assert.deepEqual(profileSessionOptions("native"), {});
  assert.deepEqual(profileSessionOptions("legacy"), { maxModelCalls: 32 });
  const budgets: number[] = [];
  t.mock.method(globalThis, "fetch", async (_input: unknown, init?: RequestInit) => {
    budgets.push(JSON.parse(String(init?.body)).max_tokens);
    return new Response(JSON.stringify({ error: { message: "controlled" } }), { status: 400, headers: { "content-type": "application/json" } });
  });
  const access = benchmarkAccess(createModelAccess({ OPENCODE_GO_API_KEY: "test-only" }), DEFAULT_MODEL, "native");
  const context = normalizeContext({ messages: [{ role: "user", content: "offline-budget", timestamp: 0 }] });
  for (const maxTokens of [undefined, 1000, 9000]) {
    const stream = await access.stream(access.resolve(DEFAULT_MODEL), context, { maxTokens, maxRetries: 0 });
    assert.equal((await stream.result()).stopReason, "error");
  }
  assert.deepEqual(budgets, [access.resolve(DEFAULT_MODEL).maxTokens, 1000, 9000]);
  const sources = await benchmarkSources(), identity = configurationIdentity("native", sources.sha256, { fixture: true });
  const expected = { cases: ["navigation"] as ["navigation"], adapters: ["local"] as ["local"], compaction: "on", environmentSha256: "hash",
    navigationTimeoutMs: 900000, correctionTimeoutMs: 900000, profile: "native" as const, configurationSha256: identity.configurationSha256 };
  const data = { ...identity, runs: 1, compaction: "on", environmentSha256: "hash", model: "deepseek-v4.1-flash",
    timeouts: { navigation: 900000, correction: 900000 }, trials: [{ kind: "navigation", execution: { adapter: "local", run: 1, status: "ok" }, captureError: null, grade: { status: "incorrect" } }] } as CodeCampaign;
  assertLivePreflight(data, expected);
  assert.throws(() => assertLivePreflight({ ...data, integrity: { status: "drift", error: "fixture" } }, expected));
  assert.throws(() => assertLivePreflight({ ...data, profile: "legacy" }, expected));
  assert.throws(() => assertLivePreflight({ ...data, profileSha256: profileSha256("legacy") }, expected));
  assert.throws(() => assertLivePreflight(data, { ...expected, configurationSha256: "drift" }));
  assert.throws(() => assertLivePreflight(data, { ...expected, configurationSha256: undefined }));
  assert.notEqual(identity.configurationSha256, configurationIdentity("native", "changed-source", { fixture: true }).configurationSha256);
});

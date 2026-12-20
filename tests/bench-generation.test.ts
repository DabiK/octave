import assert from "node:assert/strict";
import test from "node:test";
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { normalizeContext } from "@earendil-works/pi-ai";
import { createModelAccess, DEFAULT_MODEL } from "../src/models.ts";
import { benchmarkAccess } from "../tools/bench-code/model-access.ts";

// Real workers, Pi serialization and Python; only HTTP and the container's trace path are replaced.
test("deux workers bench : profil réel 4096 / 32 principal et enfants, sans réseau ni Docker", { timeout: 15000 }, () => {
  const root = mkdtempSync(join(tmpdir(), "harness-bench-profile-"));
  const cwd = join(root, "candidate");
  const home = join(root, "home");
  const skillDir = join(cwd, ".agents/skills/report");
  mkdirSync(skillDir, { recursive: true });
  mkdirSync(home);
  writeFileSync(join(cwd, "AGENTS.md"), "BENCH_RESOURCE_PROJECT");
  writeFileSync(join(skillDir, "SKILL.md"), "---\nname: report\ndescription: BENCH_RESOURCE_SKILL\n---\n");
  writeFileSync(join(home, "AGENTS.md"), "BENCH_RESOURCE_HOME");
  writeFileSync(join(home, "settings.json"), "{bad json");
  const fixture = join(root, "fetch.mjs");
  writeFileSync(fixture, `import fs from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
// Simulate an enabled installation without modifying the developer's checkout.
const stat=fs.statSync, read=fs.readFileSync;
const marker=path=>String(path).endsWith('/.harness-state/discovery/enabled.json');
fs.statSync=(path,...args)=>marker(path)?{isFile:()=>true,size:28}:stat(path,...args);
fs.readFileSync=(path,...args)=>marker(path)?'{"version":1,"enabled":true}':read(path,...args);
const open=fs.openSync;
fs.openSync=(path,...args)=>open(path==='/state/local-trace.jsonl'?process.env.OFFLINE_TRACE:path,...args);
syncBuiltinESMExports();
const counts=new Map();
globalThis.fetch=async(input,init)=>{
  const body=JSON.parse(init.body), session=new Headers(init.headers).get('x-opencode-session');
  const n=(counts.get(session)??0)+1;counts.set(session,n);
  const parent=body.messages.some(m=>m.role==='user'&&JSON.stringify(m.content).includes('parent-loop'));
  const hasResources=body.messages.some(m=>/BENCH_RESOURCE_|available_skills|discover\\(/.test(JSON.stringify(m.content)));
  console.log(JSON.stringify({type:'fixture_payload',session,parent,n,hasResources,maxTokens:body.max_tokens,url:String(input)}));
  const code=parent&&n===1?"h = await task.spawn('child-loop', name='loop')\\nrow = await task.wait(h, timeout=10)\\nassert row.status == 'error', row":"0";
  const chunk={id:'offline',object:'chat.completion.chunk',created:0,model:body.model,choices:[{index:0,delta:{role:'assistant',tool_calls:[{index:0,id:'call-'+n,type:'function',function:{name:'python_repl',arguments:JSON.stringify({code})}}]},finish_reason:'tool_calls'}]};
  return new Response('data: '+JSON.stringify(chunk)+'\\n\\ndata: [DONE]\\n\\n',{headers:{'content-type':'text/event-stream'}});
};`);
  try {
    for (const worker of ["bench", "bench-code"]) {
      const result = spawnSync(process.execPath, ["--import", fixture, resolve(`tools/${worker}/local-worker.ts`), DEFAULT_MODEL], {
        cwd, encoding: "utf8", timeout: 6000, input: "parent-loop",
        env: { ...process.env, HOME: home, PI_CODING_AGENT_DIR: home, OPENCODE_GO_API_KEY: "test-only", OPENCODE_API_KEY: "", CODEBENCH_TRIAL_ID: "offline-profile",
          CODEBENCH_COMPACTION: "off", OFFLINE_TRACE: join(root, "code-trace.jsonl") },
      });
      assert.ifError(result.error);
      assert.equal(result.status, 1, result.stdout + result.stderr);
      const events = result.stdout.trim().split("\n").map(line => JSON.parse(line));
      const payloads = events.filter(e => e.type === "fixture_payload");
      assert.equal(payloads.length, 64, result.stdout + result.stderr);
      assert.equal(payloads.filter(e => e.parent).length, 32);
      assert.equal(payloads.filter(e => !e.parent).length, 32);
      assert.equal(new Set(payloads.map(e => e.session)).size, 2);
      assert.ok(payloads.every(e => e.maxTokens === 4096 && !e.hasResources));
      assert.ok(payloads.every(e => e.url === (worker === "bench-code" ? "http://gateway:8080/openai/v1/chat/completions"
        : "https://opencode.ai/inference/go/openai/v1/chat/completions")));
      assert.match(events.find(e => e.type === "error")?.message ?? "", /Per-agent model call limit reached/);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("profil codebench : plafond explicite 4096, synthèse 1000 préservée et demande 9000 bornée", async t => {
  const budgets: number[] = [];
  t.mock.method(globalThis, "fetch", async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    budgets.push(JSON.parse(await new Request(input, init).text()).max_tokens);
    return new Response(JSON.stringify({ error: { message: "controlled" } }), { status: 400, headers: { "content-type": "application/json" } });
  });
  const access = benchmarkAccess(createModelAccess({ OPENCODE_GO_API_KEY: "test-only" }), DEFAULT_MODEL);
  const context = normalizeContext({ messages: [{ role: "user", content: "offline-budget", timestamp: 0 }] });
  for (const maxTokens of [undefined, 1000, 9000]) {
    const stream = await access.stream(access.resolve(DEFAULT_MODEL), context, { maxTokens, maxRetries: 0 });
    assert.equal((await stream.result()).stopReason, "error");
  }
  assert.deepEqual(budgets, [4096, 1000, 4096]);
});

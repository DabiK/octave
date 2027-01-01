import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import test from "node:test";
import type { TestContext } from "node:test";
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import "./fixtures/terminal.ts";
import { alive, http, until } from "./fixtures/service.ts";

function privateLogRoot(t: TestContext): string {
  const root = mkdtempSync(join(tmpdir(), "harness-cli-logs-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function cli(args: string[]) {
  const logs = mkdtempSync(join(tmpdir(), "harness-cli-logs-"));
  try {
    return spawnSync(process.execPath, ["--env-file-if-exists=.env.local", "src/cli.ts", ...args], {
      encoding: "utf8",
      // Les valeurs explicites priment sur le fichier natif et la configuration du shell.
      env: { ...process.env, HARNESS_AUTH_DIR: join(logs, "auth"), HARNESS_SESSION_LOG_DIR: logs, OPENAI_API_KEY: "", OPENCODE_GO_API_KEY: "", OPENCODE_API_KEY: "", PI_MODEL: "" },
      timeout: 5000,
    });
  } finally { rmSync(logs, { recursive: true, force: true }); }
}

test("l'aide est disponible sans clé et sort sur stdout", () => {
  const result = cli(["--help"]);
  assert.ifError(result.error);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /Usage/);
  assert.match(result.stdout, /default opencode-go\/deepseek-v4\.1-flash/);
  assert.match(result.stdout, /the main agent and all children request medium reasoning/);
  assert.match(result.stdout, /npm run chat/);
  assert.doesNotMatch(result.stderr, /\[error\]/);
});

test("chat CLI offline : SIGINT/SIGTERM/SIGHUP ferment Python au repos et pendant un appel intercepté", { timeout: 25000, skip: process.platform === "win32" }, async () => {
  const root = mkdtempSync(join(tmpdir(), "harness-chat-signals-"));
  const fixture = join(root, "fetch.mjs");
  writeFileSync(fixture, `globalThis.fetch = async (_url, options) => {
    process.stderr.write('TEST-FETCH-READY\\n');
    return new Promise((_resolve, reject) => options.signal.addEventListener('abort', () => reject(new Error('offline abort')), {once:true}));
  };`);
  try {
    for (const active of [false, true]) for (const [signal, expected] of [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]] as const) {
      const child = spawn(process.execPath, ["--import", fixture, "src/cli.ts", "--chat"], {
        env: { ...process.env, HARNESS_AUTH_DIR: join(root, "auth"), HARNESS_SESSION_LOG_DIR: join(root, "sessions"), PI_MODEL: "opencode-go/deepseek-v4.1-flash", OPENCODE_GO_API_KEY: "test-only", OPENCODE_API_KEY: "" },
        stdio: ["pipe", "pipe", "pipe"],
      });
      const exit = once(child, "close");
      let stderr = "", stdout = "";
      const ready = new Promise<void>(resolve => {
        child.stderr.on("data", chunk => {
          stderr += chunk.toString();
          if (active && stderr.includes("TEST-FETCH-READY")) resolve();
        });
        child.stdout.on("data", chunk => {
          stdout += chunk.toString();
          if (!active && stdout.includes("OCTAVE")) resolve();
        });
      });
      const watchdog = setTimeout(() => child.kill("SIGKILL"), 5000);
      try {
        if (active) child.stdin.write("attendre offline\n");
        await Promise.race([ready, exit.then(() => { throw new Error(`CLI ended before readiness: ${stderr}`); })]);
        const pids = execFileSync("ps", ["-axo", "pid=,ppid="], { encoding: "utf8" }).trim().split("\n")
          .map(line => line.trim().split(/\s+/).map(Number)).filter(([, ppid]) => ppid === child.pid).map(([pid]) => pid!);
        assert.ok(pids.length && pids.every(Number.isSafeInteger));
        child.kill(signal);
        const [code, exitSignal] = await exit;
        assert.equal(exitSignal, null);
        assert.equal(code, expected, stderr);
        assert.doesNotMatch(stderr, /\[error\]/);
        assert.match(stdout, /Chat cancelled/);
        assert.doesNotMatch(stdout, /Turn · |Session · /);
        for (const pid of pids) assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
      } finally { clearTimeout(watchdog); child.kill("SIGKILL"); }
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

/** Un modèle qui lance une commande de fond par l'agent, puis conclut ; « attends » ne reçoit pas de réponse. La commande écrit son PID, aussi celui de son groupe. */
const BACKGROUND = `globalThis.fetch = async (_url, options) => {
  const body = typeof options?.body === "string" ? JSON.parse(options.body) : undefined;
  if (!body?.messages) return Response.json({ data: [] });
  if (JSON.stringify(body.messages.at(-1)).includes("attends")) return new Promise((_resolve, reject) => options.signal.addEventListener("abort", () => reject(new Error("arrêt")), { once: true }));
  const choice = body.messages.at(-1).role === "tool" ? { delta: { role: "assistant", content: "commande lancée" }, finish_reason: "stop" }
    : { delta: { role: "assistant", tool_calls: [{ index: 0, id: "appel", type: "function", function: { name: "python_repl",
      arguments: JSON.stringify({ code: 'fond = await process.start("echo $$ > fond.tmp && mv fond.tmp fond.pid && exec sleep 600")' }) } }] }, finish_reason: "tool_calls" };
  return new Response("data: " + JSON.stringify({ id: "essai", object: "chat.completion.chunk", created: 0, model: body.model, choices: [{ index: 0, ...choice }] })
    + "\\n\\ndata: [DONE]\\n\\n", { headers: { "content-type": "text/event-stream" } });
};`;

/** Projet jetable, et l'environnement d'une CLI hors ligne qui y écrit son journal. */
function offlineProject(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "harness-cli-terminal-")), sessions = join(root, "sessions");
  writeFileSync(join(root, "modele.mjs"), BACKGROUND);
  const session = () => existsSync(sessions) ? readdirSync(sessions).map(id => join(sessions, id))[0] : undefined;
  const read = (name: string) => { const directory = session(), path = directory && join(directory, name); return path && existsSync(path) ? readFileSync(path, "utf8") : undefined; };
  t.after(() => {
    // Seulement si l'essai échoue : le moteur, puis la commande de fond.
    for (const pid of [JSON.parse(read("session.json") ?? "{}").pid, -Number(existsSync(join(root, "fond.pid")) && readFileSync(join(root, "fond.pid"), "utf8"))])
      if (pid) try { process.kill(pid, "SIGKILL"); } catch { /* Déjà fini. */ }
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  });
  return { root, read, count: (type: string) => (read("events.jsonl") ?? "").split(`"type":"${type}"`).length - 1, pid: () => JSON.parse(read("session.json")!).pid as number,
    env: { ...process.env, HOME: root, HARNESS_AUTH_DIR: join(root, "auth"), HARNESS_SESSION_LOG_DIR: sessions, NODE_OPTIONS: `--import=${join(root, "modele.mjs")}`, TERM: "xterm-256color",
      PI_MODEL: "opencode-go/deepseek-v4.1-flash", OPENCODE_GO_API_KEY: "test-only", OPENCODE_API_KEY: "", OPENAI_API_KEY: "" } };
}

// Le shell transmet SIGHUP à tout le groupe de la commande, sauf s'il l'ignore : la CLI n'apprend alors la fermeture que par une lecture ou une écriture refusée.
for (const [title, setup, mode] of [["un chat en plein tour", "", "--chat"], ["un chat que son shell ne prévient pas", "trap '' HUP; ", "--chat"], ["un moteur", "", "--serve"], ["un moteur relié à un tube", "", "--serve 2>&1 | cat"]] as const)
test(`fermer la fenêtre du terminal arrête proprement ${title}, commandes de fond comprises`, { timeout: 60_000, skip: process.platform === "win32" }, async t => {
  const project = offlineProject(t);
  const terminal = spawn(resolve(".venv/bin/python"), ["-c", "import pty; pty.spawn(['/bin/bash', '--norc', '--noprofile', '-i'])"], { cwd: project.root, env: project.env, stdio: ["pipe", "pipe", "ignore"] });
  t.after(() => { terminal.kill("SIGKILL"); });
  let output = "";
  terminal.stdout.on("data", chunk => { output += chunk; });
  const type = (text: string) => { terminal.stdin.write(`${text}\r`); };
  type(`${setup}'${process.execPath}' '${resolve("src/cli.ts")}' ${mode}`);
  let background: number | undefined;
  if (mode === "--chat") {
    await until(() => /⠶.*ready/.test(output), "chat prêt");
    type("lance le serveur");
    await until(() => project.count("resume_saved") === 1, "tour fini");
    background = Number(readFileSync(join(project.root, "fond.pid"), "utf8"));
    assert.ok(alive(background));
    type("attends");
    await until(() => project.count("turn_started") === 2 && project.count("model_started") === 3, "tour en cours");
  } else await until(() => project.read("engine.json"), "moteur prêt");
  terminal.kill("SIGKILL");
  await until(() => !alive(project.pid()), "arrêt de la CLI");
  assert.equal(project.count("session_finished"), 1);
  assert.equal(project.read("engine.json"), undefined);
  if (background) assert.equal(alive(background), false, "la commande de fond ne survit pas au terminal");
});

test("un moteur lancé par nohup, sans sortie sur un terminal, ignore SIGHUP et s'arrête par SIGTERM", { timeout: 60_000, skip: process.platform === "win32" }, async t => {
  const project = offlineProject(t);
  const engine = spawn("nohup", [process.execPath, resolve("src/cli.ts"), "--serve"], { cwd: project.root, env: project.env, stdio: "ignore" });
  const exit = once(engine, "exit");
  await until(() => project.read("engine.json"), "moteur prêt");
  engine.kill("SIGHUP");
  // Le signal précède la requête : un moteur qu'il aurait arrêté n'y répondrait plus.
  assert.equal((await http(JSON.parse(project.read("engine.json")!).url.replace("ws:", "http:"))).status, 404);
  engine.kill("SIGTERM");
  assert.deepEqual(await exit, [143, null]);
  assert.deepEqual(project.read("events.jsonl")!.trim().split("\n").map(line => JSON.parse(line)).filter(event => event.type === "session_cancelled").map(event => event.data.reason.text), ["SIGTERM"]);
});

test("journal CLI : medium par défaut et adaptations de Pi, avec transport entièrement intercepté", () => {
  const root = mkdtempSync(join(tmpdir(), "harness-cli-thinking-"));
  const fixture = join(root, "fetch.mjs");
  writeFileSync(fixture, `globalThis.fetch = async () => new Response(JSON.stringify({error:{message:'controlled-test-response',type:'test_error'}}), {status:400,headers:{'content-type':'application/json'}});`);
  try {
    for (const [selector, effective] of [["opencode-go/deepseek-v4.1-flash", "high"], ["openai/gpt-4.1-mini", "off"], ["openai/gpt-6.2-sol", "medium"]]) {
      const result = spawnSync(process.execPath, ["--import", fixture, "src/cli.ts", "test offline"], {
        encoding: "utf8", timeout: 5000,
        env: { ...process.env, HARNESS_AUTH_DIR: join(root, "auth"), HARNESS_SESSION_LOG_DIR: join(root, "sessions"), PI_MODEL: selector, OPENAI_API_KEY: "test-openai", OPENCODE_GO_API_KEY: "test-go", OPENCODE_API_KEY: "" },
      });
      assert.ifError(result.error);
      assert.equal(result.status, 1);
      assert.equal(result.stdout, "");
      assert.ok(result.stderr.includes(`agent=main model=${selector} requested=medium effective=${effective}`), result.stderr);
      if (effective === "medium") assert.doesNotMatch(result.stderr, /medium is unavailable/);
      else assert.match(result.stderr, new RegExp(`medium is unavailable.*Level selected by Pi: ${effective}`));
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("la clé absente bloque la CLI avant le fournisseur et laisse stdout vide", () => {
  const result = cli(["Analyse les documents locaux."]);
  assert.ifError(result.error);
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /Missing OPENCODE_GO_API_KEY or OPENCODE_API_KEY/);
  assert.doesNotMatch(result.stderr, /\[agent_start\]/);
});

test("one-shot avec clé API : aucun stockage OAuth requis sans connexion enregistrée", t => {
  const root = privateLogRoot(t);
  const blocked = join(root, "not-a-directory"), fixture = join(root, "offline.mjs");
  writeFileSync(blocked, "fixture");
  writeFileSync(fixture, `globalThis.fetch = async () => { process.stderr.write('OFFLINE-PROVIDER-REACHED\\n'); return Response.json({error:{message:'controlled'}},{status:400}); };`);
  const result = spawnSync(process.execPath, ["--import", fixture, "src/cli.ts", "test offline"], {
    encoding: "utf8", timeout: 5000,
    env: { ...process.env, HARNESS_SESSION_LOG_DIR: join(root, "logs"), HARNESS_AUTH_DIR: blocked,
      PI_MODEL: "openai/gpt-4.1-mini", OPENAI_API_KEY: "sk-fixture-only" },
  });
  assert.ifError(result.error);
  assert.equal(result.status, 1, "controlled provider rejection");
  assert.match(result.stderr, /OFFLINE-PROVIDER-REACHED/);
  assert.doesNotMatch(result.stderr, /Harness credential storage unavailable/);
});

test("le catalogue est consultable sans clé et sans démarrer Python", () => {
  const result = cli(["--models"]);
  assert.ifError(result.error);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /openai\/gpt-4\.1-mini/);
  assert.match(result.stdout, /opencode-go\/deepseek-v4-pro/);
  assert.match(result.stdout, /opencode-go\/deepseek-v4\.1-flash/);
  assert.doesNotMatch(result.stderr, /\[error\]|\[model\]|\[tool\]/);
});

test("un modèle inconnu ou un fournisseur non configuré échoue avant le kernel", t => {
  const logs = privateLogRoot(t);
  for (const [selector, expected] of [["openai/does-not-exist", /Unknown model/], ["cohere/large", /Provider cohere is not configured/]] as const) {
    const result = spawnSync(process.execPath, ["src/cli.ts", "demande"], {
      encoding: "utf8", env: { ...process.env, HARNESS_AUTH_DIR: join(logs, "auth"), HARNESS_SESSION_LOG_DIR: logs, OPENAI_API_KEY: "test-only", PI_MODEL: selector }, timeout: 5000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, expected);
    assert.doesNotMatch(result.stderr, /\[model\]|\[tool\]/);
  }
});

test("la CLI exige la clé du fournisseur choisi sans utiliser celle de l'autre", t => {
  const logs = privateLogRoot(t);
  for (const [selector, openai, go, expected] of [
    ["opencode-go/deepseek-v4-pro", "test-openai", "", /Missing OPENCODE_GO_API_KEY or OPENCODE_API_KEY/],
    ["openai/gpt-4.1-mini", "", "test-go", /OPENAI_API_KEY is missing/],
  ] as const) {
    const result = spawnSync(process.execPath, ["src/cli.ts", "demande"], {
      encoding: "utf8", timeout: 5000,
      env: { ...process.env, HARNESS_AUTH_DIR: join(logs, "auth"), HARNESS_SESSION_LOG_DIR: logs, OPENAI_API_KEY: openai, OPENCODE_GO_API_KEY: go, OPENCODE_API_KEY: "", PI_MODEL: selector },
    });
    assert.ifError(result.error);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, expected);
    assert.doesNotMatch(result.stderr, /\[model\]|\[tool\]/);
  }
});

test("CLI one-shot et chat : aucune deadline de tâche avec 600s simulées après les en-têtes SSE", { timeout: 10000 }, async t => {
  const root = privateLogRoot(t);
  const fixture = join(root, "clock-fetch.mjs");
  writeFileSync(fixture, `import {mock} from 'node:test';
mock.timers.enable({apis:['setTimeout']});
globalThis.fetch=async(_input,init)=>{
  const body=JSON.parse(init.body);
  return new Response(new ReadableStream({start(controller){
    setImmediate(()=>{
      mock.timers.tick(600001);
      const aborted=init.signal.aborted;
      mock.timers.reset();
      if(aborted){controller.error(new Error('unexpected-task-deadline'));return;}
      const chunk={id:'offline',object:'chat.completion.chunk',created:0,model:body.model,choices:[{index:0,delta:{role:'assistant',content:'offline-complete'},finish_reason:'stop'}]};
      controller.enqueue(new TextEncoder().encode('data: '+JSON.stringify(chunk)+'\\n\\ndata: [DONE]\\n\\n'));
      controller.close();
    });
  }}),{headers:{'content-type':'text/event-stream'}});
};`);
  for (const chat of [false, true]) {
    const result = spawnSync(process.execPath, ["--import", fixture, "src/cli.ts", chat ? "--chat" : "offline"], {
      encoding: "utf8", timeout: 5000, input: chat ? "offline\n/exit\n" : undefined,
      env: { ...process.env, HARNESS_AUTH_DIR: join(root, "auth"), HARNESS_SESSION_LOG_DIR: join(root, "sessions"), PI_MODEL: "opencode-go/deepseek-v4.1-flash", OPENCODE_GO_API_KEY: "test-only", OPENCODE_API_KEY: "" },
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr + result.stdout);
    assert.match(result.stdout, /offline-complete/);
    if (!chat) assert.equal(result.stdout, "offline-complete\n");
    assert.doesNotMatch(result.stderr, /[Tt]imed out|[Tt]imeout|\[error\]/);
  }
});

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { Readable, Writable } from "node:stream";
import test from "node:test";
import type { TestContext } from "node:test";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { runChat } from "../src/chat.ts";
import { createModelAuth } from "../src/model-auth.ts";
import { createModelAccess } from "../src/models.ts";
import { AgentSession } from "../src/session.ts";

const openai = "openai/gpt-6.2-sol";
const go = "opencode-go/deepseek-v4.1-flash";
const oauth = { type: "oauth", access: "fixture-access-initial", refresh: 'fixture-refresh-initial"\\ suite',
  expires: Date.now() + 3_600_000, clientId: "fixture-client-public", scopes: ["chatgpt.tokens.use.direct"] };
const escaped = (value: string) => JSON.stringify(value).slice(1, -1);

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "harness-connexion-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const auth = join(root, "auth"), authFile = join(auth, "auth.json"), logs = join(root, "logs"), preload = join(root, "offline.mjs");
  mkdirSync(auth, { mode: 0o700 });
  const env = { ...process.env, HOME: root, HARNESS_AUTH_DIR: auth, HARNESS_SESSION_LOG_DIR: logs, PI_MODEL: openai,
    OPENAI_API_KEY: "", OPENCODE_GO_API_KEY: "", OPENCODE_API_KEY: "" };
  return { root, auth, authFile, logs, env,
    cli(args: string[], script: string, input?: string) {
      writeFileSync(preload, `import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
const requestOf = (input, init) => new Request(input, init);
function respond(content, id = "offline") {
  const item = typeof content === "string"
    ? { type: "message", id: "msg_" + id, role: "assistant", content: [{ type: "output_text", text: content }] }
    : { type: "function_call", id: "fc_" + id, call_id: "call_" + id, name: "python_repl", arguments: JSON.stringify(content) };
  const events = [{ type: "response.output_item.done", output_index: 0, item },
    { type: "response.completed", response: { id: "resp_" + id, status: "completed", output: [item] } }];
  return new Response(events.map(event => "data: " + JSON.stringify(event) + "\\n\\n").join(""), { headers: { "content-type": "text/event-stream" } });
}
${script}`);
      const result = spawnSync(process.execPath, ["--import", preload, "src/cli.ts", ...args], { encoding: "utf8", env, input, timeout: 8000 });
      assert.ifError(result.error);
      return result;
    },
    events() { return readFileSync(join(logs, readdirSync(logs)[0]!, "events.jsonl"), "utf8"); },
  };
}

function assertMasked(text: string, values: readonly string[]) {
  for (const value of values) {
    // Le journal persiste aussi les chaînes qui contiennent déjà du JSON.
    const variants = [value, escaped(value), escaped(escaped(value)), escaped(escaped(escaped(value)))];
    assert.ok(variants.every(variant => !text.includes(variant)), `Secret présent (${value})`);
  }
}

test("un jeton OAuth lu par une cellule est masqué dans le journal", t => {
  const f = fixture(t);
  const idToken = "fixture-id-initial", apiKey = "fixture-api-stored";
  writeFileSync(f.authFile, JSON.stringify({ openai: { ...oauth, id_token: idToken }, "opencode-go": { type: "api_key", key: apiKey } }), { mode: 0o600 });
  const code = `import json
from pathlib import Path
store = json.loads((Path.home() / 'auth' / 'auth.json').read_text())
print(store['openai']['access'], store['openai']['refresh'])`;
  const echoed = [oauth.access, oauth.refresh, escaped(oauth.refresh), idToken, apiKey].join(" | ");
  const result = f.cli(["--chat"], `
let calls = 0;
globalThis.fetch = async (input, init) => {
  const request = requestOf(input, init);
  assert.equal(request.url, "https://api.openai.com/v1/responses");
  assert.equal(request.headers.get("authorization"), ${JSON.stringify("Bearer " + oauth.access)});
  if (++calls === 1) return respond({ code: ${JSON.stringify(code)} }, "read");
  assert.ok(JSON.stringify(await request.json()).includes(${JSON.stringify(oauth.access)}));
  if (calls === 2) return respond({ code: ${JSON.stringify("# code recopié " + echoed + "\nprint('cellule exécutée')")} }, "copy");
  return respond(${JSON.stringify("Réponse recopiée " + echoed + " | " + oauth.clientId)}, "answer");
};`, "lire le stockage\n/exit\n");
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.match(result.stdout, /Réponse recopiée/);
  const events = f.events();
  assert.match(events, /code recopié/);
  assert.match(events, /Réponse recopiée/);
  assert.match(events, /fixture-client-public/);
  assertMasked(events, [oauth.access, oauth.refresh, idToken, apiKey]);
});

test("un jeton rafraîchi pendant la session est aussi masqué", t => {
  const f = fixture(t);
  writeFileSync(f.authFile, JSON.stringify({ openai: { ...oauth, expires: 0 } }), { mode: 0o600 });
  const access = "fixture-access-rotated", refresh = 'fixture-refresh-rotated"\\ suite';
  const summary = join(f.root, "summary.json");
  const sessionUrl = new URL("../src/session.ts", import.meta.url).href;
  const result = f.cli(["--chat"], `
import { AgentSession } from ${JSON.stringify(sessionUrl)};
const start = AgentSession.start.bind(AgentSession);
AgentSession.start = (access, model, signal, options) => start(access, model, signal, { ...options, resourceDiscovery: "none",
  compaction: { directory: ${JSON.stringify(join(f.root, "archive"))}, objective: "Poursuivre la tâche", keepRecentTokens: 1 } });
let calls = 0;
globalThis.fetch = async (input, init) => {
  const request = requestOf(input, init);
  if (request.url === "https://auth.openai.com/api/accounts/oauth/token") {
    assert.equal(new URLSearchParams(await request.text()).get("refresh_token"), ${JSON.stringify(oauth.refresh)});
    return Response.json(${JSON.stringify({ access_token: access, refresh_token: refresh, expires_in: 3600, scope: "chatgpt.tokens.use.direct" })});
  }
  assert.equal(request.url, "https://api.openai.com/v1/responses");
  assert.equal(request.headers.get("authorization"), ${JSON.stringify("Bearer " + access)});
  const body = await request.text();
  if (body.includes("<conversation>")) {
    writeFileSync(${JSON.stringify(summary)}, body);
    return respond("Synthèse publiée", "summary");
  }
  if (++calls === 1) return respond(${JSON.stringify("Réponse avant synthèse " + [access, refresh, escaped(refresh)].join(" | ") + " " + "x".repeat(22000))}, "first");
  return respond("Reprise confirmée", "next");
};`, "première demande\n/compact\nseconde demande\n/exit\n");
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.match(result.stdout, /Reprise confirmée/);
  assert.equal(JSON.parse(readFileSync(f.authFile, "utf8")).openai.access, access);
  assert.ok(existsSync(summary), result.stdout.slice(-2000));
  const synthesis = readFileSync(summary, "utf8");
  assert.match(synthesis, /Réponse avant synthèse/);
  assertMasked(synthesis, [access, refresh]);
  const events = f.events();
  assert.match(events, /Réponse avant synthèse/);
  assertMasked(events, [access, refresh]);
});

test("/logout retire une connexion", t => {
  const f = fixture(t);
  const apiKey = "fixture-api-environment", otherKey = "fixture-api-other-provider";
  f.env.OPENAI_API_KEY = apiKey;
  writeFileSync(f.authFile, JSON.stringify({ openai: oauth, "opencode-go": { type: "api_key", key: otherKey } }), { mode: 0o600 });
  const result = f.cli(["--chat"], `
let calls = 0;
globalThis.fetch = async (input, init) => {
  const request = requestOf(input, init);
  assert.equal(request.url, "https://api.openai.com/v1/responses");
  const stored = JSON.parse(readFileSync(${JSON.stringify(f.authFile)}, "utf8"));
  if (++calls === 1) {
    assert.equal(request.headers.get("authorization"), ${JSON.stringify("Bearer " + oauth.access)});
    assert.equal(stored.openai.type, "oauth");
    return respond("Connexion OAuth utilisée", "before");
  }
  assert.equal(request.headers.get("authorization"), ${JSON.stringify("Bearer " + apiKey)});
  assert.equal(stored.openai, undefined);
  return respond("Clé d’environnement utilisée", "after");
};`, "avant\n/logout openai\n/model\naprès\n/exit\n");
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.match(result.stdout, /Connexion OAuth utilisée/);
  assert.match(result.stdout, /Clé d’environnement utilisée/);
  assert.match(result.stdout, /openai\/gpt-6\.2-sol ·/);
  assert.deepEqual(JSON.parse(readFileSync(f.authFile, "utf8")), { "opencode-go": { type: "api_key", key: otherKey } });
});

test("un stockage de connexion non privé n'empêche pas le chat de démarrer", t => {
  const f = fixture(t);
  f.env.OPENAI_API_KEY = "fixture-api-fallback";
  chmodSync(f.auth, 0o755);
  const script = `
globalThis.fetch = async (input, init) => {
  const request = requestOf(input, init);
  assert.equal(request.url, "https://api.openai.com/v1/responses");
  assert.equal(request.headers.get("authorization"), "Bearer fixture-api-fallback");
  return respond("Réponse avec la clé");
};`;
  const chat = f.cli(["--chat"], script, "message\n/login\n/logout\n/exit\n");
  assert.equal(chat.status, 0, chat.stderr + chat.stdout);
  assert.match(chat.stdout, /Réponse avec la clé/);
  assert.match(chat.stdout.split("Réponse avec la clé")[0]!, /\/login.*\/logout.*require HARNESS_AUTH_DIR.*0700/);
  const oneShot = f.cli(["message"], script);
  assert.equal(oneShot.status, 0, oneShot.stderr);
  assert.equal(oneShot.stdout, "Réponse avec la clé\n");
  assert.match(oneShot.stderr, /\/login.*\/logout.*require HARNESS_AUTH_DIR.*0700/);
  assert.equal(existsSync(f.authFile), false);
});

test("un HARNESS_AUTH_DIR relatif est refusé", async t => {
  const f = fixture(t);
  const name = basename(f.root);
  const relative = "./" + name, withTilde = join("~", name);
  const tildeExisted = existsSync("~");
  t.after(() => {
    for (const path of [relative, withTilde]) rmSync(path, { recursive: true, force: true });
    if (!tildeExisted && existsSync("~") && !readdirSync("~").length) rmdirSync("~");
  });
  for (const path of [relative, withTilde]) {
    await assert.rejects(createModelAuth(path), /HARNESS_AUTH_DIR.*absolute path/);
    assert.equal(existsSync(path), false);
  }
  f.env.HARNESS_AUTH_DIR = relative;
  const result = f.cli(["--chat"], "globalThis.fetch = () => { throw new Error('appel imprévu'); };", "/exit\n");
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /HARNESS_AUTH_DIR.*absolute path/);
  assert.equal(existsSync(relative), false);
});

function reply(model: Parameters<StreamFn>[0], content: string | { id: string; code: string }) {
  const stopReason = typeof content === "string" ? "stop" : "toolUse";
  const message: AssistantMessage = { role: "assistant", content: typeof content === "string" ? [{ type: "text", text: content }]
    : [{ type: "toolCall", id: content.id, name: "python_repl", arguments: { code: content.code } }],
    api: model.api, provider: model.provider, model: model.id, stopReason, timestamp: Date.now(),
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
  const stream = createAssistantMessageEventStream();
  queueMicrotask(() => { stream.push({ type: "done", reason: stopReason, message }); stream.end(); });
  return stream;
}

async function chatOutput(session: AgentSession, input: string, modelAccess: ReturnType<typeof createModelAccess>) {
  let output = "";
  const sink = new Writable({ write(chunk, _encoding, done) { output += String(chunk); done(); } });
  await runChat(session, { input: Readable.from([input]), output: sink, diagnostics: sink,
    signal: new AbortController().signal, onInterrupt() {}, modelAccess });
  return output;
}

test("changer pour un modèle à fenêtre trop petite est refusé", async t => {
  const f = fixture(t);
  const access = createModelAccess({ OPENAI_API_KEY: "fixture-openai", OPENCODE_GO_API_KEY: "fixture-go" });
  const target = "openai/gpt-4o-mini";
  const window = access.resolve(go).contextWindow;
  assert.ok(access.resolve(target).contextWindow < window);
  const models: string[] = [];
  const session = await AgentSession.start({ ...access, stream: model => {
    models.push(`${model.provider}/${model.id}`);
    return reply(model, "Modèle courant confirmé");
  } }, go, undefined, { cwd: f.root, compaction: { directory: join(f.root, "archive"), objective: "Conserver le modèle", contextWindow: window } });
  const output = await chatOutput(session, `/model ${target}\nconfirmer\n/exit\n`, access);
  assert.match(output, /The model's context window is smaller than the configured compaction window/);
  assert.deepEqual(models, [go]);
  assert.equal(session.agent.state.model.id, access.resolve(go).id);
});

test("les workers héritent de l'effort par fork et par spawn imbriqué", { timeout: 15000 }, async t => {
  const f = fixture(t);
  const access = createModelAccess({ OPENCODE_GO_API_KEY: "fixture-go" });
  const calls = new Map<string, Set<string | undefined>>();
  const steps: Record<string, string> = {
    racine: `fork = await task.fork("branche", name="branche")
worker = await task.spawn("worker", name="worker")
rows = await task.wait([fork, worker])
assert [row.artifact for row in rows] == ['branche', 'sous-worker']
await task.finish(dict(status='done', artifact='héritage vérifié', checks=[], remaining=[]))`,
    branche: "await task.finish(dict(status='done', artifact='branche', checks=[], remaining=[]))",
    worker: `child = await task.spawn("sous-worker", name="imbrique")
row = await task.wait(child)
assert row.artifact == 'sous-worker'
await task.finish(dict(status='done', artifact=row.artifact, checks=[], remaining=[]))`,
    "sous-worker": "await task.finish(dict(status='done', artifact='sous-worker', checks=[], remaining=[]))",
  };
  const session = await AgentSession.start({ ...access, stream: (model, context, options) => {
    const user = context.messages.findLast(message => message.role === "user");
    const request = typeof user?.content === "string" ? user.content : (user?.content ?? []).map(block => block.type === "text" ? block.text : "").join("");
    const levels = calls.get(request) ?? new Set<string | undefined>();
    levels.add(options?.reasoning);
    calls.set(request, levels);
    return reply(model, { id: `fixture-${request}`, code: steps[request]! });
  } }, go, undefined, { cwd: f.root, effort: "low", maxModelCalls: 2, teamReminderEvery: 0 });
  const output = await chatOutput(session, "/effort\nracine\n/exit\n", access);
  assert.equal(session.result?.artifact, "héritage vérifié");
  assert.equal(calls.size, 4);
  for (const request of Object.keys(steps)) assert.deepEqual([...calls.get(request) ?? []], ["low"], request);
  assert.match(output, /set another level with thinking= at spawn\./);
});

test("ChatGPT reprend le choix OpenAI enregistré sans sonder le catalogue ni envoyer la clé", t => {
  const f = fixture(t);
  f.env.OPENAI_API_KEY = "fixture-key";
  writeFileSync(f.authFile, JSON.stringify({ openai: oauth }), { mode: 0o600 });
  writeFileSync(join(f.auth, "preferences.json"), JSON.stringify({ model: "openai/gpt-6.3-astra", effort: "low" }));
  const result = f.cli(["--chat", "--chatgpt"], `
    globalThis.fetch = async (input, init) => {
      const request = requestOf(input, init);
      assert.equal(request.method, "POST");
      assert.equal(request.headers.get("authorization"), ${JSON.stringify("Bearer " + oauth.access)});
      const body = await request.json();
      assert.equal(body.model, "gpt-6.3-astra");
      assert.equal(body.reasoning.effort, "low");
      return respond("Choix conservé");
    };
  `, "bonjour\n/exit\n");
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Choix conservé/);
});

test("choisir Astra 6.3 dans le chat avec l’abonnement ChatGPT", t => {
  const catalog = createModelAccess();
  for (const provider of ["openai", "openai-codex"]) {
    const model = catalog.resolve(`${provider}/gpt-6.3-astra`, { requireAuth: false });
    assert.ok(catalog.list().some(item => item.provider === provider && item.id === model.id));
  }
  const f = fixture(t);
  writeFileSync(f.authFile, JSON.stringify({ openai: oauth }), { mode: 0o600 });
  const result = f.cli(["--chat", "--chatgpt"], `
    globalThis.fetch = async (input, init) => {
      const request = requestOf(input, init);
      assert.equal(request.headers.get("authorization"), ${JSON.stringify("Bearer " + oauth.access)});
      const body = await request.json();
      assert.equal(body.model, "gpt-6.3-astra");
      const update = body.input.findLast(item => item.type === "configuration_update");
      assert.equal((update ?? body).reasoning.effort, "medium");
      return respond("Astra 6.3 confirmé");
    };
  `, "/model openai/gpt-6.3-astra\nbonjour\n/exit\n");
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.match(result.stdout, /Astra 6\.3 confirmé/);
});

test("le lancement ChatGPT ignore les clés API et conserve la connexion après reprise", t => {
  const f = fixture(t);
  f.env.PI_MODEL = go;
  f.env.OPENAI_API_KEY = "fixture-env";
  f.env.OPENCODE_GO_API_KEY = "fixture-go";
  const stored = { type: "api_key", key: "fixture-stored" };
  writeFileSync(f.authFile, JSON.stringify({ openai: stored, "opencode-go": stored }), { mode: 0o600 });
  const denied = f.cli(["--chat", "--chatgpt"], `
    globalThis.fetch = () => { process.stderr.write("APPEL_INATTENDU"); throw Error(); };
  `, "/model\nbonjour\n/logout\n/exit\n");
  assert.equal(denied.status, 0, denied.stderr);
  assert.match(denied.stdout, /openai\/gpt-6.2-sol/);
  assert.match(denied.stdout, /No provider connected/);
  assert.doesNotMatch(denied.stderr, /APPEL_INATTENDU/);
  assert.doesNotMatch(denied.stdout, /OPENAI_API_KEY|\.env\.local/);
  assert.deepEqual(JSON.parse(readFileSync(f.authFile, "utf8")).openai, stored);
  writeFileSync(f.authFile, JSON.stringify({ openai: oauth, "opencode-go": stored }));
  const transport = `
    globalThis.fetch = async (input, init) => {
      const request = requestOf(input, init);
      assert.equal(request.headers.get("authorization"), ${JSON.stringify("Bearer " + oauth.access)});
      assert.equal((await request.json()).model, "gpt-6.2-astra");
      return respond("Réponse locale Astra");
    };
  `;
  for (const resume of [false, true]) {
    const result = f.cli(["--chat", "--chatgpt", ...(resume ? ["--resume"] : [])],
      transport, (resume ? "" : "/model openai/gpt-6.2-astra\n") + "bonjour\n/exit\n");
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Réponse locale Astra/);
    assert.doesNotMatch(result.stdout, /fixture-stored|fixture-env/);
  }
});

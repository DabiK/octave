// Vraie CLI et vrai moteur dans un projet sans configuration, y compris sous Windows.
// Seuls les échanges HTTP du fournisseur sont remplacés, dans les deux processus de la CLI.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import WebSocket from "ws";
import { findEngine } from "../src/engine/discovery.ts";
import type { EngineCommand, EngineMessage, EngineResult } from "../src/engine/protocol.ts";
import { alive, until } from "./fixtures/service.ts";

const cells = {
  // Un vrai descendant du shell : sous Git Bash, $$ n'est pas un PID Windows.
  "native-block": `await bash("""node -e 'require("node:fs").writeFileSync("waiting.pid", String(process.pid)); setTimeout(() => {}, 90000)'""", timeout=100)`,
  "native-delegate": `import os
worker = await task.run("calculate-offline", model="opencode-go/deepseek-v4.1-flash")
assert worker.status == "done" and worker.artifact["pid"] != os.getpid()
answer = worker.artifact["value"]
print("computed", answer)`,
  "calculate-offline": `import os
assert "OPENCODE_GO_API_KEY" not in os.environ
result = await bash("cat 'input file.txt'", timeout=10)
assert result.exit_code == 0
await task.finish(dict(status="done", artifact=dict(pid=os.getpid(), value=int(result.output) + 1), checks=[], remaining=[]))`,
  "native-recall": `print("restored", answer)`,
};

const transport = `const cells = ${JSON.stringify(cells)};
globalThis.fetch = async (_url, init) => {
  const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
  if (!body?.messages) return Response.json({ data: [] });
  const { role, content } = body.messages.at(-1);
  const text = typeof content === "string" ? content : content.at(-1).text;
  const name = Object.keys(cells).find(key => text.includes(key));
  const call = role === "user" && name;
  const delta = call ? { tool_calls: [{ index: 0, id: "call-" + body.messages.length, type: "function",
    function: { name: "python_repl", arguments: JSON.stringify({ code: cells[name], yield_time_ms: 120000 }) } }] }
    : { content: role === "tool" && text.includes("status=ok") ? text.match(/(?:computed|restored) 42/)?.[0] ?? "unexpected output" : role === "tool" ? text.match(/error="[a-zA-Z]+"/)?.[0] ?? "cell failure" : "unexpected request" };
  const chunk = { id: "offline", object: "chat.completion.chunk", created: 0, model: body.model,
    choices: [{ index: 0, delta: { role: "assistant", ...delta }, finish_reason: call ? "tool_calls" : "stop" }] };
  return new Response("data: " + JSON.stringify(chunk) + "\\n\\ndata: [DONE]\\n\\n", { headers: { "content-type": "text/event-stream" } });
};`;

test("CLI native : interrompre Bash, déléguer en local, fermer puis reprendre Python dans un nouveau processus", { timeout: 180_000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), "octave native "));
  const cwd = join(root, "projet été"), logs = join(root, "sessions"), model = join(root, "offline.mjs");
  mkdirSync(cwd);
  writeFileSync(join(cwd, "input file.txt"), "41");
  writeFileSync(model, transport);
  const env: NodeJS.ProcessEnv = { HOME: root, USERPROFILE: root, HARNESS_AUTH_DIR: join(root, "auth"), HARNESS_SESSION_LOG_DIR: logs,
    PI_MODEL: "opencode-go/deepseek-v4.1-flash", OPENCODE_GO_API_KEY: "offline-only", OCTAVE_CHILD_SANDBOX: "local" };
  for (const key of ["PATH", "PATHEXT", "SystemRoot", "ComSpec", "ProgramFiles", "TEMP", "TMP", "TMPDIR", "LANG", "OCTAVE_GIT_BASH"]) env[key] = process.env[key];
  const cli = ["--import", pathToFileURL(model).href, join(import.meta.dirname, "../src/cli.ts")];
  if (process.platform === "win32") {
    for (const args of [[...cli, "--attach"], [join(import.meta.dirname, "../bin/bot.ts"), "open", "offline"],
      [join(import.meta.dirname, "../bin/service.ts"), "restart"]]) {
      const denied = spawnSync(process.execPath, args, { cwd, env: { ...env, OCTAVE_CHILD_SANDBOX: "gondolin" }, encoding: "utf8", timeout: 20_000 });
      assert.notEqual(denied.status, 0);
      assert.match(denied.stderr, /Gondolin is unavailable/);
      assert.equal(existsSync(join(env.HARNESS_AUTH_DIR!, "service", "service.json")), false);
    }
  }
  const child = spawn(process.execPath, [...cli, "--serve", "--stop-with-stdin"], { cwd, env });
  const closed = once(child, "close");
  let stdout = "", stderr = "", socket: WebSocket | undefined;
  child.stdout.on("data", chunk => { stdout += chunk; });
  child.stderr.on("data", chunk => { stderr += chunk; });
  t.after(async () => {
    socket?.terminate();
    if (child.exitCode === null && child.signalCode === null) {
      const deadline = setTimeout(() => child.kill("SIGKILL"), 10_000);
      child.stdin.end();
      try { await closed; } finally { clearTimeout(deadline); }
    }
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  });
  await until(() => {
    assert.equal(child.exitCode, null, stderr);
    return stdout.includes("Connection file:");
  }, "démarrage du moteur");
  const engine = findEngine(logs);
  const ws = new WebSocket(`${engine.url}?token=${engine.token}`);
  socket = ws;
  const frames: EngineMessage[] = [], results: EngineResult[] = [];
  ws.on("message", data => {
    const frame = JSON.parse(String(data)) as EngineMessage;
    frames.push(frame);
    if (frame.type === "result") results.push(frame);
  });
  const send = (command: EngineCommand) => ws.send(JSON.stringify(command));
  await until(() => frames.some(frame => frame.type === "live"), "connexion au moteur");
  send({ type: "send", id: "1", text: "native-block" });
  const pidPath = join(cwd, "waiting.pid");
  await until(() => results.length || existsSync(pidPath) && readFileSync(pidPath, "utf8"), "commande en cours");
  assert.equal(results.length, 0);
  const pid = Number(readFileSync(pidPath, "utf8"));
  assert.ok(Number.isSafeInteger(pid) && pid > 1 && alive(pid));
  send({ type: "interrupt", id: "2" });
  await until(() => results[0], "interruption");
  assert.ok(results[0] && !results[0].ok && /interrupted/i.test(results[0].reason));
  await until(() => !alive(pid), "fin du descendant de Bash");
  send({ type: "send", id: "3", text: "native-delegate" });
  await until(() => results[1], "réponse du sous-agent");
  const response = results[1];
  assert.ok(response);
  if (!response.ok) assert.fail(response.reason);
  assert.equal(response.text, "computed 42");
  assert.ok(frames.some(frame => frame.type === "event" && frame.event.type === "worker_created"));
  assert.ok(frames.some(frame => frame.type === "event" && frame.event.type === "resume_saved"));
  ws.close();
  child.stdin.end();
  const [code] = await closed;
  assert.equal(code, 143, stderr); // --stop-with-stdin suit le même chemin que SIGTERM.
  const resumed = spawnSync(process.execPath, [...cli, "--chat", "--resume", engine.sessionId],
    { cwd, env, input: "native-recall\n/exit\n", encoding: "utf8", timeout: 45_000 });
  assert.ifError(resumed.error);
  assert.equal(resumed.status, 0, resumed.stderr);
  assert.match(resumed.stdout, /Session resumed/);
  assert.match(resumed.stdout, /restored 42/);
});

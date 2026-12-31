// Une fausse commande ssh. Derrière elle, le vrai récepteur, le service sans page et ses moteurs (modèle hors ligne).
import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { WebSocket } from "ws";
import { RemoteFleet } from "../gui/server/remote.ts";
import { ensureService, serviceStatus } from "../gui/server/service-client.ts";
import type { EngineMessage } from "../src/engine/protocol.ts";
import { sandbox, timeout, until } from "./fixtures/service.ts";

interface Access { engine: string; session: string; url: string; token: string }
const quote = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;

test("un seul SSH sert plusieurs pages, puis rejoint le tour en cours sans page construite ni nouveau moteur", timeout, async t => {
  const box = sandbox(t), pids = join(box.root, "connexions"), entry = fileURLToPath(new URL("../bin/move.ts", import.meta.url));
  unlinkSync(join(box.root, "page", "index.html"));
  const { info } = await ensureService({ directory: box.directory, entry: join(box.root, "service.mjs"), environment: box.environment });
  const remote = ["HOME", "HARNESS_AUTH_DIR", "PI_MODEL", "OPENCODE_GO_API_KEY", "OCTAVE_ENV_FILE", "NODE_OPTIONS", "ESSAI_TRACES", "ESSAI_LIBERER", "ESSAI_COPIE"]
    .map(key => quote(`${key}=${box.environment[key]}`)).join(" ");
  writeFileSync(join(box.root, "ssh"), `#!/bin/sh
case "$*" in *"octave move --receive bridge"*) ;; *) exit 1;; esac
[ -z "$ESSAI_SECRET" ] || exit 1
echo $$ >> ${quote(pids)}
exec /usr/bin/env -i PATH="$PATH" ${remote} ${quote(process.execPath)} ${quote(entry)} --receive bridge
`, { mode: 0o700 });
  const connections = () => readFileSync(pids, "utf8").trim().split("\n").map(Number);
  const fleet = new RemoteFleet(), environment = { PATH: `${box.root}:${process.env.PATH}`, ESSAI_SECRET: "mac" };
  const ask = (path: string, body = {}, session?: string) => fleet.request("server", environment, path, body, session);
  const server = createServer();
  server.on("upgrade", (request, socket, head) => fleet.upgrade(request, socket, head));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = `ws://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const address = (access: Access) => `${origin}${access.url}?token=${access.token}`;
  async function joinEngine(access: Access, since = 0) {
    const socket = new WebSocket(`${address(access)}&since=${since}`), frames: EngineMessage[] = [];
    socket.on("error", () => {});
    socket.on("message", data => frames.push(JSON.parse(String(data))));
    await until(() => frames.some(frame => frame.type === "live"), "direct");
    return { socket, frames };
  }
  try {
    await assert.rejects(ask("/api/servers"), /Invalid remote/);
    const waiting = await ask("/api/attach") as Access;
    assert.equal(waiting.session, "");
    const active = await ask("/api/start", { folder: box.project }) as Access;
    assert.deepEqual(Object.keys(active).sort(), ["engine", "session", "token", "url"]);
    assert.match(active.url, /^\/remote\/[a-f0-9]{32}$/);
    assert.notEqual(active.token, info.token);
    assert.notEqual(active.token, waiting.token);
    const wrong = new WebSocket(address({ ...active, token: waiting.token }));
    await assert.rejects(once(wrong, "open"), /403/);
    const [settings, live] = await Promise.all([joinEngine(waiting), joinEngine(active)]);
    assert.equal(connections().length, 1);
    assert.notEqual(settings.frames.find(frame => frame.type === "hello")?.sessionId, active.session);
    assert.equal(live.frames.find(frame => frame.type === "hello")?.sessionId, active.session);
    writeFileSync(join(box.project, "note"), "fichier non commité");
    const file = await ask("/api/project", { op: "read", path: "note" }, active.session) as { text: string };
    assert.equal(file.text, "fichier non commité");
    live.socket.send(JSON.stringify({ type: "send", id: "attente", text: "attends" }));
    await until(() => live.frames.some(frame => frame.type === "ack" && frame.id === "attente" && frame.ok), "accusé");
    await until(async () => (await serviceStatus(info))?.sessions.some(item => item.id === active.session && item.running), "tour en cours");
    await assert.rejects(ask("/api/close", { session: active.session }), /running a turn/);
    const before = (await serviceStatus(info))!.sessions.find(session => session.id === active.session)!;
    assert.ok(before.running);
    process.kill(connections()[0]!, "SIGKILL");
    await until(() => live.socket.readyState === WebSocket.CLOSED, "coupure SSH");
    await until(async () => (await serviceStatus(info))?.windows === 0, "fermeture de la fenêtre distante");
    const since = live.frames.find(frame => frame.type === "live")!.seq;
    const next = await joinEngine(active, since);
    assert.equal(connections().length, 2);
    assert.equal(next.frames.find(frame => frame.type === "hello")?.sessionId, active.session);
    assert.ok(next.frames.every(frame => frame.type !== "event" || frame.event.seq > since));
    const home = await ask("/api/home") as { choosing: boolean; live: string[] };
    assert.equal(home.choosing, true);
    assert.deepEqual(home.live, [active.session]);
    assert.equal((await serviceStatus(info))!.sessions.find(session => session.id === active.session)?.pid, before.pid);
    writeFileSync(box.free, "");
    await until(() => next.frames.some(frame => frame.type === "result" && frame.ok && frame.text === "fini sans fenêtre"), "résultat du même tour");
    // Un rapatriement ou une fermeture depuis une autre fenêtre peut arrêter le moteur sous la page.
    await ask("/api/close", { session: active.session });
    assert.deepEqual((await ask("/api/home", {}, active.session) as { live: string[] }).live, []);
    assert.ok(await ask("/api/journal", { session: active.session }, active.session));
    await assert.rejects(ask("/api/project", { op: "list", path: "" }, active.session));
    fleet.close("server");
    await until(() => next.socket.readyState === WebSocket.CLOSED, "fermeture locale");
    await assert.rejects(once(new WebSocket(address(active)), "open"), /403/);
    assert.equal(connections().length, 2);
    assert.ok(!(await serviceStatus(info))!.sessions.some(session => session.id === active.session));
  } finally { fleet.close(); server.close(); }
});

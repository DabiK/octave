import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { brotliCompressSync, deflateSync, gzipSync } from "node:zlib";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { createModelAccess } from "../src/models.ts";
import { EngineHub } from "../src/engine/hub.ts";
import { SessionLog } from "../src/session-log.ts";
import { AgentSession } from "../src/session.ts";

const catalog = createModelAccess({ OPENAI_API_KEY: "test" });
const selector = "openai/gpt-6.3-astra";
let seq = 0;
function reply(model: Parameters<StreamFn>[0], code?: string) {
  const stream = createAssistantMessageEventStream();
  const message: AssistantMessage = { role: "assistant", api: model.api, model: model.id, provider: model.provider,
    content: code ? [{ type: "toolCall", id: "c" + ++seq, name: "python_repl", arguments: { code } }] : [{ type: "text", text: "fini" }],
    stopReason: code ? "toolUse" : "stop", timestamp: Date.now(),
    usage: { input: 1, output: 1, totalTokens: 2, cacheRead: 0, cacheWrite: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
  stream.push({ type: "done", message, reason: code ? "toolUse" : "stop" });
  stream.end();
  return stream;
}
function folder(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "octave-reactif-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("Une capture est transmise une seule fois sans recopier ses pixels dans les traces", async t => {
  const image = resolve("assets/octave-logo.png");
  const traces: unknown[] = [];
  const seen: string[] = [];
  const stream: StreamFn = (model, context, opts) => {
    const images = context.messages.flatMap(m => m.role === "toolResult" ? m.content.filter(p => p.type === "image") : []);
    seen.push(images.map(i => i.mimeType).join());
    if (images.length) void opts?.onPayload?.({ input: [{ image_url: "data:image/png;base64," + images[0]!.data }] }, model);
    return reply(model, [`print("logo")\nawait repl.image(${JSON.stringify(image)})`, "print(2)"][seen.length - 1]);
  };
  const session = await AgentSession.start({ ...catalog, stream }, selector, undefined, { cwd: folder(t), onTrace: e => traces.push(e) });
  await session.run("observer");
  assert.deepEqual(seen, ["", "image/png", ""]);
  assert.ok(!JSON.stringify([traces, session.agent.state.messages, session.runtime.captureHistory()]).includes(readFileSync(image).toString("base64").slice(0, 100)));
});

test("Un processus traverse les cellules et notifie sa fin une seule fois", async t => {
  const dir = folder(t);
  const scripts = [
    `job = await process.start("echo actif; while [ ! -f go ]; do sleep 0.02; done; echo terminé; exit 7")
await job.notify_on_exit()
assert (await job.status())['running']`,
    `from pathlib import Path
import asyncio
try:
    await job.wait(timeout=0.01)
    assert False
except TimeoutError: pass
Path("go").touch()
assert (await job.wait(timeout=4)).exit_code == 7
assert 'terminé' in await job.tail(1)
assert len(await process.list()) == 1`,
    `autre = await process.start("sleep 60")
await autre.stop()
assert not (await autre.status())['running']`,
  ];
  const notices: boolean[] = [];
  const session = await AgentSession.start({ ...catalog, stream: (model, context) => {
    notices.push(JSON.stringify(context.messages).includes("[Process exited"));
    return reply(model, scripts.shift());
  } }, selector, undefined, { cwd: dir });
  await session.run("tester");
  for (const m of session.agent.state.messages) if (m.role === "toolResult") assert.equal(m.isError, false, JSON.stringify(m.content));
  assert.deepEqual(notices, [false, false, true, false]);
});

test("Un avis de fin de processus parti avec un appel en échec ou interrompu revient à l'appel suivant", async t => {
  for (const reason of ["error", "aborted"] as const) {
    const notices: string[] = [];
    const session = await AgentSession.start({ ...catalog, stream: (model, context, options) => {
      notices.push(/(?:\[Process exited[^\]]*\](?:\\n)?)+/.exec(JSON.stringify(context.messages))?.[0] ?? "");
      if (notices.length !== 2) return reply(model);
      if (reason === "error") void options?.onResponse?.({ status: 401, headers: {} }, model);
      else session.interrupt();
      const stream = createAssistantMessageEventStream(), failed = { ...session.agent.state.messages.findLast(message => message.role === "assistant")!, content: [] };
      stream.push({ type: "error", reason, error: { ...failed, stopReason: reason } });
      stream.end();
      return stream;
    } }, selector, undefined, { cwd: folder(t) });
    await session.runTurn("premier");
    const exits = ["[Process exited · pid 1 · code 0]", "[Process exited · pid 2 · code 7]"];
    session.runtime.processNotices.push(...exits);
    await assert.rejects(session.runTurn("échoue"));
    await session.runTurn("réessaie");
    await session.runTurn("continue");
    await session.close();
    assert.deepEqual(notices, ["", exits.join("\\n"), exits.join("\\n"), ""], reason);
  }
});

test("Un parent réoriente et arrête ses workers dans des dossiers distincts", async t => {
  const dir = folder(t), other = folder(t);
  writeFileSync(join(other, "AGENTS.md"), "InstructionDuWorker");
  let main = 0, child = 0;
  const scripts = [
    `h = await task.spawn("observer", cwd=${JSON.stringify(other)})
await task.steer(h, "nouveau périmètre")
r = await task.wait(h)
assert r.artifact == 42, r
s = await task.spawn("long")
await task.cancel(s)
assert (await task.collect(s)).status == "cancelled"`
  ];
  const session = await AgentSession.start({ ...catalog, stream: (model, ctx) => {
    if (JSON.stringify(ctx.messages).includes("InstructionDuWorker")) {
      child++;
      assert.ok(JSON.stringify(ctx.messages).includes("nouveau périmètre"));
      return reply(model, `from pathlib import Path
Path('preuve').write_text('ok')
await task.finish(dict(status='done', artifact=42, checks=[], remaining=[]))`);
    }
    main++;
    return reply(model, scripts.shift());
  } }, selector, undefined, { cwd: dir, maxModelCalls: 3 });
  await session.run("parent");
  for (const m of session.agent.state.messages) if (m.role === "toolResult") assert.equal(m.isError, false, JSON.stringify(m.content));
  assert.equal(main, 2);
  assert.equal(child, 1);
  assert.equal(readFileSync(join(other, "preuve"), "utf8"), "ok");
});

test("Une relance explicite retrouve le Python du worker pendant la demande", async t => {
  let step = 0;
  const script = [
    `h = await task.spawn("première étape", keep=True)
r = await task.wait(h)
assert r.artifact == 40, r
await task.follow_up(h, "ajouter deux")
r = await task.wait(h)
assert r.artifact == 42, r`,
    `valeur = 40
await task.finish(dict(status="done", artifact=valeur, checks=[], remaining=[]))`,
    `assert await task.request() == "ajouter deux"
await task.finish(dict(status="done", artifact=valeur+2, checks=[], remaining=[]))`
  ];
  const session = await AgentSession.start({ ...catalog, stream: model => reply(model, script[step++]) }, selector, undefined, { cwd: folder(t), maxModelCalls: 3 });
  await session.run("parent");
  for (const m of session.agent.state.messages) if (m.role === "toolResult") assert.equal(m.isError, false, JSON.stringify(m.content));
  assert.equal(step, 4);
});

test("Un modèle texte et un fichier invalide produisent une erreur récupérable", async t => {
  const cwd = folder(t);
  writeFileSync(join(cwd, "faux.png"), "texte");
  for (const vision of [true, false]) {
    let step = 0;
    const session = await AgentSession.start({ ...catalog,
      resolve: (...args) => ({ ...catalog.resolve(...args), input: vision ? ["text", "image"] : ["text"] }),
      stream: (model, ctx) => {
        if (!step++) return reply(model, "await repl.image('faux.png')");
        const last = ctx.messages.at(-1);
        assert.ok(last?.role === "toolResult" && last.isError);
        assert.match(JSON.stringify(last.content), vision ? /Unrecognized image format/ : /does not support images/);
        return reply(model);
      }
    }, selector, undefined, { cwd });
    await session.run("vision");
    assert.equal(step, 2);
  }
});

test("La fermeture du Python arrête une commande encore active", async t => {
  const session = await AgentSession.start(catalog, selector, undefined, { cwd: folder(t) });
  t.after(() => session.close());
  const launch = await session.runtime.execute("j = await process.start('sleep 90')\nprint(j.pid)");
  const pid = Number(launch.stdout);
  assert.ok(Number.isInteger(pid) && pid > 1);
  process.kill(pid, 0);
  await session.close();
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
});

test("La capture reste visible si une correction coïncide avec une compaction", async t => {
  const capture = JSON.stringify(resolve("assets/octave-logo.png"));
  let calls = 0, summaries = 0;
  const session = await AgentSession.start({ ...catalog, stream(model, ctx, options) {
    const images = ctx.messages.flatMap(m => m.role === "toolResult" ? m.content.filter(b => b.type === "image") : []);
    if (options?.sessionId?.endsWith(":compaction")) {
      assert.equal(images.length, 0);
      summaries++;
      return reply(model);
    }
    if (++calls === 1) return reply(model, "print('a'*12000)");
    if (calls === 2) return reply(model, `await compaction.compact()\nawait repl.image(${capture})`);
    assert.equal(images.length, 1);
    assert.ok(ctx.messages.some(m => m.role === "user" && m.content === "Préciser la couleur"));
    return reply(model);
  } }, selector, undefined, {
    cwd: folder(t), resourceDiscovery: "none", subagents: "disabled", maxModelCalls: 5,
    compaction: { directory: folder(t), objective: "Observer", percentages: {}, keepRecentTokens: 150, summaryTokens: 1000 },
    onTrace(e) { if (e.type === "repl_start" && calls === 2) session.steer("Préciser la couleur"); },
  });
  await session.run("inspecter");
  assert.equal(summaries, 1);
  assert.equal(session.compaction?.status().status, "published");
});

test("L’arrêt attend les descendants qui ignorent le premier signal", async t => {
  const session = await AgentSession.start(catalog, selector, undefined, { cwd: folder(t) });
  t.after(() => session.close());
  const result = await session.runtime.execute(`j = await process.start("bash -c 'trap \\"\\" TERM; touch pret; sleep 90' & while [ ! -f pret ]; do sleep 0.02; done")
await j.wait(timeout=3)
assert (await j.status())['running']
await j.stop()
assert not (await j.status())['running']`);
  assert.equal(result.status, "ok", result.error?.traceback.join(""));
});

test("Une question reste disponible pendant les autres travaux et les attentes se composent", async t => {
  let mainId: string | undefined, childCalls = 0;
  const scripts = [
    `import asyncio
q = await user.ask("Quelle version ?", options=["V2", "V3"])
assert not q.answered and q.answer is None
job = await process.start("printf terminé")
h = await task.spawn("vérifier")
first = asyncio.get_running_loop().create_future()
first.set_result("prêt")
assert (await wait_any(first, h, q)).source is first
event = await wait_any(q, job, timeout=4)
assert event.source is job and event.result.output == "terminé"
assert not q.answered
assert await wait_any(q, timeout=0.01) is None
pending = asyncio.get_running_loop().create_future()
assert await wait_any(q, pending, timeout=0.01) is None
pending.set_result(12)
assert (await wait_any(pending, q)).result == 12
assert (await wait_any(h, q, timeout=4)).result.artifact == 42
await user.notify("Travaux indépendants terminés")`,
    `assert q.answered and q.answer == "V3"
assert await q.wait() == "V3"
q2 = await user.ask("Autre précision ?")
assert (await asyncio.gather(q2.wait(), q2.wait())) == ["libre", "libre"]`,
  ];
  const outputs: string[] = [];
  const notices: boolean[] = [];
  const session = await AgentSession.start({ ...catalog, stream(model, context, options) {
    if (mainId !== options?.sessionId) {
      childCalls++;
      return reply(model, "await task.finish(dict(status='done', artifact=42, checks=[], remaining=[]))");
    }
    notices.push(JSON.stringify(context.messages).includes("User answer available"));
    return reply(model, scripts.shift());
  } }, selector, undefined, { cwd: folder(t), maxModelCalls: 4, onAgent(agent, id) { if (id === "main") mainId = agent.sessionId; } });
  t.after(() => session.close());
  session.user.connect(event => {
    if (event.type === "question" && event.id === "q2") setTimeout(() => session.user.answer("q2", "libre"), 10);
    if (event.type === "notification") {
      outputs.push(event.text);
      session.user.answer("q1", "2");
    }
  }, true);
  await session.runTurn("tester");
  for (const m of session.agent.state.messages) if (m.role === "toolResult") assert.equal(m.isError, false, JSON.stringify(m.content));
  assert.deepEqual(outputs, ["Travaux indépendants terminés"]);
  assert.deepEqual(notices, [false, true, false]);
  assert.equal(childCalls, 1);
  assert.equal(session.runtime.hasActiveHostRequest, false);
  assert.throws(() => session.user.answer("q2", "autre"), /expired/);
});

test("wait_any avec un délai nul rend un résultat déjà là, dans l'ordre des sources, et rien sinon", async t => {
  let mainId: string | undefined;
  const scripts = [`import asyncio
h = await task.spawn("vérifier")
while (await task.list())[0].status == "running": await asyncio.sleep(0.02)
job, dort = await process.start("printf terminé"), await process.start("sleep 60")
await job.wait()
q, libre = await user.ask("Quelle version ?"), await user.ask("Autre précision ?")
while not q.answered: await asyncio.sleep(0.02)
fini, futur = asyncio.get_running_loop().create_future(), asyncio.get_running_loop().create_future()
fini.set_result(None)
evenements = [await wait_any(source, timeout=0) for source in (h, job, q, fini)]
assert all(evenements), [e and e.source for e in evenements]
assert [evenements[0].result.artifact, evenements[1].result.output, evenements[2].result, evenements[3].result] == [42, "terminé", "V2", None]
long = await task.spawn("attendre")
try:
    assert (await wait_any(long, h, fini, timeout=0)).source is h
    assert await wait_any(long, dort, libre, futur, timeout=0) is None
finally:
    await task.cancel(long)
    await dort.stop()`];
  const session = await AgentSession.start({ ...catalog, stream(model, context, options) {
    if (mainId === options?.sessionId) return reply(model, scripts.shift());
    return reply(model, JSON.stringify(context.messages).includes("attendre") ? "import asyncio\nawait asyncio.sleep(60)"
      : "await task.finish(dict(status='done', artifact=42, checks=[], remaining=[]))");
  } }, selector, undefined, { cwd: folder(t), maxModelCalls: 4, onAgent(agent, id) { if (id === "main") mainId = agent.sessionId; } });
  t.after(() => session.close());
  session.user.connect(event => { if (event.type === "question" && event.id === "q1") setTimeout(() => session.user.answer("q1", "V2"), 10); }, true);
  await session.runTurn("tester");
  for (const m of session.agent.state.messages) if (m.role === "toolResult") assert.equal(m.isError, false, JSON.stringify(m.content));
});

test("La recherche web fournit des liens directs et la lecture extrait le texte visible", async t => {
  const session = await AgentSession.start(catalog, selector, undefined, { cwd: folder(t), subagents: "disabled" });
  t.after(() => session.close());
  const result = await session.runtime.execute(`import harness_web as w, os
from unittest.mock import patch
with patch.dict(os.environ, {"HARNESS_NETWORK_MODE": "enabled"}):
    source = '<li class="b_algo"><h2><a href="https://www.bing.com/ck/a?u=a1aHR0cHM6Ly9leGVtcGxlLm9yZy9h"><b>Titre</b></a></h2><p>Résumé</p></li>'
    with patch.object(w, "_fetch", return_value=("https://www.bing.com/search","text/html",source)) as fetch:
        hit, = await web.search("mot & autre")
        fetch.assert_called_once_with("https://www.bing.com/search?q=mot+%26+autre")
        assert (hit.title, hit.url, hit.snippet) == ("Titre","https://exemple.org/a","Résumé")
    with patch.object(w, "_fetch", return_value=("https://exemple.org/d/a","text/html",'<title>Été</title><script>secret()</script><p>Bonjour &amp; salut</p><a href="../b">Lire</a><a href="javascript:bad()">non</a>')):
        page = await web.read(hit.url)
        assert page.title == "Été" and "Bonjour & salut" in page.text and "secret" not in page.text
        assert page.links == ["https://exemple.org/b"]
    with patch.object(w, "_fetch", return_value=("https://exemple.org", "text/html", "<title>Accès limité</title>")):
        try: await web.search("test")
        except RuntimeError as e: assert "No usable Bing results" in str(e)
        else: assert False
    with patch.object(w.socket, "getaddrinfo", return_value=[(2, 1, 6, "", ("10.0.0.1", 80))]), patch.object(w.socket, "socket") as sock:
        try: await web.read("http://exemple.org")
        except ValueError as e: assert "Non-public network address" in str(e)
        else: assert False
        sock.assert_not_called()
    # Dans la VM, l'adresse fictive du DNS invité passe : l'hôte juge la destination réelle.
    with patch.dict(os.environ, {"HARNESS_NETWORK_GUARD": "host"}), patch.object(w.socket, "getaddrinfo", return_value=[(2, 1, 6, "", ("192.0.2.1", 80))]), patch.object(w.socket, "socket") as sock:
        sock.return_value.connect.side_effect = OSError("refusée par l'hôte")
        try: await web.read("http://exemple.org")
        except ValueError as e: assert False, str(e)
        except Exception: pass
        else: assert False
        sock.assert_called()
    for url in ["file:///etc/passwd","http://127.0.0.1/", "http://[::1]/", "http://user:pwd@exemple.org/"]:
        try: await web.read(url)
        except ValueError: pass
        else: assert False, url
with patch.dict(os.environ, {"HARNESS_NETWORK_MODE":"disabled"}):
    for op in [web.search("x"), web.read("https://exemple.org/")]:
        try: await op
        except RuntimeError as e: assert "disabled" in str(e)
        else: assert False`);
  assert.equal(result.status, "ok", JSON.stringify(result.error));
});

test("web.read refuse une page coupée ou illisible, et décode ce que le serveur a compressé ou encodé autrement", { timeout: 30_000 }, async t => {
  const html = (head: string) => `<html><head>${head}<title>Été à Orléans</title></head><p>déjà prêt</p></html>`;
  const page = html(""), gzip = gzipSync(page);
  const pages: Record<string, { body: Buffer; type?: string; encoding?: string; length?: number }> = {
    "/simple": { body: Buffer.from(page), encoding: "identity" },
    "/gzip": { body: gzip, encoding: "GZIP" },
    "/deflate": { body: deflateSync(page), encoding: "deflate" },
    "/meta": { body: Buffer.from(html('<meta charset="iso-8859-1">'), "latin1") },
    "/meta-ancienne": { body: Buffer.from(html('<META http-equiv="Content-Type" content="text/html; charset=windows-1252">'), "latin1") },
    "/entete-prioritaire": { body: Buffer.from(html("<meta charset=latin1>")), type: "text/html; charset=utf-8" },
    "/entete-inconnu": { body: Buffer.from(page), type: "text/html; charset=utf8mb4" },
    "/encodage-errone": { body: Buffer.from(page), encoding: "utf-8" },
    "/identite-repetee": { body: Buffer.from(page), encoding: "identity, identity" },
    "/x-gzip": { body: gzip, encoding: "x-gzip" },
    "/vide": { body: Buffer.alloc(0), encoding: "br" },
    "/meta-texte": { body: Buffer.from(html('<meta name="description" content="set charset=latin1 in">')) },
    "/meta-inversee": { body: Buffer.from(html('<meta content="text/html; charset=windows-1252" http-equiv="Content-Type">'), "latin1") },
    "/meta-idna": { body: Buffer.from(html("<meta charset=idna>")) },
    "/meta-inconnue": { body: Buffer.from(html("<meta charset=utf8mb4>")) },
    "/meta-utf16": { body: Buffer.from(html("<meta charset=utf-16>")) },
    "/coupee": { body: Buffer.from(page), length: 100_000 },
    "/gzip-coupe": { body: gzip.subarray(0, -12), encoding: "gzip" },
    "/deflate-coupe": { body: deflateSync(page).subarray(0, -12), encoding: "deflate" },
    "/faux-gzip": { body: Buffer.from(page), encoding: "gzip" },
    "/brotli": { body: brotliCompressSync(page), encoding: "br" },
    "/bombe": { body: gzipSync(Buffer.alloc(5 * 1024 * 1024, "a")), encoding: "gzip" },
    "/bombe-deflate": { body: deflateSync(Buffer.alloc(5 * 1024 * 1024, "a")), encoding: "deflate" },
  };
  const server = createServer((request, response) => {
    const { body, type = "text/html", encoding, length = body.length } = pages[request.url!]!;
    response.writeHead(200, { "content-type": type, "content-length": length, ...(encoding ? { "content-encoding": encoding } : {}) });
    response.write(body, () => response.socket!.end());
  });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const session = await AgentSession.start(catalog, selector, undefined, { cwd: folder(t), subagents: "disabled" });
  t.after(() => session.close());
  const result = await session.runtime.execute(`import os
from unittest.mock import patch
obtenu = {}
with patch.dict(os.environ, {"HARNESS_NETWORK_MODE": "enabled", "HARNESS_NETWORK_GUARD": "host"}):
    for chemin in ${JSON.stringify(Object.keys(pages))}:
        try:
            page = await web.read("http://127.0.0.1:${(server.address() as AddressInfo).port}" + chemin)
            obtenu[chemin] = f"{page.title} | {page.text}"[:80]
        except (RuntimeError, ValueError) as erreur: obtenu[chemin] = str(erreur)
lisible = "Été à Orléans | déjà prêt"
attendu = {chemin: lisible for chemin in obtenu} | {
    "/coupee": "Web access failed (IncompleteRead)",
    "/gzip-coupe": "Unreadable compressed web content", "/deflate-coupe": "Unreadable compressed web content",
    "/faux-gzip": "Unreadable compressed web content", "/vide": " | ", "/brotli": "Unsupported web content encoding: 'br'",
    "/bombe": "Page exceeds 4 MiB", "/bombe-deflate": "Page exceeds 4 MiB"}
ecarts = {chemin: texte for chemin, texte in obtenu.items() if texte != attendu[chemin]}
assert not ecarts, ecarts`);
  assert.equal(result.status, "ok", JSON.stringify(result.error));
});

test("Interrompre une attente ferme la question et laisse le Python réutilisable", { timeout: 12000 }, async t => {
  const scripts = ['q = await user.ask("Direction ?")\nawait q.wait()', 'print(6 * 7)'];
  const session = await AgentSession.start({ ...catalog, stream(model) { return reply(model, scripts.shift()); } },
    selector, undefined, { cwd: folder(t), subagents: "disabled" });
  t.after(() => session.close());
  const seen: string[] = [];
  session.user.connect(event => {
    seen.push(event.type);
    if (event.type === "question") setTimeout(() => session.interrupt(), 30);
  }, true);
  await assert.rejects(session.runTurn("demander"), /interrupted/);
  assert.deepEqual(seen, ["question", "expired"]);
  const interrupted = session.agent.state.messages.findLast(message => message.role === "toolResult");
  assert.match(JSON.stringify(interrupted?.content), /\[error\.ename\]\\nKeyboardInterrupt/);
  assert.equal(session.runtime.hasActiveHostRequest, false);
  assert.throws(() => session.user.answer("q1", "tardive"), /expired/);
  assert.equal(await session.runTurn("suivant"), "fini");
  assert.match(JSON.stringify(session.agent.state.messages.at(-2)), /42/);
});

test("En entrée séquentielle une notification arrive et une question échoue sans attendre", async t => {
  const scripts = [`await user.notify("Information")
try: await user.ask("Question")
except RuntimeError as e: assert "interactive" in str(e)
else: assert False`];
  const session = await AgentSession.start({ ...catalog, stream(model) { return reply(model, scripts.shift()); } },
    selector, undefined, { cwd: folder(t) });
  const seen: string[] = [];
  session.user.connect(event => seen.push(event.type), false);
  await session.run("tester");
  assert.deepEqual(seen, ["notification"]);
  for (const m of session.agent.state.messages) if (m.role === "toolResult") assert.equal(m.isError, false, JSON.stringify(m.content));
});

test("Un sous-agent ne peut ni questionner ni notifier la personne", async t => {
  let mainId: string | undefined;
  const child = [`assert "user" not in globals()
from harness_user import user
for op in (user.ask("Version ?", options=["V2", "V3"]), user.notify("Information")):
    try: await op
    except RuntimeError as e: assert "Only the main agent can use dialogue" in str(e), e
    else: assert False
await task.finish(dict(status="done", artifact="refusé", checks=[], remaining=[]))`];
  const main = [`r = await task.wait(await task.spawn("demander"))
assert (r.status, r.artifact) == ("done", "refusé"), r`];
  const session = await AgentSession.start({ ...catalog, stream(model, _context, options) {
    return reply(model, (options?.sessionId === mainId ? main : child).shift());
  } }, selector, undefined, { cwd: folder(t), maxModelCalls: 4, onAgent(agent, id) { if (id === "main") mainId = agent.sessionId; } });
  t.after(() => session.close());
  const seen: string[] = [];
  session.user.connect(event => seen.push(event.type), true);
  await session.runTurn("tester");
  for (const m of session.agent.state.messages) if (m.role === "toolResult") assert.equal(m.isError, false, JSON.stringify(m.content));
  assert.deepEqual(seen, []);
});

test("Une réponse reçue pendant la dernière décision précède la remise", async t => {
  for (const structured of [false, true]) {
    let calls = 0;
    const session: AgentSession = await AgentSession.start({ ...catalog, stream(model, context) {
      calls++;
      if (calls === 1) return reply(model, 'q = await user.ask("Choix ?")');
      if (calls === 2) {
        session.user.answer("q1", "nouveau");
        return reply(model, structured ? 'await task.finish(dict(status="done",artifact="ancien",checks=[],remaining=[]))' : undefined);
      }
      assert.match(JSON.stringify(context.messages.at(-1)), /User answer available/);
      return reply(model, 'await task.finish(dict(status="done",artifact=q.answer,checks=[],remaining=[]))');
    } }, selector, undefined, { cwd: folder(t), maxModelCalls: 3 });
    session.user.connect(() => {}, true);
    assert.equal(JSON.parse(await session.run("tester")).artifact, "nouveau");
    assert.equal(calls, 3);
  }
});

test("Background cible le worker et une cellule ne peut pas emprunter la mission suivante", { timeout: 10000 }, async t => {
  let step = 0, target = "", accepted = false;
  const script = [
    `h = await task.spawn("première étape", keep=True)
assert (await task.wait(h)).artifact == 1
await task.follow_up(h, "nouvelle mission")
assert (await task.wait(h)).artifact == 2`,
    "import asyncio\ngate=asyncio.Event()\nawait gate.wait()\nawait task.request()",
    "await task.finish(dict(status='done', artifact=1, checks=[], remaining=[]))",
    "gate.set()\nr=await repl.wait('TARGET')\nassert r.status=='error' and 'originating turn' in r.error.evalue\nawait task.finish(dict(status='done', artifact=2, checks=[], remaining=[]))",
  ];
  const session = await AgentSession.start({ ...catalog, stream: model => reply(model, script[step++]?.replace("TARGET", target)) },
    selector, undefined, { cwd: folder(t), maxModelCalls: 4, onTrace(event) {
      if (event.type !== "cell_start" || !String(event.code).includes("gate=asyncio")) return;
      target = String(event.cellId);
      const agent = String(event.agentId);
      setTimeout(() => { accepted = session.background(agent, target) && !session.background(agent, target); }, 80);
    } });
  t.after(() => session.close());
  await session.runTurn("parent");
  assert.ok(accepted);
  assert.equal(step, 5);
  for (const m of session.agent.state.messages) if (m.role === "toolResult") assert.equal(m.isError, false, JSON.stringify(m.content));
});

test("un worker attend son calcul synchrone passé en arrière-plan sans relance", { timeout: 16000 }, async t => {
  let step = 0, target = "", accepted = false;
  const script = [
    "h = await task.spawn('calcul')\nassert (await task.wait(h)).artifact == 42",
    "import time\ntime.sleep(6.2)\n42",
    "r = await repl.wait('TARGET', timeout=300)\nprint(r)",
    "await task.finish(dict(status='done', artifact=int(r.result), checks=[], remaining=[]))",
  ];
  const session = await AgentSession.start({ ...catalog, stream: model => reply(model, script[step++]?.replace("TARGET", target)) },
    selector, undefined, { cwd: folder(t), maxModelCalls: 5, onTrace(event) {
      if (event.type !== "cell_start" || !String(event.code).includes("time.sleep")) return;
      target = String(event.cellId);
      const agent = String(event.agentId);
      setTimeout(() => { accepted = session.background(agent, target); }, 120);
    } });
  t.after(() => session.close());
  await session.runTurn("parent");
  assert.ok(accepted);
  assert.equal(step, 5);
  for (const m of session.agent.state.messages) if (m.role === "toolResult") assert.equal(m.isError, false, JSON.stringify(m.content));
});

test("Les pièces jointes sont lisibles par Python, les pixels ne vont qu'au premier appel du modèle", async t => {
  const root = folder(t), log = new SessionLog({ root, model: selector, mode: "chat", environment: {} });
  const traces: unknown[] = [], images: string[][] = [], frames: string[] = [];
  const stream: StreamFn = (model, context) => {
    images.push(context.messages.flatMap(m => m.role === "user" && Array.isArray(m.content)
      ? m.content.flatMap(block => block.type === "image" ? [block.mimeType] : []) : []));
    return reply(model, images.length === 1 ? "print('ok')" : undefined);
  };
  const session = await AgentSession.start({ ...catalog, stream }, selector, undefined, { cwd: root,
    resumeSave: { directory: log.directory, sessionId: log.identity.sessionId }, onAgent: log.onAgent, onTrace: e => traces.push(e) });
  const hub = new EngineHub(session, log), peer = { send(json: string) { frames.push(json); }, close() {}, buffered() { return 0; } };
  try {
    hub.attach(peer);
    const data = readFileSync("assets/octave-logo.png").toString("base64");
    const files = [{ name: "logo.png", data }, { name: "notes.txt", data: "YWJj" }];
    const send = (attachments = files) => hub.handle(peer, JSON.stringify({ type: "send_files", id: log.identity.sessionId, text: "Compare", attachments }));
    send();
    await hub.waitForTurn();
    assert.deepEqual(images, [["image/png"], []]);
    const history = session.agent.state.messages;
    const content = history.find(m => m.role === "user")?.content;
    const prompt = typeof content === "string" ? content : content?.[0]?.type === "text" ? content[0].text : "";
    const path = JSON.parse(prompt.split("Attachment directory: ").at(-1)!);
    const result = await session.runtime.execute(`from pathlib import Path\nprint((Path(${JSON.stringify(path)}) / '2-notes.txt').read_text())`);
    assert.equal(result.stdout.trim(), "abc");
    assert.equal(readFileSync(join(path, "1-logo.png")).toString("base64"), data);
    send();
    await hub.waitForTurn();
    assert.equal(images.length, 2);
    assert.equal(JSON.parse(frames.at(-1)!).type, "result");
    send([{ name: "notes.txt", data: "ZA==" }]);
    assert.equal(JSON.parse(frames.at(-1)!).ok, false);
    const events = readFileSync(log.path, "utf8");
    assert.match(events, /notes\.txt/);
    assert.ok(!events.includes(path));
    assert.ok(!JSON.stringify([traces, history, frames, events]).includes(data.slice(0, 100)));
  } finally { hub.close("Fin"); await session.close(); log.finish("finished"); }
});

test("interrompre la préparation des pièces jointes empêche tout appel au modèle", async t => {
  let calls = 0;
  const stream: StreamFn = model => { calls++; return reply(model); };
  const session = await AgentSession.start({ ...catalog, stream }, selector, undefined, { cwd: folder(t) });
  try {
    t.mock.method(session.runtime.images, "prepareUser", async () => { session.interrupt(); });
    const run = session.runTurn("Regarde", undefined, undefined, undefined, [{ name: "a.png", data: "YQ==" }]);
    await assert.rejects(run, /interrupted/);
    assert.equal(calls, 0);
  } finally { await session.close(); }
});

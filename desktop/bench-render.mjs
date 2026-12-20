// Depuis la racine d'Octave, avec les dépendances de la racine et de desktop installées.
// node desktop/bench-render.mjs [nombre de tours] [nombre pair de changements] [--verify]
// La racine de travail détermine la version évaluée, y compris quand le script vient d’un autre worktree.
import { createRequire } from "node:module";
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
const require = createRequire(resolve("package.json"));
const { _electron } = require("playwright");
const { build } = await import(pathToFileURL(require.resolve("vite")));
const { FakeEngine } = await import(pathToFileURL(resolve("features/web/support/fake-engine.ts")));
const { admitWorker } = await import(pathToFileURL(resolve("features/web/support/workers.ts")));
const { writeLive, settleTurn, runCell } = await import(pathToFileURL(resolve("features/web/support/fil.ts")));
const { startGuiServer } = await import(pathToFileURL(resolve("gui/server/static.ts")));
const turns = Number(process.argv[2] ?? 100),
  changes = Number(process.argv[3] ?? 6);
const verify = process.argv.includes("--verify");
assert(Number.isSafeInteger(turns) && turns > 0 && Number.isSafeInteger(changes) && changes >= 0 && changes % 2 === 0);
const scratch = mkdtempSync(join(tmpdir(), "octave-perf-"));
const root = join(scratch, "dist");
const main = join(scratch, "main.cjs");
const engine = new FakeEngine({ cwd: scratch }),
  other = new FakeEngine({ cwd: scratch });
const engines = { principal: engine, second: other };
// Compter les connexions côté moteur, y compris celles établies par un worker.
let sockets = 0;
const connected = new Set();
for (const { hub } of Object.values(engines)) {
  const attach = hub.attach.bind(hub),
    detach = hub.detach.bind(hub);
  hub.attach = (peer, since) => {
    sockets++;
    connected.add(peer);
    attach(peer, since);
  };
  hub.detach = (peer) => {
    connected.delete(peer);
    detach(peer);
  };
}
const row = (id, title) => ({
  id,
  title,
  folder: scratch,
  startedAt: new Date().toISOString(),
  model: "example",
  status: "finished",
});
const sessions = [
  row(engine.log.identity.sessionId, "Alpha"),
  row(other.log.identity.sessionId, "Bravo"),
  row(randomUUID(), "Archive"),
  ...Array.from({ length: 27 }, (_, i) => row(randomUUID(), "Previous " + i)),
];
const live = sessions.slice(0, 2).map((x) => x.id);
const find = (id) => (id === live[0] ? "principal" : id === live[1] ? "second" : undefined);
let app, gui;
try {
  for (const [i, e] of [engine, other].entries())
    for (let j = 0; j < turns; j++) {
      e.userMessage(j === 0 ? sessions[i].title : "Question " + j);
      e.assistantMessage("**Response " + j + "**\n\nOne line with `code` and *emphasis*.\n\n- First\n- Second");
      settleTurn(e);
    }
  const events = readFileSync(engine.log.path, "utf8")
    .trim()
    .split("\n")
    .map((line) => ({ ...JSON.parse(line), sessionId: sessions[2].id }));
  const marks = {
    "app/App.tsx": "const { state, connection } = store;",
    "components/layout/Sidebar.tsx": "const [query, setQuery]",
    "pages/session/Thread.tsx": 'const main = agentId === "main"',
    "components/content/Markdown.tsx": "const tree = useMemo",
    "components/thread/Composer.tsx": "const session = state.session;",
  };
  await build({
    configFile: resolve("gui/vite.config.ts"),
    logLevel: "error",
    build: { outDir: root },
    plugins: [
      {
        name: "count-renders",
        enforce: "pre",
        transform(code, id) {
          for (const [suffix, needle] of Object.entries(marks))
            if (id.endsWith("/gui/src/" + suffix)) {
              assert(code.includes(needle), suffix);
              const name = suffix.split("/").at(-1).split(".")[0];
              return code.replace(needle, "if(globalThis.counts) globalThis.counts." + name + "++; " + needle);
            }
        },
      },
    ],
  });
  gui = await startGuiServer({
    root,
    engine: (id = "principal") => {
      const e = engines[id];
      return e?.access && { ...e.access, id, sessionId: e.log.identity.sessionId };
    },
    engineForSession: find,
    supervisor: {
      async home(id) {
        return { folders: [], sessions, current: scratch, currentSession: engines[id].log.identity.sessionId, live };
      },
      async journal(id) {
        assert.equal(id, sessions[2].id);
        return { session: sessions[2], events, truncated: false };
      },
      async start({ resume }) {
        assert(live.includes(resume));
        return find(resume);
      },
    },
  });
  await engine.start(gui.origins);
  await other.start(gui.origins);
  writeFileSync(
    main,
    `const {app,BrowserWindow}=require("electron");app.dock?.hide();app.enableSandbox();
    app.whenReady().then(()=>{global.win=new BrowserWindow({show:false,width:1280,height:860,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false}});global.win.loadURL('about:blank')})`,
  );
  app = await _electron.launch({
    executablePath: createRequire(resolve("desktop/package.json"))("electron"),
    args: ["--user-data-dir=" + join(scratch, "profile"), main],
  });
  const p = await app.firstWindow({ timeout: 8000 });
  p.setDefaultTimeout(8000);
  let docs = 0,
    api = {};
  p.on("request", (r) => {
    if (r.resourceType() === "document") docs++;
    const path = new URL(r.url()).pathname;
    if (path.startsWith("/api/")) api[path] = (api[path] || 0) + 1;
  });

  await p.goto(gui.mintLink("principal"));
  const ready = async (title) => {
    await p.waitForFunction(
      ([title, turns]) =>
        document.querySelector("main:not([hidden]) h1")?.textContent === title &&
        document.querySelectorAll("main:not([hidden]) .turn.assistant").length === turns &&
        document.querySelectorAll(".nav-open").length >= 3 &&
        (title === "Archive" || document.querySelector(".nav-open[aria-current] .nav-state")?.textContent === "ready"),
      [title, turns],
    );
    await p.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  };
  await ready("Alpha");
  const switchTo = async (title) => {
    await p.locator("input[type=search]").fill("a");
    await p.waitForFunction(
      (t) => Array.from(document.querySelectorAll(".nav-open .ellipsis")).some((x) => x.textContent === t),
      title,
    );
    const before = await p.evaluate(() => {
      window.oldNav = document.querySelector("nav");
      return performance.timeOrigin;
    });
    const previous = { docs, sockets };
    api = {};
    const start = performance.now();
    await p.evaluate(
      (t) =>
        Array.from(document.querySelectorAll(".nav-open .ellipsis"))
          .find((x) => x.textContent === t)
          .click(),
      title,
    );
    await ready(title);
    const ms = Math.round(performance.now() - start);
    const dom = await p.evaluate(
      (t) => ({
        sameDoc: t === performance.timeOrigin,
        sameNav: window.oldNav === document.querySelector("nav"),
        search: document.querySelector("input[type=search]").value,
      }),
      before,
    );
    const result = { title, ms, docs: docs - previous.docs, sockets: sockets - previous.sockets, api, ...dom };
    await p.locator("input[type=search]").fill("");
    return result;
  };
  const navigation = [];
  for (let i = 0; i < changes; i++) navigation.push(await switchTo(i % 2 ? "Alpha" : "Bravo"));
  navigation.push(await switchTo("Archive"), await switchTo("Alpha"));
  await delay(120);
  console.log(JSON.stringify({ turns, navigation, connected: connected.size, workers: p.workers().length }));
  if (verify) {
    assert(navigation.every((x) => x.docs === 0 && x.sameDoc && x.sameNav && x.search === "a"));
    assert.equal(connected.size, 1);
    assert(p.workers().length <= 1);
  }
  const session = await p.context().newCDPSession(p);
  await session.send("Performance.enable");
  const metrics = async () =>
    Object.fromEntries((await session.send("Performance.getMetrics")).metrics.map(({ name, value }) => [name, value]));
  await delay(200);
  const duration = (a, b) =>
    Object.fromEntries(
      ["ScriptDuration", "TaskDuration", "LayoutDuration", "RecalcStyleDuration"].map((k) => [
        k,
        Math.round(1000 * (b[k] - a[k])),
      ]),
    );
  const reset = async () =>
    p.evaluate(() => {
      window.counts = { App: 0, Sidebar: 0, Thread: 0, Markdown: 0, Composer: 0 };
      window.mutations = 0;
      window.observer?.disconnect();
      window.observer = new MutationObserver((list) => (window.mutations += list.length));
      window.observer.observe(document.querySelector("nav"), {
        childList: true,
        subtree: true,
        attributes: true,
        characterData: true,
      });
    });
  const read = async () => p.evaluate(() => ({ ...window.counts, sidebarMutations: window.mutations }));
  await reset();
  await delay(1000);
  console.log(JSON.stringify({ idle: await read() }));
  for (let run = 0; run < 3; run++) {
    const prefix = "Run " + run + " ";
    writeLive(engine, prefix + "start");
    await p.waitForFunction((t) => document.querySelector(".streaming")?.textContent === t, prefix + "start");
    await delay(100);
    await reset();
    const a = await metrics();
    for (let i = 1; i <= 60; i++) {
      writeLive(engine, prefix + "word ".repeat(i) + i);
      await delay(22);
    }
    await p.waitForFunction(
      (t) => document.querySelector(".streaming")?.textContent === t,
      prefix + "word ".repeat(60) + "60",
    );
    await delay(80);
    const b = await metrics();
    const counts = await read();
    console.log(JSON.stringify({ turns, run, ...counts, ...duration(a, b) }));
    if (verify) {
      assert.equal(counts.Sidebar + counts.Thread + counts.App + counts.Composer, 0);
      assert(counts.Markdown > 0 && counts.Markdown <= 60);
    }
  }
  // Si on lit une réponse ancienne, une nouvelle ligne ne doit pas ramener en bas.
  const scroll = p.locator("main:not([hidden]) .scroll:has(.streaming)");
  const grow = async (n) => {
    writeLive(engine, "Paragraph. ".repeat(n) + "end" + n);
    await p.waitForFunction((end) => document.querySelector(".streaming")?.textContent.endsWith(end), "end" + n);
    await p.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  };
  await grow(500);
  assert(
    await scroll.evaluate((el) => el.scrollHeight > el.clientHeight && el.scrollHeight - el.scrollTop - el.clientHeight < 3),
  );
  await scroll.evaluate((el) => {
    el.scrollTop = 0;
  });
  await delay(100);
  await grow(600);
  assert.equal(await scroll.evaluate((el) => el.scrollTop), 0);
  console.log(JSON.stringify({ followEnd: true, keepReadingPosition: true }));
  // Les cellules et la fin du texte imposent un rendu structurel. Seules les nouvelles lignes le justifient.
  engine.assistantMessage("End");
  await p.locator(".streaming").waitFor({ state: "hidden" });
  await delay(100);
  await reset();
  const startCells = await metrics();
  for (let i = 0; i < 8; i++) {
    await runCell(engine, { code: "# Test " + i });
    await p.waitForFunction((n) => document.querySelectorAll(".thread .step-head").length === n, i + 1);
  }
  const cells = { ...(await read()), ...duration(startCells, await metrics()) };
  console.log(JSON.stringify({ cells }));
  if (verify) assert.equal(cells.Markdown + cells.Sidebar, 0);
  const active = runCell(engine, { code: "# Wait", gate: "bench" });
  await p.waitForFunction(() => document.querySelectorAll(".thread .step-head").length === 9);
  await delay(250);
  await reset();
  await delay(1200);
  const tick = await read();
  console.log(JSON.stringify({ tick }));
  if (verify) assert.equal(tick.Thread + tick.Markdown, 0);
  engine.open("bench");
  await active;
  // Seules les fréquences sont publiées. Le texte d’essai reste synthétique.
  let emit;
  engine.hub.onAgent(
    {
      subscribe(fn) {
        emit = fn;
        return () => {};
      },
    },
    "main",
  );
  const thought = (n) =>
    emit({
      type: "message_update",
      message: { role: "assistant", content: [{ type: "thinking", thinking: "Sample " + n }] },
    });
  thought(0);
  await p.locator(".thinking .step-head").click();
  await delay(120);
  await reset();
  for (let i = 1; i <= 6; i++) {
    thought(i);
    await p.waitForFunction((n) => document.querySelector(".thinking-text")?.textContent === "Sample " + n, i);
  }
  const thinking = await read();
  console.log(JSON.stringify({ thinking }));
  if (verify) assert.equal(thinking.Sidebar + thinking.Thread, 0);
  admitWorker(engine, { id: "worker", name: "Analyst" });
  await p.locator(".agent-capsule").click();
  const row = p.locator('[data-worker="worker"]');
  await row.waitFor();
  const send = async (selector, value) => {
    writeLive(engine, value, "worker");
    await p.waitForFunction(([sel, text]) => document.querySelector(sel)?.textContent === text, [selector, value]);
  };
  await send(".agent-preview", "Working");
  await send(".agent-preview", "Working more");
  await row.click();
  await send(".agent-detail .streaming", "Working even more");
  await send(".agent-detail .streaming", "Done");
  console.log(JSON.stringify({ workerPreview: true, workerThread: true }));
} finally {
  await app?.close();
  await gui?.close();
  await engine.close();
  await other.close();
  rmSync(scratch, { recursive: true, force: true });
}

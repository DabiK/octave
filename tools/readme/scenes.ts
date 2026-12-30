// Les scènes des photos du README. Elles suivent un seul bug : la connexion d'une boutique qui échoue depuis 17 h.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BotPanelPage } from "../../features/web/pages/bot-panel.ts";
import { BotsPage } from "../../features/web/pages/bots.ts";
import { ThreadDetails } from "../../features/web/pages/thread-details.ts";
import { WorkflowsPanel } from "../../features/web/pages/workflows-panel.ts";
import { showWidget } from "../../features/web/support/widgets.ts";
import { admitWorker, handIn, settleWorker } from "../../features/web/support/workers.ts";
import { Bots } from "../../gui/server/bots.ts";
import { Goals } from "../../src/bot/goals.ts";
import { Memory } from "../../src/bot/memory.ts";
import { BotStore, DEFAULT_SETTINGS } from "../../src/bot/store.ts";
import { ASTRA, Engine, pass, path, setClock, SOL } from "./stage.ts";
import type { Scene } from "./stage.ts";

/** Les cellules des forks, du workflow, de l'équipe et de la page viennent du README. `READ` et `KEEP` n'existent que sur la première image. */
const README = path("../../README.md");
const cellOf = (call: string) => [...readFileSync(README, "utf8").matchAll(/```python\n([\s\S]*?)\n```/g)].map(block => block[1]!).find(code => code.includes(call))!;
const python = (script: string, args: string[], cwd: string, input = "") => execFileSync(path("../../.venv/bin/python"), ["-B", path(script), ...args], { cwd, input, encoding: "utf8", env: { ...process.env, PYTHONPATH: path("../../python") } });

const READ = `from collections import Counter

logs = open("server.log").readlines()
errors = [line for line in logs if " 500" in line]

def count(by, lines=logs):
    part = ["hour", "minute", "route", "status"].index(by)
    return Counter(x.replace(":", " ").split()[part] for x in lines)

print(count("route", errors), "since", min(count("hour", errors)) + ":00")`;
const FORKS = cellOf("task.fork(");
const KEEP = `await task.merge(forks[1])
print(await failing(), "tests fail")`;

/** Tout sauf la barre latérale, déjà montrée par la première image. */
const beside = (height: number) => ({ x: 264, y: 0, width: 916, height });

/** L'app en entier : deux correctifs essayés dans deux forks, le bon fusionné, puis relu. */
const app: Scene = {
  width: 1180, height: 972, title: "Login is failing. Find out why.",
  prepare(engine) {
    engine.turn = async () => {
      engine.gauge();
      engine.cell(READ, { stdout: "Counter({'/login': 33377}) since 17:00\n" });
      const workers = [
        { id: "child:1", name: "bigger", kind: "fork", objective: "Make the pool bigger.", artifact: "3 of 12 tests still fail.", durationMs: 41_000, after: 41_000 },
        { id: "child:2", name: "give_back", kind: "fork", objective: "Always give the connection back.", artifact: "All 12 tests pass.", durationMs: 52_000, after: 11_000 },
        { id: "child:3", name: "review", kind: "spawn", objective: "Review the diff.", artifact: "Nothing left to fix.", durationMs: 38_000, after: 38_000 },
      ] as const;
      for (const w of workers.slice(0, 2)) admitWorker(engine, { ...w, model: SOL });
      engine.agentEvent({ type: "tool_execution_start", toolCallId: "forks", toolName: "python_repl", args: { code: FORKS } });
      engine.trace({ type: "cell_start", agentId: "main", toolCallId: "forks", cellId: "forks", code: FORKS } as never);
      for (const w of workers) {
        if (w.kind === "spawn") {
          // La cellule finit sur `task.wait` : le noyau rend les deux comptes rendus, écrits comme `Remise`.
          const reports = workers.slice(0, 2).map(({ artifact }) => `Handoff(status='done', artifact='${artifact}', checks=['npm test'], remaining=[], model='${SOL}')`);
          engine.trace({ type: "cell_end", agentId: "main", toolCallId: "forks", cellId: "forks", result: { status: "ok", stdout: "", result: `[${reports.join(", ")}]` } } as never);
          engine.agentEvent({ type: "tool_execution_end", toolCallId: "forks", toolName: "python_repl", isError: false });
          engine.cell(KEEP, { stdout: "0 tests fail\n" }); admitWorker(engine, { ...w, model: ASTRA });
        }
        pass(w.after);
        handIn(engine, w.id, { status: "done", artifact: w.artifact, checks: ["npm test"], remaining: [] });
        settleWorker(engine, w.id, { status: "done", durationMs: w.durationMs, resultStatus: "done" });
      }
      return "**Login works again.** Refused logins kept their database connection, so the pool ran dry at 17:00.\n\n- `give_back` merged, `bigger` left aside\n- 12 tests out of 12 pass\n- The review has nothing left to fix";
    };
  },
  async play({ app, page }) {
    setClock(-110_000); // le tour finit à l'heure réelle
    await app.composer.message.fill("Login is failing. Find out why.");
    await app.composer.message.press("Enter");
    await page.getByText("Login works again.").first().waitFor();
    setClock(0);
    await new ThreadDetails(app).unfold(2);
    await page.getByText("The review has nothing left to fix").scrollIntoViewIfNeeded();
    await page.waitForTimeout(6000); // l'annonce du dernier agent s'efface
    return page;
  },
};

/** Le suivi de la cellule du README, tracé par le vrai `@observe`. */
const workflow: Scene = {
  width: 1180, height: 850, title: "Fix the login bug.",
  prepare(engine, project) {
    const { cell, calls } = JSON.parse(python("workflow.py", [README, engine.log.identity.sessionId], project)) as { cell: string; calls: { name: string; model: string | null; seconds: number; artifact: string; remaining: string[] }[] };
    engine.turn = async () => {
      engine.gauge();
      engine.agentEvent({ type: "tool_execution_start", toolCallId: "ship", toolName: "python_repl", args: { code: cell } });
      engine.trace({ type: "cell_start", agentId: "main", toolCallId: "ship", cellId: "ship", code: cell } as never);
      for (const [index, { name, model, seconds, artifact, remaining }] of calls.entries()) {
        const id = `child:${index + 1}`;
        admitWorker(engine, { id, name, model: model ?? SOL, objective: name });
        pass(seconds * 1000);
        handIn(engine, id, { status: "done", artifact, remaining });
        settleWorker(engine, id, { status: "done", durationMs: seconds * 1000, resultStatus: "done" });
      }
      engine.trace({ type: "cell_end", agentId: "main", toolCallId: "ship", cellId: "ship", result: { status: "ok", stdout: "'ready to merge'" } } as never);
      engine.agentEvent({ type: "tool_execution_end", toolCallId: "ship", toolName: "python_repl", isError: false });
      return "**Ready to merge.** Two rounds with Sol, the last one with Astra.";
    };
  },
  async play({ app, page }) {
    setClock(-340_000);
    await app.composer.message.fill("Fix the login bug. Give Sol two tries, then switch to Astra. Stop when the review has nothing left.");
    await app.composer.message.press("Enter");
    await page.getByText("Ready to merge.").first().waitFor();
    setClock(0);
    const panel = new WorkflowsPanel(app);
    await panel.open();
    await panel.run("Fix login").click();
    await page.waitForTimeout(5000); // l'annonce du dernier agent s'efface
    return beside(850);
  },
};

/** Une page que l'agent assemble avec `ui.view`. */
const ui: Scene = {
  width: 1180, height: 1300, title: "Show me the errors by hour.",
  prepare(engine) {
    engine.turn = async () => {
      engine.gauge();
      const { html, title, data } = JSON.parse(python("view.py", [README], process.cwd())) as { html: string; title: string; data: unknown };
      showWidget(engine, title, html, data);
      return "Click an hour to see its routes.";
    };
  },
  async play({ app, page }) {
    await app.composer.message.fill("Show me the errors by hour.");
    await app.composer.message.press("Enter");
    await page.getByText("Click an hour").first().waitFor();
    await page.waitForTimeout(2500);
    const frame = (await page.locator("iframe").first().boundingBox())!, top = 66; // sous l'en-tête
    return { x: frame.x - 28, y: top, width: frame.width + 56, height: frame.y + frame.height + 60 - top };
  },
};

/** Deux workers qui s'écrivent pendant qu'ils travaillent, et ce qu'ils partagent. */
const agents: Scene = {
  width: 1180, height: 850, title: "Fix the login bug with a reviewer.",
  prepare(engine) {
    const ago = (seconds: number) => new Date(Date.now() - seconds * 1000).toISOString();
    engine.hub.bindCoordination(() => ({
      spaces: [],
      lots: [{ name: "jobs", lots: [{ id: "fix", version: 2, owner: "child:1", state: "reserved", title: "Give the connection back" }, { id: "review", version: 2, owner: "child:2", state: "reserved", title: "Look for missing tests" }] }],
      access: { "child:1": { jobs: "write" }, "child:2": { jobs: "write" } },
      messages: [{ seq: 1, from: "child:1", to: "child:2", text: "Refused logins now give their connection back.", receivedAt: ago(130) },
        { seq: 2, from: "child:2", to: "child:1", text: "No test covers a database error.", receivedAt: ago(70) }],
      progress: { "child:1": "Adding the missing test." }, reminders: {},
    }) as never);
    engine.turn = async () => {
      engine.gauge();
      engine.assistantMessage("One developer, one reviewer. They write to each other directly.");
      const code = cellOf("task.spawn(");
      engine.agentEvent({ type: "tool_execution_start", toolCallId: "team", toolName: "python_repl", args: { code } });
      engine.trace({ type: "cell_start", agentId: "main", toolCallId: "team", cellId: "team", code } as never);
      admitWorker(engine, { id: "child:1", name: "dev", model: SOL, objective: "Fix login.js." });
      admitWorker(engine, { id: "child:2", name: "reviewer", model: ASTRA, objective: "Review each change. Write to dev." });
      await engine.wait("photo"); // la cellule attend les deux workers
      return "";
    };
  },
  async play({ app, page }) {
    setClock(-160_000); // la cellule tourne depuis plus longtemps que le premier message
    await app.composer.message.fill("Fix the login bug with a reviewer.");
    await app.composer.message.press("Enter");
    await page.getByText("They write to each other directly.").first().waitFor();
    setClock(0);
    await app.openView("Lots");
    await page.waitForTimeout(2000);
    return beside(850);
  },
};

/** Souvenirs de Nova : sujet, sorte, qui l'a dit, jours écoulés, texte. */
const FACTS: [string, string, "owner" | "agent" | "external", number, string, true?][] = [
  ["shop/login", "lesson", "agent", 1, "Refused logins kept their database connection. The pool ran dry in the evening."],
  ["shop/login", "fact", "agent", 2, "Login errors end up in server.log."],
  ["shop/login", "decision", "owner", 6, "A login error never says which field is wrong.", true],
  ["shop/login", "fact", "agent", 9, "Sessions last 30 days, then ask for the password again."],
  ["shop/database", "fact", "agent", 2, "The pool holds 20 connections."],
  ["shop/database", "decision", "owner", 8, "No migration on a Friday.", true],
  ["shop/database", "lesson", "agent", 10, "The orders index makes the nightly export 4 times shorter."],
  ["shop/database", "fact", "agent", 12, "Backups run at 3:30."],
  ["shop/search", "fact", "agent", 3, "Search sorts by stock first, then by price."],
  ["shop/search", "lesson", "agent", 7, "An empty search used to load the whole catalog."],
  ["shop/cart", "fact", "agent", 4, "A cart is kept for 7 days."],
  ["shop/cart", "decision", "owner", 11, "The cart never shows a price without tax."],
  ["shop/cart", "fact", "agent", 13, "Half of the carts start on a phone."],
  ["tests", "decision", "owner", 9, "A fix always comes with a test.", true],
  ["tests", "lesson", "agent", 5, "Two test suites at once give false failures."],
  ["tests", "fact", "agent", 8, "The full suite takes 4 minutes."],
  ["deploy", "fact", "agent", 6, "A deployment takes 6 minutes, rollback included."],
  ["deploy", "decision", "owner", 12, "Nothing ships after 17:00.", true],
  ["deploy", "lesson", "agent", 3, "Clearing the cache after a deployment avoids stale prices."],
  ["payments", "fact", "external", 4, "The payment provider stops its v2 API on March 31."],
  ["payments", "lesson", "agent", 7, "A payment webhook can arrive twice. Its event id avoids a double charge."],
  ["payments", "decision", "owner", 13, "No card number is ever stored."],
  ["payments", "fact", "agent", 10, "Refunds leave within 5 working days."],
  ["preferences", "preference", "owner", 13, "Short answers, the conclusion first.", true],
  ["preferences", "preference", "agent", 5, "Reports are read before 9:00."],
  ["preferences", "preference", "agent", 2, "One thread per subject."],
  ["team", "person", "owner", 11, "Ines decides on screens. Show her a picture first."],
  ["team", "person", "agent", 6, "Marc answers customers from Monday to Thursday."],
  ["support", "lesson", "agent", 4, "Requests go up by half before a long weekend."],
  ["support", "fact", "external", 1, "Three customers could not log in last night."],
];

/** Nova, un vrai bot dans sa vraie base : ce qu'il a retenu en deux semaines. Seul son moteur est simulé. */
const bot: Scene = {
  width: 1180, height: 705, title: "Login is failing. Find out why.",
  async prepare(_engine, project, engines) {
    const settings = mkdtempSync(join(tmpdir(), "octave-readme-bots-")), id = "b_000000000001", directory = join(settings, "bots", id), day = 86_400_000;
    process.once("exit", () => rmSync(settings, { recursive: true, force: true }));
    const nova = new Engine(project); let clock = Date.now();
    const store = new BotStore(directory, { create: true, now: () => clock }), memory = new Memory(store), start = Date.now();
    store.saveSettings({ ...DEFAULT_SETTINGS, name: "Nova", folder: project, model: SOL, effort: "high" });
    store.setMeta("session", nova.log.identity.sessionId);
    for (const [subject, kind, trust, days, text, essential] of FACTS) {
      clock = start - days * day;
      memory.note({ text, subject, kind, essential }, { trust, author: trust === "owner" ? "owner" : "agent", label: trust === "external" ? "Hook · Support desk" : trust === "owner" ? "Written by you" : "Conversation" });
    }
    clock = start;
    new Goals(store).propose({ title: "Keep login up", why: "Three evenings of errors this month.", doneWhen: "No error on /login for 7 days." });
    store.close();
    engines.set("nova", nova);
    nova.userMessage("What happened last night?");
    nova.assistantMessage("Login failed from 17:00. Refused logins kept their connection, and the pool ran dry. A session wrote the fix: 12 tests out of 12 pass. It waits for your review.");
    nova.gauge(9_200);
    const service = new Bots({ settings, ask: async () => ({ text: '{"summary":"","operations":[]}' }) as never, fetch: async () => { throw new Error("Pas de réseau sur ce plateau."); },
      session: async () => { throw new Error("Pas de session sur ce plateau."); }, launch: async () => ({ id: "nova", stop: async () => { /* Fermé avec la scène. */ } }) });
    await service.start();
    process.once("beforeExit", () => { void service.close(); });
    return request => service.request(request);
  },
  async play({ page }) {
    await new BotsPage(page).open("Nova");
    const bots = new BotsPage(page), panel = new BotPanelPage(page);
    await page.waitForTimeout(2500);
    if (await bots.openPanel.isVisible()) await bots.openPanel.click();
    await panel.show("Memory");
    await page.waitForTimeout(3000); // la pieuvre se rassemble
    return beside(705);
  },
};

/** Les fournisseurs, dans les réglages. */
const providers: Scene = {
  width: 1180, height: 972, title: "Login is failing. Find out why.",
  async play({ app, page }) {
    await app.sidebar.settings.click();
    await page.getByRole("button", { name: "Providers" }).first().click();
    await page.waitForTimeout(1500);
    return { x: 452, y: 85, width: 720, height: 765 };
  },
};

export const scenes: Record<string, Scene> = { app, workflow, ui, agents, bot, providers };

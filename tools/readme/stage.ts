// Le plateau des photos du README : la vraie page, son vrai serveur, et le moteur simulé des scénarios. Aucun modèle n'est appelé.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Browser, Locator, Page } from "playwright";
import { OctavePage } from "../../features/web/pages/octave-page.ts";
import { FakeControl } from "../../features/web/support/fake-control.ts";
import { FakeEngine } from "../../features/web/support/fake-engine.ts";
import type { BotRequest, BotSummary } from "../../gui/bot-contract.ts";
import { startGuiServer } from "../../gui/server/static.ts";
import { readWorkflows } from "../../gui/server/workflows.ts";
import { EngineHub } from "../../src/engine/hub.ts";
import { SessionLog } from "../../src/session-log.ts";

export const SOL = "openai/gpt-6.2-sol", ASTRA = "openai/gpt-6.3-astra";
export const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));

/** L'horloge des tours simulés : ils durent ce qu'ils auraient duré, sans attendre. */
const RealDate = Date; let skew = 0;
globalThis.Date = class extends RealDate { constructor(...args: unknown[]) { super(...(args.length ? args : [RealDate.now() + skew]) as []); } static override now() { return RealDate.now() + skew; } } as DateConstructor;
export const setClock = (ms: number) => { skew = ms; };
export const pass = (ms: number) => { skew += ms; };

/** Le moteur simulé, avec un vrai nom de modèle dans le journal. */
export class Engine extends FakeEngine {
  constructor(cwd: string) {
    super({ cwd });
    const self = this as unknown as { log: SessionLog; hub: EngineHub };
    self.log = new SessionLog({ root: this.root, cwd, model: SOL, mode: "chat", environment: {} });
    self.hub = new EngineHub(this.session(), self.log);
    const control = new FakeControl({ engine: this } as never, SOL, { openai: "oauth" } as never);
    (control as unknown as { catalog: unknown }).catalog = [{ id: SOL, name: "GPT-6.2 Sol", provider: "openai", contextWindow: 400_000, suggested: true }, { id: ASTRA, name: "GPT-6.3 Astra", provider: "openai", contextWindow: 400_000 }];
    control.effort = "high";
    this.hub.bindControl(control);
    // Les deux fenêtres d'un abonnement ChatGPT, telles que ses en-têtes les annoncent.
    const inHours = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
    this.hub.bindProviderUsage(() => ({ providers: [{ id: "openai", models: [], limits: { at: new Date().toISOString(), status: 200, other: [], windows: [
      { id: "codex:primary", label: "5 hours", unit: "percent", windowMinutes: 300, usedPercent: 24, resetsAt: inHours(3) },
      { id: "codex:secondary", label: "Week", unit: "percent", windowMinutes: 10_080, usedPercent: 61, resetsAt: inHours(72) },
    ] } }] }));
  }
  gauge(tokens = 18_400) { this.trace({ type: "context_gauge", agentId: "main", tokens, window: 400_000, percent: Math.round(tokens / 4000), source: "usage" } as never); }
}

export interface Stage { engine: Engine; project: string; app: OctavePage; page: Page; engines: Map<string, Engine> }
export interface Clip { x: number; y: number; width: number; height: number }
export interface Scene {
  width: number; height: number;
  /** Première phrase de la personne : le titre de la session. */
  title: string;
  /** Prépare le moteur et rend le service des bots, si la scène a le sien. */
  prepare?(engine: Engine, project: string, engines: Map<string, Engine>): void | ((request: BotRequest) => Promise<unknown>) | Promise<void | ((request: BotRequest) => Promise<unknown>)>;
  /** Met la page en place et rend ce qu'il faut cadrer : toute la page, un élément ou un rectangle. */
  play(stage: Stage): Promise<Locator | Page | Clip>;
}

/** Joue une scène et la photographie en sombre puis en clair, dans `assets/readme/<name>-<thème>.webp`. */
export async function shoot(browser: Browser, name: string, scene: Scene): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "octave-readme-")), project = join(root, "shop");
  mkdirSync(project);
  const engine = new Engine(project), engines = new Map([["principal", engine]]), now = Date.now();
  const past = (title: string, hours: number) => ({ id: crypto.randomUUID(), folder: project, startedAt: new Date(now - hours * 3_600_000).toISOString(), status: "finished", model: SOL, title });
  const sessions = [past("Index the search tables", 3), past("Why is CI slow on Mondays?", 26), past("Draft the 2.4 release notes", 49)];
  // Un bot au repos, qui a lancé une session et attend une décision.
  const tomorrow = new Date(now + 86_400_000); tomorrow.setHours(9, 0, 0, 0);
  const nova: BotSummary = { id: "b_000000000001", name: "Nova", state: "idle", model: SOL, unread: 0, waiting: 1, started: [sessions[1]!.id], nextAt: tomorrow.toISOString() };
  const bots = await scene.prepare?.(engine, project, engines);
  const id = engine.log.identity.sessionId;
  const supervisor = {
    bots: bots ?? (async (request: BotRequest) => {
      if (request.action === "watch" && request.wait !== false) await new Promise(() => { /* Rien ne change pendant la photo. */ });
      return { revision: 1, bots: [nova], fresh: [] };
    }),
    async home() { return { folders: [{ path: project, openedAt: new Date(now).toISOString(), sessions: 4, active: 1 }], sessions: [{ id, folder: project, startedAt: new Date(now).toISOString(), status: "running", model: SOL, title: scene.title }, ...sessions], current: project, currentSession: id }; },
    projectFolder: () => project, workflows: () => readWorkflows(project, [id]), async start() { return "principal"; }, async journal() { return { events: [], truncated: false }; },
  };
  const gui = await startGuiServer({ root: path("../../gui/dist"), supervisor,
    engine: (wanted = "principal") => { const found = engines.get(wanted); return found?.access && { ...found.access, id: wanted, sessionId: found.log.identity.sessionId }; },
    engineForSession: (session: string) => [...engines].find(([, item]) => item.log.identity.sessionId === session)?.[0] } as never);
  for (const item of engines.values()) await item.start(gui.origins);
  const context = await browser.newContext({ locale: "en-US", colorScheme: "dark", viewport: { width: scene.width, height: scene.height }, deviceScaleFactor: 2 });
  try {
    const page = await context.newPage(), app = new OctavePage(page);
    await app.goto(gui.mintLink("principal"));
    const target = await scene.play({ engine, project, app, page, engines });
    for (const theme of ["dark", "light"] as const) {
      await page.emulateMedia({ colorScheme: theme });
      await page.waitForTimeout(1500);
      const png = join(root, `${theme}.png`);
      if ("screenshot" in target) await target.screenshot({ path: png }); else await page.screenshot({ path: png, clip: target });
      execFileSync("cwebp", ["-quiet", "-q", "84", "-m", "6", "-sharp_yuv", png, "-o", path(`../../assets/readme/${name}-${theme}.webp`)]);
    }
  } finally {
    await context.close();
    await gui.close();
    for (const item of engines.values()) await item.close();
    rmSync(root, { recursive: true, force: true });
  }
}

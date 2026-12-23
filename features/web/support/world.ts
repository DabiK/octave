// Monde de chaque scénario de la page web : un faux moteur, le vrai serveur de la page et un contexte Chromium neuf.
// Les étapes n'agissent et ne vérifient que par les page objects (features/web/pages), jamais par le store.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { After, AfterAll, Before, BeforeAll, Status, World, setDefaultTimeout, setWorldConstructor } from "@cucumber/cucumber";
import { chromium } from "playwright";
import type { Browser, BrowserContext, BrowserContextOptions, Page } from "playwright";
import { startGuiServer } from "../../../gui/server/static.ts";
import type { EngineAccess, GuiServer, Supervisor } from "../../../gui/server/static.ts";
import { OctavePage } from "../pages/octave-page.ts";
import { homeLauncher } from "./home-launcher.ts";
import { FakeEngine } from "./fake-engine.ts";

setDefaultTimeout(20_000);
const repo = fileURLToPath(new URL("../../../", import.meta.url));
let browser: Browser | undefined;
let dist = "";

// La page est construite une fois par exécutant parallèle, depuis les sources : un scénario ne dépend pas d'un gui/dist périmé.
// Chacun écrit dans son propre dossier : le verrou de Vite, qui refuse deux constructions à la fois, ne protège rien ici.
BeforeAll({ timeout: 180_000 }, async () => {
  dist = mkdtempSync(join(tmpdir(), "octave-bdd-page-"));
  execFileSync(join(repo, "node_modules/.bin/vite"), ["build", "--config", join(repo, "gui/vite.config.ts"), "--outDir", dist, "--emptyOutDir", "--logLevel", "warn", "--bypass-lock"],
    { cwd: repo, stdio: ["ignore", "inherit", "inherit"] });
  // Chromium complet (celui de `npm run setup:browser`) en mode sans fenêtre : le shell sans tête n'est pas installé.
  browser = await chromium.launch({ channel: "chromium" });
});

/** Dossier de la page construite pour cette exécution, pour relancer un serveur de la page sur les mêmes fichiers. */
export function builtPageRoot(): string {
  if (!dist) throw new Error("Page pas encore construite.");
  return dist;
}

AfterAll(async () => {
  await browser?.close();
  if (dist) rmSync(dist, { recursive: true, force: true });
});

export class OctaveWorld extends World {
  engine!: FakeEngine;
  /** Dossier réel du projet de la page, isolé par scénario et commun à ses moteurs successifs. */
  project?: string;
  withoutLauncher = false;
  /** App ouverte sans projet : le moteur de la page attend qu'on choisisse un dossier. */
  withoutProject = false;
  supervisor?: Supervisor;
  /** Options du contexte Chromium (thème, stockage…), à régler avant l'ouverture. */
  contextOptions: BrowserContextOptions = {};
  /** Préparation de l'onglet avant le chargement du lien : `routeWebSocket`, `addInitScript`… */
  beforeOpen?: (page: Page) => Promise<void>;
  /** Moteur remis par le serveur de la page pour l'identifiant demandé ; le faux moteur du scénario par défaut. */
  engines = new Map<string, FakeEngine>();
  resolveEngine(id = "principal"): EngineAccess | undefined {
    const engine = this.engines.get(id);
    return engine?.access && { ...engine.access, id, sessionId: engine.log.identity.sessionId, ...(this.withoutProject && id === "principal" ? { waiting: true as const } : {}) };
  }
  engineForSession(session: string): string | undefined {
    const live = [...this.engines].filter(([, engine]) => engine.access);
    return (live.find(([, engine]) => engine.log.identity.sessionId === session)
      ?? live.find(([, engine]) => engine.log.identity.resumedFrom === session))?.[0];
  }
  gui?: GuiServer;
  context?: BrowserContext;
  page?: Page;
  octave?: OctavePage;

  /** Démarre le serveur de la page et le moteur, puis ouvre le lien à clé unique comme le lanceur. */
  async openInterface(): Promise<OctavePage> {
    this.engines.set("principal", this.engine);
    if (!this.withoutLauncher && !this.supervisor) homeLauncher(this);
    this.gui = await startGuiServer({ root: dist, engine: id => this.resolveEngine(id),
      engineForSession: session => this.engineForSession(session), supervisor: this.supervisor });
    await this.engine.start(this.gui.origins);
    this.context = await browser!.newContext({ locale: "fr-FR", ...this.contextOptions });
    this.page = await this.context.newPage();
    await this.beforeOpen?.(this.page);
    this.octave = new OctavePage(this.page);
    // Sans projet, le lien mène à l'accueil : aucune zone de saisie de session à attendre.
    if (this.withoutProject) await this.page.goto(this.gui.mintLink("principal", "/sessions/new"));
    else await this.octave.goto(this.gui.mintLink("principal"));
    return this.octave;
  }

  /** La page ouverte ; une étape qui la lit avant l'ouverture est une erreur d'écriture du scénario. */
  get app(): OctavePage {
    if (!this.octave) throw new Error("Interface pas encore ouverte : ajoutez l'étape « l'interface ouverte sur la session ».");
    return this.octave;
  }
}

setWorldConstructor(OctaveWorld);

Before(function (this: OctaveWorld) {
  this.project = mkdtempSync(join(tmpdir(), "octave-bdd-projet-"));
  this.engine = new FakeEngine({ cwd: this.project });
});

After(async function (this: OctaveWorld, { result }) {
  try {
    if (result?.status === Status.FAILED && this.page) this.attach(await this.page.screenshot({ fullPage: true }), "image/png");
  } finally {
    try { await this.context?.close(); }
    finally {
      try { await this.gui?.close(); }
      finally {
        try { await this.engine.close(); }
        finally { if (this.project) rmSync(this.project, { recursive: true, force: true }); }
      }
    }
  }
});

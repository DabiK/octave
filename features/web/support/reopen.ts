// Réouverture de la page hors du lien à clé : adresse simple dans un nouvel onglet, sur l'autre origine ou dans un autre
// profil, moteur remplacé, lanceur redémarré sur le même port. Le nouvel onglet devient la page du scénario.
import { After } from "@cucumber/cucumber";
import type { BrowserContext, Page } from "playwright";
import { startGuiServer } from "../../../gui/server/static.ts";
import type { GuiServer } from "../../../gui/server/static.ts";
import { OctavePage } from "../pages/octave-page.ts";
import { FakeEngine } from "./fake-engine.ts";
import { builtPageRoot } from "./world.ts";
import type { OctaveWorld } from "./world.ts";

const cleanups = new WeakMap<OctaveWorld, (() => Promise<void>)[]>();
function onCleanup(world: OctaveWorld, cleanup: () => Promise<void>): void {
  const list = cleanups.get(world) ?? [];
  list.push(cleanup);
  cleanups.set(world, list);
}

After(async function (this: OctaveWorld) {
  for (const cleanup of (cleanups.get(this) ?? []).reverse()) await cleanup().catch(() => {});
});

function gui(world: OctaveWorld): GuiServer {
  if (!world.gui) throw new Error("Interface pas encore ouverte : ajoutez l'étape « l'interface ouverte sur la session ».");
  return world.gui;
}

/** Adresse sans fragment, donc sans clé, du moteur `engine` : celle que la page garde après son ouverture. */
export function plainAddress(world: OctaveWorld, engine = "principal", origin = 0): string {
  // Le favori de la page garde l'identifiant initial même si son moteur est remplacé.
  const sessionId = engine === "principal" ? world.engine.log.identity.sessionId : world.resolveEngine(engine)?.sessionId;
  if (!sessionId) throw new Error("Session du moteur inconnue.");
  return `${gui(world).origins[origin]}/sessions/${sessionId}`;
}

export function legacyAddress(world: OctaveWorld, engine = "principal", origin = 0): string {
  return `${gui(world).origins[origin]}/?moteur=${encodeURIComponent(engine)}`;
}

/** L'onglet devient la page du scénario : les étapes suivantes lisent celui-ci. */
function adopt(world: OctaveWorld, page: Page): void {
  world.page = page;
  world.octave = new OctavePage(page);
}

/** Ouvre `url` dans un nouvel onglet du même navigateur, sans attendre le direct : la page peut refuser l'accès. */
export async function openInNewTab(world: OctaveWorld, url: string): Promise<void> {
  const page = await world.context!.newPage();
  adopt(world, page);
  await page.goto(url);
}

/** Ouvre `url` dans un autre profil du navigateur : un contexte neuf, sans le stockage du premier. */
export async function openInOtherProfile(world: OctaveWorld, url: string): Promise<void> {
  const context: BrowserContext = await world.context!.browser()!.newContext({ locale: "fr-FR", ...world.contextOptions });
  onCleanup(world, () => context.close());
  const page = await context.newPage();
  adopt(world, page);
  await page.goto(url);
}

/** Un nouveau moteur remplace celui de la session de la page, comme après son redémarrage : autre adresse, autre jeton. */
export async function replacePageEngine(world: OctaveWorld): Promise<void> {
  const engine = new FakeEngine({ cwd: world.engine.log.identity.cwd });
  onCleanup(world, () => engine.close());
  await engine.start(gui(world).origins);
  world.engines.set("principal", engine);
}

/** Arrête le serveur de la page puis le relance sur le même port, avec les mêmes moteurs : sa clé de signature est neuve. */
export async function restartLauncher(world: OctaveWorld): Promise<void> {
  const old = gui(world), root = builtPageRoot();
  await old.close();
  world.gui = await startGuiServer({ root, port: old.port, engine: id => world.resolveEngine(id),
    engineForSession: session => world.engineForSession(session), supervisor: world.supervisor });
}

/** Navigateur qui refuse le stockage local à chaque page du profil, comme un réglage de confidentialité strict. */
export function refuseStorage(world: OctaveWorld): void {
  const previous = world.beforeOpen;
  world.beforeOpen = async page => {
    await previous?.(page);
    await page.context().addInitScript(() => {
      Object.defineProperty(window, "localStorage", { configurable: true, get() { throw new DOMException("Stockage refusé.", "SecurityError"); } });
    });
  };
}

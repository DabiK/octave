import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { matchesModel, modelSections } from "../gui/src/components/providers/models.ts";
import type { ModelChoice, Settings } from "../gui/src/protocol/frames.ts";
import { AgentRunError } from "../src/agent-run.ts";
import { createEngineControl } from "../src/engine/control.ts";
import type { EngineControl } from "../src/engine/control.ts";
import { EngineHub } from "../src/engine/hub.ts";
import { parseCommand } from "../src/engine/protocol.ts";
import type { EngineMessage } from "../src/engine/protocol.ts";
import { createModelAccess } from "../src/models.ts";
import { readPreferences, writePreferences } from "../src/preferences.ts";
import { SessionLog } from "../src/session-log.ts";

function directory(t: TestContext): string {
  const root = mkdtempSync(join(tmpdir(), "octave-favoris-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}
const model = (id: string, name: string, extra: Partial<ModelChoice> = {}): ModelChoice =>
  ({ id, name, provider: id.split("/")[0]!, connected: true, contextWindow: 1, ...extra });
const settings = { model: "openai/gpt-5.5",
  providers: [["openai", "ChatGPT"], ["anthropic", "Claude"], ["opencode-go", "OpenCode Go"]].map(([id, name]) => ({ id, name, method: "key", connection: "key" })),
  models: [model("openai/gpt-4.1", "GPT-4.1"), model("openai/gpt-5.5", "GPT-5.5"), model("openai/gpt-6.2-sol", "GPT-6.2 Sol", { suggested: true }),
    model("anthropic/claude-haiku-5-5", "Claude Haiku 5.5", { connected: false }),
    model("opencode-go/claude-haiku-5-5", "Claude Haiku 5.5"), model("opencode-go/kimi-k3.1-pro", "Kimi K3.1 Pro")] } as unknown as Settings;
const shown = (favorites: string[], query = "") => modelSections(settings, favorites, query).map(section => [section.title, ...section.models.map(item => item.id)]);

test("les favoris passent en tête, dans l'ordre où ils ont été ajoutés, et quittent leur fournisseur", () => {
  assert.deepEqual(shown([]), [
    ["ChatGPT", "openai/gpt-6.2-sol", "openai/gpt-5.5", "openai/gpt-4.1"],
    ["OpenCode Go", "opencode-go/claude-haiku-5-5", "opencode-go/kimi-k3.1-pro"]], "un fournisseur sans modèle joignable n'a pas de groupe");
  assert.deepEqual(shown(["opencode-go/kimi-k3.1-pro", "openai/gpt-5.5"]), [
    ["Favorites", "opencode-go/kimi-k3.1-pro", "openai/gpt-5.5"],
    ["ChatGPT", "openai/gpt-6.2-sol", "openai/gpt-4.1"],
    ["OpenCode Go", "opencode-go/claude-haiku-5-5"]]);
  assert.deepEqual(shown(["anthropic/claude-haiku-5-5", "openai/disparu"]), shown([]), "un favori sans accès ou sorti du catalogue n'est pas proposé");
  assert.deepEqual(shown(["opencode-go/kimi-k3.1-pro"], "gpt"), [["ChatGPT", "openai/gpt-6.2-sol", "openai/gpt-5.5", "openai/gpt-4.1"]], "la recherche vaut aussi pour les favoris");
});

test("la recherche ignore la casse, les séparateurs et l'ordre des mots", () => {
  const found = (query: string) => settings.models.filter(item => matchesModel(item, settings.providers.find(provider => provider.id === item.provider)!.name, query)).map(item => item.id);
  assert.deepEqual(found("GPT5.5"), ["openai/gpt-5.5"]);
  assert.deepEqual(found("gpt 5.5"), ["openai/gpt-5.5"]);
  assert.deepEqual(found("5.5 haiku"), ["anthropic/claude-haiku-5-5", "opencode-go/claude-haiku-5-5"]);
  assert.deepEqual(found("haiku opencode"), ["opencode-go/claude-haiku-5-5"]);
  assert.deepEqual(found("chatgpt sol"), ["openai/gpt-6.2-sol"], "le nom affiché du fournisseur");
  assert.deepEqual(found("anthropic"), ["anthropic/claude-haiku-5-5"], "son identifiant");
  assert.deepEqual(found("gpt haiku"), []);
  assert.equal(found("  ").length, settings.models.length);
});

test("les favoris restent dans les préférences, à côté des autres réglages", async t => {
  const root = directory(t), access = createModelAccess({});
  const control = createEngineControl({ access, session: () => undefined, authDirectory: root, signal: new AbortController().signal });
  await control.setDefault({ effort: "low" });
  await control.setFavorite!("openai/gpt-4.1", true);
  await control.setFavorite!("opencode-go/deepseek-v4.1-flash", true);
  await control.setFavorite!("openai/gpt-4.1", true);
  assert.deepEqual(readPreferences(root), { effort: "low", favoriteModels: ["openai/gpt-4.1", "opencode-go/deepseek-v4.1-flash"] }, "ajouté deux fois, un favori garde sa place");
  await assert.rejects(control.setFavorite!("openai/modele-inexistant", true), AgentRunError);

  // Une autre session ouverte écrit dans le même fichier : chaque geste n'ajoute ou ne retire que son modèle.
  const other = createEngineControl({ access, session: () => undefined, authDirectory: root, signal: new AbortController().signal });
  await other.setFavorite!("openai/gpt-4.1-mini", true);
  await control.setFavorite!("openai/gpt-4.1", false);
  assert.deepEqual(readPreferences(root).favoriteModels, ["opencode-go/deepseek-v4.1-flash", "openai/gpt-4.1-mini"]);

  // Un favori sorti du catalogue se retire quand même, et une liste vide ne laisse rien dans le fichier.
  writePreferences(root, { favoriteModels: ["openai/disparu"] });
  await control.setFavorite!("openai/disparu", false);
  assert.deepEqual(readPreferences(root), { effort: "low" });

  for (const [stored, read] of [["openai/gpt-4.1", undefined], [[], undefined], [["openai/gpt-4.1", 3, "", "openai/gpt-4.1"], ["openai/gpt-4.1"]]] as const) {
    writeFileSync(join(root, "preferences.json"), JSON.stringify({ favoriteModels: stored, effort: "low" }));
    assert.deepEqual(readPreferences(root), { effort: "low", ...(read ? { favoriteModels: [...read] } : {}) }, "une liste abîmée ne garde que ses modèles lisibles");
  }
});

test("le moteur change un favori à la demande de la page, même pendant un tour, et publie la liste", async t => {
  const command = { type: "set_favorite", id: "a", model: "openai/gpt-essai", favorite: true };
  assert.deepEqual(parseCommand(JSON.stringify(command)), command);
  for (const wrong of [{ model: "sans fournisseur" }, { model: undefined }, { favorite: "oui" }, { favorite: undefined }])
    assert.equal(parseCommand(JSON.stringify({ ...command, ...wrong })).type, "ack", "une commande mal formée est refusée");

  const root = directory(t), log = new SessionLog({ root, mode: "chat", model: "openai/gpt-essai", environment: {} });
  let release = () => {};
  const hub = new EngineHub({ closed: false, interrupt() {}, runTurn: () => new Promise<string>(resolve => { release = () => resolve("fini"); }) }, log);
  const frames: EngineMessage[] = [];
  const peer = { send(json: string) { frames.push(JSON.parse(json) as EngineMessage); }, close() {}, buffered: () => 0 };
  const answer = async (id: string) => {
    for (let tries = 0; tries < 400; tries++) {
      const ack = frames.find(frame => frame.type === "ack" && frame.id === id);
      if (ack) return ack;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    throw new Error("Attente dépassée.");
  };
  const favoriteModels: string[] = [];
  const control = { async settings() { return { ...settings, favoriteModels }; }, async setFavorite(id: string) { favoriteModels.push(id); } } as unknown as EngineControl;
  hub.bindControl(control);
  hub.attach(peer);
  hub.handle(peer, JSON.stringify({ type: "send", id: "tour", text: "bonjour" }));
  hub.handle(peer, JSON.stringify(command));
  assert.deepEqual(await answer("a"), { type: "ack", id: "a", ok: true });
  assert.deepEqual(frames.filter(frame => frame.type === "settings").at(-1)?.settings.favoriteModels, ["openai/gpt-essai"]);
  delete control.setFavorite;
  hub.handle(peer, JSON.stringify({ ...command, id: "b" }));
  assert.deepEqual(await answer("b"), { type: "ack", id: "b", ok: false, reason: "Favorite models are unavailable on this engine." });
  release();
  await hub.waitForTurn();
  // Avant le retrait du dossier, sinon la fermeture du journal échoue.
  log.finish("finished");
});

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { loadAgentResources } from "../src/agent-resources.ts";

const pi = "@earendil-works/pi-coding-agent";
const entry = import.meta.resolve(pi);

test("le projet charge les trois fonctions publiques de Pi sans initialiser toute sa CLI", async t => {
  const cwd = mkdtempSync(join(tmpdir(), "octave-ressources-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const dir = join(cwd, ".agents/skills/local");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(cwd, "AGENTS.md"), "Instruction du projet");
  writeFileSync(join(dir, "SKILL.md"), "---\nname: local\ndescription: Guide du projet\n---\n");
  const loaded = new Set<string>();
  const hook = registerHooks({ load(url, context, next) { loaded.add(url); return next(url, context); } });
  t.after(() => hook.deregister());
  const result = await loadAgentResources(cwd, "project");
  assert.match(result.prompt, /Instruction du projet/);
  assert.match(result.prompt, /Guide du projet/);
  assert.equal(loaded.has(entry), false);

  // Une mise à jour de Pi ne doit pas laisser une ancienne implémentation derrière ses réexports.
  const initial = new Set(loaded);
  const api = await import(entry);
  for (const [file, names] of [["resource-loader", ["loadProjectContextFiles"]], ["skills", ["loadSkillsFromDir", "formatSkillsForPrompt"]]] as const) {
    const url = new URL(`./core/${file}.js`, entry).href;
    assert.ok(initial.has(url));
    const internal = await import(url);
    for (const name of names) assert.equal(internal[name], api[name]);
  }
});

test("sans les fichiers internes de Pi, le projet utilise son point d'entrée public", async t => {
  // Node charge un module par son chemin réel : sur macOS, le dossier temporaire est un lien vers /private.
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "octave-pi-")));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  writeFileSync(join(cwd, "AGENTS.md"), "Guide de repli");
  const bundled = join(cwd, "pi.mjs");
  writeFileSync(bundled, `export * from ${JSON.stringify(entry)};`);
  let used = false;
  const hook = registerHooks({ load(url, context, next) {
    if (url === pathToFileURL(bundled).href) used = true;
    return next(url, context);
  }, resolve(name, context, next) {
    return name === pi ? { url: pathToFileURL(bundled).href, shortCircuit: true } : next(name, context);
  } });
  t.after(() => hook.deregister());
  assert.match((await loadAgentResources(cwd, "project")).prompt, /Guide de repli/);
  assert.ok(used);
});

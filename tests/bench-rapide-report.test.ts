import test from "node:test";
import assert from "node:assert/strict";
import { report, type RunRow } from "../tools/bench-rapide/report.ts";
import type { CallRow } from "../tools/bench-rapide/relay.ts";

const at = (second: number) => new Date(Date.UTC(2026, 11, 28, 12, 0, second)).toISOString();
/** Un appel de Sol qui lit `input` jetons neufs : 500 000 valent un dollar. */
const call = (run: string, second: number, input: number, extra: Partial<CallRow> = {}): CallRow => ({ run, at: at(second), ms: 10_000, status: 200, kind: "call", effort: "medium",
  usage: { input, cacheRead: 0, cacheWrite: 0, output: 0, reasoning: 0 }, usd: input / 500_000, points: input / 500_000 / 4.7, end: "completed", ...extra });
const run = (tool: RunRow["tool"], extra: Partial<RunRow> = {}): RunRow => ({ task: "kea-atomic-signal-selectors", model: "gpt-6.2-sol", tool, id: tool, attempt: 1, startedAt: at(10), verdict: "valid", reward: 1, error: null,
  agentSeconds: 60, patchBytes: 10, calls: 1, refused: [], effortMismatches: 0, unmetered: 0, input: 100_000, cacheRead: 0, output: 0, reasoning: 0, usd: 0, points: 0, ...extra });
const line = (text: string, start: string) => text.split("\n").find(item => item.startsWith(start)) ?? assert.fail(`${start}\n${text}`);

test("le résumé ne compte ni une tentative interrompue ni un appel sans réponse", () => {
  const calls = [
    call("octave", 0, 250_000), // Tentative coupée par un redémarrage : même identifiant, avant le départ de l'essai retenu.
    call("octave", 12, 100_000), call("codex", 12, 200_000), call("opencode", 12, 100_000),
    call("codex", 30, 0, { status: 0, end: "relay_failure", usage: undefined, usd: 0.1 }),
  ];
  const text = report([run("octave"), run("codex", { unmetered: 1 }), run("opencode", { reward: 0 })], calls);
  assert.match(line(text, "| octave | 1/1"), /\| 0\.20 \$ \|/);
  assert.match(line(text, "| codex | 1/1"), /\| 0\.40 \$ \|/);
  assert.match(line(text, "| opencode | 0/1"), /\| 0\.20 \$ \| – \|/);
  assert.match(line(text, "| octave / codex"), /× 0\.50 .*\| 1\/1 \|$/);
  assert.match(line(text, "| octave / opencode"), /× 1\.00 .*\| 0\/1 \|$/);
});

test("le résumé sépare l'attente du modèle, les écritures de cache et le contexte", () => {
  const calls = [call("octave", 12, 40_000), call("octave", 25, 60_000), call("codex", 12, 100_000), call("opencode", 12, 100_000)];
  const text = report([run("octave", { calls: 2, agentSeconds: 120 }), run("codex"), run("opencode")], calls);
  // 20 s d'attente sur 120 s ; 3 s entre la fin du premier appel et le début du second.
  assert.match(line(text, "| octave | 0.3 min"), /\| 0\.3 min \| 1\.7 min \| 3\.0 s \|/);
  // Tous les jetons neufs comptés comme écrits en cache : 0,20 $ devient 0,25 $.
  assert.match(line(text, "| octave | 1/1 | 2 |"), /\| 0\.20 \$ \| 0\.25 \$ \| 0\.1 M \| 0\.10 M \|/);
  assert.match(line(text, "| gpt-6.2-sol | octave"), /\| 40\.0 k \| 60\.0 k \|/);
});

test("un essai à rejouer reste hors des tableaux", () => {
  const text = report([run("octave", { verdict: "cut" }), run("codex"), run("opencode")], [call("octave", 12, 1), call("codex", 12, 1), call("opencode", 12, 1)]);
  assert.match(text, /0 tâches communes/);
  assert.match(text, /Essais écartés : 1\./);
});

test("le résumé donne l'intervalle entre tâches, le temps partagé et l'ordre de passage", () => {
  const kea = [run("octave"), run("codex", { startedAt: at(40) }), run("opencode", { startedAt: at(200) })];
  const etree = (["octave", "codex", "opencode"] as const).map((tool, index) => run(tool, { task: "etree-xml-diff-patch", id: `${tool}-2`, startedAt: at(1_000 - index * 200) }));
  const costs: [string, number, number][] = [["octave", 12, 100_000], ["codex", 42, 200_000], ["opencode", 202, 100_000], ["octave-2", 1_002, 200_000], ["codex-2", 802, 100_000], ["opencode-2", 602, 200_000]];
  const text = report([...kea, ...etree], costs.map(([id, second, input]) => call(id, second, input)));
  // Moitié prix sur une tâche, double sur l'autre : la moyenne est neutre et l'intervalle couvre les deux.
  assert.match(line(text, "| octave / codex"), /^\| octave \/ codex \| × 1\.00 \(0\.50 à 2\.00\) .*\| 1\/2 \|$/);
  // Sur `kea`, Octave et Codex partagent 30 de leurs 60 secondes ; sur `etree`, aucun recouvrement.
  assert.match(line(text, "| octave | 0.3 min"), /\| 25 % \| 1\/2 \|$/);
  assert.match(line(text, "| opencode | 0.3 min"), /\| 0 % \| 1\/2 \|$/);
});

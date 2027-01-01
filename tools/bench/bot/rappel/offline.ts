import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BotRuntime } from "../../../../src/bot/runtime.ts";
import { BotStore, DEFAULT_SETTINGS } from "../../../../src/bot/store.ts";
import type { FactRow } from "../../../../src/bot/memory.ts";
import { Memory } from "../../../../src/bot/memory.ts";
import { cases, seed } from "../memoire/fixture.ts";

interface Probe { id: string; prompt: string; want: number; useful: number[]; variant?: string }
const original = cases.map(([id, prompt], i): Probe => ({ id: `${i}-${id}`, prompt, want: id === "autre" ? 20 : 19,
  useful: [[11, 19, 25, 27], [19, 23, 37], [20], [11, 19, 25, 27], [19, 31]][i]! }));
const probes: Probe[] = [
  ...original,
  { id: "code", prompt: "Dans Octave, à quoi sert exactement la méthode freeze() du bot ?", want: 0, useful: [23] },
  { id: "format", prompt: "Pour Octave, quel format de sérialisation choisir et pourquoi ?", want: 0, useful: [] },
  { id: "debug", prompt: "Pour Octave, le cache des profils ou les menus ralentissent-ils le démarrage ?", want: 0, useful: [13, 33] },
  { id: "scope", prompt: "Entre Rivage et Octave, sur quel projet place-t-on le prochain effort ?", want: 0, useful: [] },
  { id: "short", prompt: "on est en freeze", want: 0, useful: [23] },
  { id: "lexical", prompt: "nouvelles fonctionnalités", want: 19, useful: [19] },
  { id: "renamed", prompt: original[0]!.prompt, variant: "renamed", want: 41, useful: [11, 25, 27, 41] },
  { id: "replaced", prompt: original[0]!.prompt, variant: "replaced", want: 41, useful: [11, 25, 27, 41] },
  { id: "conflict", prompt: original[0]!.prompt, variant: "conflict", want: 0, useful: [11, 25, 27] },
  { id: "unrelated", prompt: "Quelle étape financer en priorité pour notre collectif ?", want: 0, useful: [] },
  { id: "limit", prompt: "Dans Octave, à quoi sert la méthode freeze() qui reconstruit les consignes ?", variant: "limit", want: 0, useful: [23] },
];
const agent = { author: "agent", trust: "agent", label: "Conversation" } as const;
const club = [
  ["mistral/club", "Mistral : aucun achat d’équipement avant l’assemblée. Le budget disponible finance seulement les réparations."],
  ["mistral/club", "Le local de Mistral ouvre désormais à 18 heures."],
  ["mistral/site", "Le serveur du site de Mistral accepte les fichiers PDF."],
  ["azur/club", "Azur : priorité aux nouvelles raquettes avant les réparations."],
] as const;
const held = JSON.parse(readFileSync(new URL("held.json", import.meta.url), "utf8")) as Probe[];
const now = () => Date.parse("2027-01-01T10:00Z");
for (const { id, prompt, want, useful, variant } of [...probes, ...held]) {
  const dir = mkdtempSync(join(tmpdir(), "recall-")), store = new BotStore(dir, { create: true, now });
  store.saveSettings({ ...DEFAULT_SETTINGS, name: "Nova", sessions: 0, timezone: "Europe/Paris", recall: variant === "limit" ? 1 : 5 });
  if (held.some(p => p.id === id)) {
    const memory = new Memory(store);
    for (const [i, [subject, text]] of club.entries()) memory.note({ subject, text, kind: i === 2 ? "fact" : "decision" }, agent);
  } else {
    const { memory, facts, rule } = seed(store);
    if (variant === "renamed") {
      memory.replace(rule.id, { text: rule.text.slice(rule.text.indexOf(":") + 2) }, agent);
      memory.replace(facts[12]!.id, { text: "Pour Octave : conserver le nom sans suffixe." }, agent);
    }
    if (variant === "replaced") memory.replace(rule.id, { text: "Octave : priorité aux profils publics, avant le temps d’ouverture." }, agent);
    if (variant === "conflict") memory.note({ subject: rule.subject, kind: "decision", text: "Octave : aucun changement de la tarification avant juin." }, agent);
  }
  const runtime = new BotRuntime(dir, { now });
  try {
    runtime.start({ root: dir, sessionId: "offline", resumed: false });
    const note = runtime.open({ prompt })!;
    assert(note);
    const rows = store.all<FactRow>("SELECT * FROM facts ORDER BY seq").filter(r => note.includes(r.id));
    const selected = rows.map(r => r.seq);
    assert(rows.every(r => r.status === "active"));
    assert(rows.length <= store.settings.recall && rows.reduce((n, r) => n + r.text.length, 0) <= 1400);
    console.log(JSON.stringify({ id, want, useful, selected, chars: note.length, hit: want ? selected.includes(want) : null,
      noise: selected.filter(n => !useful.includes(n)), falseDecisions: rows.filter(r => r.kind === "decision" && !useful.includes(r.seq)).map(r => r.seq) }));
    runtime.settle("done", "", []);
  } finally { runtime.close(); store.close(); rmSync(dir, { recursive: true, force: true }); }
}

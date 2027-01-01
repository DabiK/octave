import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BotRuntime } from "../../../../src/bot/runtime.ts";
import { BotStore, DEFAULT_SETTINGS } from "../../../../src/bot/store.ts";
import type { FactRow } from "../../../../src/bot/memory.ts";
import { EventInbox } from "../../../../src/event-inbox.ts";
import { cases, deposit, seed } from "./fixture.ts";

const now = () => Date.parse("2027-01-01T10:00Z");
const probes = [...cases, ...["conflict", "positive", "competing", "local", "revoked", "forwarded"].map(id => [id, cases[0][1], id === "forwarded"] as const),
  ["two", cases[0][1] + " Compare avec Rivage.", true], ["technical", "Pour Octave, quel format de sérialisation choisir et pourquoi ?", true]] as const;
for (const [id, prompt, mobile] of probes) {
  const dir = mkdtempSync(join(tmpdir(), "dense-")), store = new BotStore(dir, { create: true, now });
  store.saveSettings({ ...DEFAULT_SETTINGS, name: "Nova", sessions: 0, timezone: "Europe/Paris" });
  seed(store, id);
  const runtime = new BotRuntime(dir, { now });
  try {
    runtime.start({ root: dir, sessionId: "offline", resumed: false });
    if (mobile) deposit(store, prompt, id === "forwarded");
    const [source] = new EventInbox(dir, () => {}).pending();
    assert.equal(!!source, mobile);
    const note = runtime.open({ prompt, source })!;
    assert(note);
    const rows = store.all<FactRow>("SELECT * FROM facts ORDER BY seq").filter(r => note.includes(r.id));
    const selected = rows.map(r => r.seq);
    assert(rows.every(r => r.status === "active" && r.trust !== "external"));
    assert(rows.length <= store.settings.recall && rows.reduce((n, r) => n + r.text.length, 0) <= 1400);
    const want = id === "autre" ? 20 : ["choix", "mobile", "reserve"].includes(id) ? 19 : 0;
    console.log(JSON.stringify({ id, mobile, want, selected, chars: note.length, search: note.includes("run memory.search with synonyms") }));
    runtime.settle("done", "", []);
  } finally { runtime.close(); store.close(); rmSync(dir, { recursive: true, force: true }); }
}

// Les seules commandes réseau sont celles du faux ssh de la fixture. Ni serveur externe, ni clé, ni modèle réel.
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { Servers } from "../gui/server/servers.ts";
import type { MoveView } from "../gui/server-contract.ts";
import { readMoved } from "../src/move/mark.ts";
import { loadResume } from "../src/session-resume.ts";
import { limit, reply, saved, server, sessions, simple, start } from "./fixtures/serveur.ts";
import { until } from "./fixtures/service.ts";

function service(t: TestContext, box: ReturnType<typeof server>) {
  const settings = join(box.home, "settings");
  mkdirSync(settings, { recursive: true });
  writeFileSync(join(settings, "serveurs.json"), JSON.stringify(["serveur", "second"].map(host => ({ host, ready: true, enabled: true, checkedAt: new Date().toISOString() }))));
  const held = new Servers({ settings, service: join(settings, "service"), home: box.home,
    locate: async id => ({ id, folder: box.project, environment: process.env }), environment: () => process.env, model: () => "openai/gpt-4.1-mini", open: () => false });
  t.after(() => held.close());
  const wait = async <P extends MoveView["phase"]>(id: string, phase: P) => {
    let view!: MoveView;
    await until(async () => (view = (await held.request({ action: "progress", move: id })).move).phase !== "working", phase);
    assert.equal(view.phase, phase, JSON.stringify(view));
    return view as Extract<MoveView, { phase: P }>;
  };
  async function move(session: string, host: string, source?: string, folder?: string) {
    return (await held.request({ action: "move", session, host, source, folder })).move.id;
  }
  const confirm = async (id: string, options: { to?: string; overwriteConflicts?: true } = {}) => {
    const { revision } = await wait(id, "review");
    return held.request({ action: "confirm", move: id, revision, include: [], ...options });
  };
  const push = async (session: string) => {
    const id = await move(session, "serveur");
    await wait(id, "review");
    await confirm(id);
    return wait(id, "done");
  };
  return { held, wait, move, confirm, push };
}

const options = { ...limit, timeout: 120_000 };
test("aller-retour sans nouveau message : revue des conflits, annulation, reprise et transfert unique", options, async t => {
  const box = await simple(t), { held, wait, move, confirm, push } = service(t, box);
  const local = join(box.project, "a.txt");
  writeFileSync(local, "non commité");
  const there = await push(box.id);
  assert.equal(there.resume, box.id);
  // Le dossier doit être retrouvable même si le client tombe avant d’ouvrir le chat.
  assert.equal(JSON.parse(readFileSync(join(box.remote, ".harness/dossiers.json"), "utf8"))[0].path, there.folder);
  assert.equal(there.folder, join(box.remote, "projet"));
  assert.equal(readFileSync(join(there.folder, "a.txt"), "utf8"), "non commité");
  await wait(await move(box.id, "serveur"), "failed");
  const next = await start(there.folder, model => reply(model, "unused"), { id: there.resume, here: true });
  await next.close();
  writeFileSync(local, "ici");
  writeFileSync(join(there.folder, "a.txt"), "là-bas");
  writeFileSync(join(there.folder, ".env"), "test");
  const pull = () => move(next.id, "", "serveur", there.folder);
  const first = await pull();
  const preview = (await wait(first, "review")).plan;
  assert.deepEqual(preview.left, []);
  assert.match(preview.notices.join(" "), /excluded.*\.env/);
  const refused = (await held.request({ action: "confirm", move: first, revision: (await wait(first, "review")).revision, include: [".env"] })).move;
  assert.ok(refused.phase === "review" && refused.problem);
  box.fail("avant", "export");
  await confirm(first);
  await wait(first, "failed");
  assert.equal(readMoved(join(sessions(there.folder), box.id)), undefined);
  const review = async () => {
    const transfer = await pull();
    await wait(transfer, "review");
    await confirm(transfer);
    const { plan } = await wait(transfer, "review");
    assert.deepEqual(plan.returnTo?.conflicts, ["a.txt"]);
    assert.equal(readFileSync(local, "utf8"), "ici");
    return transfer;
  };
  const cancelled = await review();
  assert.equal((await confirm(cancelled)).move.phase, "review");
  const stopped = (await held.request({ action: "cancel", move: cancelled })).move;
  assert.equal(stopped.phase, "cancelled");
  assert.deepEqual(stopped.reopen, { session: box.id, folder: there.folder });
  assert.equal(readFileSync(local, "utf8"), "ici");
  const id = await review();
  box.fail("après", "depart"); // réponse perdue après publication de la marque : répétition idempotente
  await confirm(id, { overwriteConflicts: true });
  const back = await wait(id, "done");
  assert.deepEqual([back.folder, back.resume], [box.project, box.id]);
  assert.equal(readFileSync(local, "utf8"), "là-bas");
  assert.ok(!existsSync(join(box.project, ".env")));
  assert.equal(readMoved(join(sessions(there.folder), box.id))?.host, "");
  assert.equal(readMoved(join(sessions(box.project), box.id)), undefined);
  assert.ok((await loadResume(sessions(box.project), box.project, box.id)).snapshot);
  await wait(await pull(), "failed");
});

test("une reprise modifiée sur le serveur revient avec son historique, Python et ses nouveaux fichiers", options, async t => {
  const box = await simple(t), { wait, move, confirm, push } = service(t, box), there = await push(box.id);
  const remote = await start(there.folder, model => reply(model, "suite distante"), { id: there.resume, here: true });
  try { await remote.session.runTurn("Deuxième message"); } finally { await remote.close(); }
  writeFileSync(join(there.folder, "nouveau.txt"), "non suivi");
  const id = await move(remote.id, "", "serveur", there.folder);
  await wait(id, "review");
  await confirm(id);
  assert.deepEqual((await wait(id, "review")).plan.returnTo?.changes, ["nouveau.txt"]);
  await confirm(id);
  const back = await wait(id, "done");
  assert.equal(back.resume, remote.id);
  // Reprendre un ancêtre ne doit pas créer de deuxième propriétaire de ses échéances.
  assert.equal(readMoved(join(sessions(there.folder), box.id))?.host, "");
  await wait(await move(box.id, "", "serveur", there.folder), "failed");
  assert.equal(readFileSync(join(back.folder, "nouveau.txt"), "utf8"), "non suivi");
  const result = await loadResume(sessions(back.folder), back.folder, back.resume, undefined, true);
  assert.ok(result.snapshot);
  assert.match(JSON.stringify(result.transcript.messages), /turquoise.*suite distante/);
});

test("une session née sur le serveur n'impose jamais le dossier local", options, async t => {
  const box = server(t), { wait, move, confirm } = service(t, box);
  const folder = join(box.remote, "remote"), target = join(box.home, "chosen");
  mkdirSync(folder);
  writeFileSync(join(folder, "note"), "note");
  const session = await saved(folder), id = await move(session, "", "serveur", folder);
  assert.equal((await wait(id, "review")).plan.returnTo?.folder, "");
  assert.equal((await confirm(id, { to: box.home })).move.phase, "review");
  assert.equal((await confirm(id, { to: "../other" })).move.phase, "review");
  await confirm(id, { to: target });
  assert.equal((await wait(id, "done")).folder, target);
  assert.equal(readFileSync(join(target, "note"), "utf8"), "note");
});

test("de serveur à serveur, la liaison et le dossier d'origine restent sur le client", options, async t => {
  const box = await simple(t), { wait, move, confirm, push } = service(t, box);
  const second = join(box.parent, "second"), ssh = join(box.parent, "bin/ssh");
  cpSync(join(box.remote, ".local"), join(second, ".local"), { recursive: true });
  // Seule la machine cliente connaît les deux noms. Chaque extrémité est lancée par le faux ssh sous env -i.
  const script = readFileSync(ssh, "utf8");
  writeFileSync(`${ssh}-second`, script.replaceAll(box.remote, second).replace("= serveur ]", "= second ]"), { mode: 0o755 });
  writeFileSync(ssh, `#!/bin/sh
for name in "$@"; do [ "$name" != second ] || exec "$0-second" "$@"; done
${script}`);
  const there = await push(box.id);
  writeFileSync(join(there.folder, "note"), "from one");
  const across = await move(box.id, "second", "serveur", there.folder);
  await wait(across, "review");
  await confirm(across);
  const relay = await wait(across, "done");
  assert.equal(relay.folder, join(second, "projet"));
  assert.equal(readMoved(join(sessions(there.folder), box.id))?.host, "second");
  assert.equal(readFileSync(join(relay.folder, "note"), "utf8"), "from one");
  writeFileSync(join(relay.folder, "note"), "from two");
  const back = await move(relay.resume, "", "second", relay.folder);
  await wait(back, "review");
  await confirm(back);
  assert.equal((await wait(back, "review")).plan.returnTo?.folder, box.project);
  await confirm(back);
  assert.equal((await wait(back, "done")).folder, box.project);
  assert.equal(readFileSync(join(box.project, "note"), "utf8"), "from two");
});

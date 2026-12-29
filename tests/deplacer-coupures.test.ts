// `octave move` quand la liaison tombe, à chaque étape : rien à moitié sur le serveur, rien d'annoncé à tort, une session utilisable ici.
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { receive } from "../src/move/receive.ts";
import { readSaved } from "../src/move/saved.ts";
import { Remote } from "../src/move/ssh.ts";
import { pack } from "../src/move/tar.ts";
import { loadResume } from "../src/session-resume.ts";
import { limit, saved, server, sessions, simple } from "./fixtures/serveur.ts";

test("une coupure à n'importe quelle étape ne laisse rien sur le serveur et la session reste utilisable ici", { ...limit, timeout: 120_000 }, async t => {
  const box = await simple(t), { project, id } = box;
  writeFileSync(join(project, "a.txt"), "deux\n");
  for (const step of ["hello", "open", "code", "files", "session", "finish"]) for (const when of ["avant", "après"] as const) {
    if (when === "après" && step === "finish") continue; // Le déplacement a réussi : voir l'essai suivant.
    box.fail(when, step);
    await assert.rejects(box.move(["--yes"]), /connection to serveur was lost/, `${when} ${step}`);
    assert.deepEqual(box.received(), [], `${when} ${step}`);
  }
  // `open` commence seulement après son annulation : elle voit que plus personne ne l'attend.
  box.fail("pendant", "open", 0.5);
  await assert.rejects(box.move(["--yes"]), /connection to serveur was lost/);
  await new Promise(done => setTimeout(done, 2000));
  assert.deepEqual(box.received(), []);
  assert.equal(box.steps().includes("abort"), true);
  if (process.getuid?.() !== 0) {
    writeFileSync(join(project, "illisible.txt"), "x", { mode: 0o000 });
    await assert.rejects(box.move(["--yes"]), /Files failed: .*(illisible|Permission|exit)/i, "un fichier illisible ici est nommé");
    unlinkSync(join(project, "illisible.txt"));
    assert.deepEqual(box.received(), []);
  }
  const base = await loadResume(sessions(project), project);
  assert.deepEqual([base.transcript.sessionId, base.warning], [id, undefined]);
  await saved(project, "compteur += 1", "Ici tout va bien.", { id });
});

test("si seule la dernière réponse se perd, Octave vérifie sur le serveur et conclut que la session y est", limit, async t => {
  const box = await simple(t);
  box.fail("après", "finish");
  const { code, text } = await box.move(["--yes"]);
  assert.equal(code, 0, text);
  assert.deepEqual([box.steps().slice(-2), box.received()], [["finish", "abort"], ["projet"]]);
});

test("une dernière étape qui continue seule après la coupure n'est jamais annoncée à tort", limit, async t => {
  const box = await simple(t), { project, remote, id } = box, marker = join(sessions(project), id, "moved.json");
  for (const delay of [0, 0.15, 0.3, 0.6]) {
    box.fail("pendant", "finish", delay);
    const moved = await box.move(["--to", `essai-${delay}`, "--yes"]).then(({ code }) => code === 0, () => false);
    await new Promise(done => setTimeout(done, 1500));
    assert.equal(existsSync(join(remote, `essai-${delay}`)), moved, `${delay} s : le serveur et l'annonce concordent`);
    assert.equal(existsSync(marker), moved, `${delay} s : la marque aussi`);
    assert.deepEqual(box.received().filter(name => name.startsWith(".")), [], `${delay} s : rien de provisoire`);
    if (moved) unlinkSync(marker);
  }
});

test("une dernière étape en cours sur le serveur ne peut pas être annulée, une étape morte le peut", limit, async t => {
  const box = await simple(t), { remote, id } = box, folder = join(remote, "projet"), staging = join(remote, ".octave-move-essai");
  const abort = () => receive(["abort", staging], Readable.from([Buffer.from(JSON.stringify({ folder, inside: "", session: id }))]));
  const alive = join(staging, `finishing.${process.pid}`), dead = join(staging, "finishing.2147483646");
  mkdirSync(join(staging, "project"), { recursive: true }); writeFileSync(alive, "{}");
  assert.deepEqual([await abort(), existsSync(staging)], [{ state: "running" }, true]);
  // Une seule marque à la fois : la même, dont le processus est mort.
  renameSync(alive, dead);
  assert.deepEqual([await abort(), existsSync(staging)], [{ state: "gone" }, false]);
  assert.deepEqual(await abort(), { state: "gone" }, "annuler deux fois ne gêne pas");
});

test("une copie abîmée est refusée par le serveur avant de prendre sa place", limit, async t => {
  const box = await simple(t), { project, id } = box, generation = join(sessions(project), id, "resume/1");
  // Le journal reste lisible, mais une sauvegarde sans son dernier fichier ne se reprend pas.
  const found = await readSaved(sessions(project), project), remote = new Remote("serveur");
  t.after(() => remote.close());
  const staging = join(box.remote, ".octave-move-essai"), request = { folder: join(box.remote, "projet"), inside: "", session: id };
  await remote.run("open", { ...request, version: "1", python: true, replaced: [] }, { staging, hold: true });
  await remote.run("session", pack(found.root, found.files.filter(path => !path.endsWith("python/state.bin"))).stdout, { staging });
  assert.equal(existsSync(join(generation, "python/state.bin")), true);
  await assert.rejects(remote.run("finish", {}, { staging }), /arrived incomplete/);
  assert.equal(existsSync(join(box.remote, "projet")), false);
  assert.deepEqual(await remote.run("abort", request, { staging }), { state: "gone" });
  assert.deepEqual(box.received(), []);
});

test("un reste impossible à effacer ne fait pas passer un déplacement réussi pour un échec", { ...limit, skip: limit.skip || process.getuid?.() === 0 && "root efface tout" }, async t => {
  const box = await simple(t), { project, remote: home, id } = box, staging = join(home, ".octave-move-essai"), stuck = join(staging, "bloque");
  const found = await readSaved(sessions(project), project), remote = new Remote("serveur"), folder = join(home, "projet"), request = { folder, inside: "", session: id };
  t.after(() => remote.close());
  await remote.run("open", { ...request, version: basename(found.base.versionDirectory), python: true, replaced: [] }, { staging, hold: true });
  await remote.run("session", pack(found.root, found.files).stdout, { staging });
  mkdirSync(stuck); writeFileSync(join(stuck, "x"), "x"); chmodSync(stuck, 0o555);
  try {
    assert.deepEqual(await remote.run("finish", {}, { staging }), { folder, remains: true });
    assert.deepEqual(await remote.run("abort", request, { staging }), { state: "moved", remains: true }, "le redemander donne la même réponse");
  } finally { chmodSync(stuck, 0o755); }
});

test("sans Git, une préparation qui commence après son annulation ne laisse rien non plus", limit, async t => {
  const box = server(t);
  mkdirSync(box.project); await saved(box.project);
  box.fail("pendant", "open", 0.5);
  await assert.rejects(box.move(["--yes"]), /connection to serveur was lost/);
  await new Promise(done => setTimeout(done, 2000));
  assert.deepEqual(box.received(), []);
});

import assert from "node:assert/strict";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { CHANNEL_TEXT_CHARS, depositEvent, EVENT_TEXT_CHARS, eventFile, EventInbox, eventRequestId } from "../src/event-inbox.ts";
import type { InboxEvent } from "../src/event-inbox.ts";
import { SESSION_ID_PATTERN } from "../src/session-log.ts";
import { MAX_SCHEDULES, MISSED_LIMIT, occurrenceId, occurrenceOf, ScheduleBook } from "../src/schedules.ts";

const policy = { ifActive: "hold", ifIdle: "wake" } as const;
const at = (text: string) => Date.parse(text);
const event = (id: string, fields: Partial<InboxEvent> = {}): InboxEvent => ({ schemaVersion: 1, id, source: "test", at: "2026-12-24T08:00:00.000Z", text: "Contenu", ...policy, ...fields });

function lineage(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "octave-echeances-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}
const book = (root: string, now: string, guard = () => {}) => new ScheduleBook(root, guard, at(now));

test("une date unique se déclenche une fois, un cron passe à l'occurrence suivante, et un nouveau moteur relit les deux", t => {
  const root = lineage(t), first = book(root, "2026-12-23T10:00:00Z");
  const once = first.add({ at: "2026-12-24T09:00:00+01:00" }, "  Une fois  ", policy, at("2026-12-23T10:00:00Z"));
  const daily = first.add({ cron: "0 9 * * 1-5", tz: "Europe/Paris" }, "Chaque jour", { ifActive: "deliver", ifIdle: "hold" }, at("2026-12-23T10:00:00Z"));
  assert.equal(once.next, "2026-12-24T08:00:00.000Z");
  assert.equal(once.text, "Une fois");
  assert.equal(daily.next, "2026-12-24T08:00:00.000Z", "9 h à Paris");
  assert.equal(lstatSync(join(root, "schedules.json")).mode & 0o777, 0o600);
  assert.deepEqual(first.due(at("2026-12-24T07:59:59Z")), []);

  const now = at("2026-12-24T08:00:01Z"), second = book(root, "2026-12-24T08:00:01Z");
  assert.deepEqual(second.list(), first.list());
  assert.deepEqual(second.due(now).map(row => row.id), [once.id, daily.id]);
  assert.deepEqual(second.occurrence(daily, now), { schemaVersion: 1, id: `${daily.id}:2026-12-24T08:00:00.000Z`, source: "schedule",
    at: "2026-12-24T08:00:00.000Z", text: "Chaque jour", ifActive: "deliver", ifIdle: "hold" });
  for (const row of second.due(now)) second.advance(row.id, now);
  assert.deepEqual(second.list().map(row => [row.id, row.next]), [[daily.id, "2026-12-25T08:00:00.000Z"]]);
  assert.equal(second.cancel(daily.id), true);
  assert.equal(second.cancel(daily.id), false);
  assert.deepEqual(book(root, "2026-12-24T08:00:02Z").list(), []);
});

test("les occurrences manquées forment un seul événement qui donne leur nombre, borné", t => {
  const root = lineage(t), start = at("2026-12-23T10:00:00Z"), schedules = book(root, "2026-12-23T10:00:00Z");
  const daily = schedules.add({ cron: "0 9 * * *", tz: "Europe/Paris" }, "Relève", policy, start);
  const now = at("2026-12-26T09:30:00Z");
  assert.equal(schedules.due(now).length, 1);
  const missed = schedules.occurrence(daily, now);
  assert.equal(missed.id, `${daily.id}:2026-12-24T08:00:00.000Z`, "l'identifiant vient de la première");
  assert.equal(missed.text, "[3 planned occurrences were missed, from 2026-12-24T08:00:00.000Z to 2026-12-26T08:00:00.000Z. This single event replaces them.]\nRelève");
  schedules.advance(daily.id, now);
  assert.equal(schedules.list()[0]!.next, "2026-12-27T08:00:00.000Z");
  assert.equal(schedules.occurrence(schedules.list()[0]!, at("2026-12-27T08:00:30Z")).text, "Relève", "un léger retard ne se signale pas");
  assert.match(schedules.occurrence(schedules.list()[0]!, at("2026-12-27T10:00:00Z")).text, /^\[This occurrence is late\. It was planned for 2026-12-27T08:00:00\.000Z\.\]\nRelève$/);

  const minute = schedules.add({ cron: "* * * * *", tz: "UTC" }, "Minute", policy, start);
  assert.match(schedules.occurrence(minute, start + 365 * 86_400_000).text, new RegExp(`^\\[At least ${MISSED_LIMIT} planned`));
});

test("l'heure d'été ne perd ni ne répète une occurrence quotidienne", t => {
  const root = lineage(t), schedules = book(root, "2026-03-28T00:00:00Z");
  const { id } = schedules.add({ cron: "30 2 * * *", tz: "Europe/Paris" }, "Nuit", policy, at("2026-03-28T00:00:00Z"));
  const seen: string[] = [];
  const follow = (days: number) => { for (let i = 0; i < days; i++) { const { next } = schedules.list()[0]!; seen.push(next); schedules.advance(id, at(next)); } };
  follow(3);
  // Le 29 mars, 2 h 30 n'existe pas : l'occurrence passe à 3 h, heure locale.
  assert.deepEqual(seen.splice(0), ["2026-03-28T01:30:00.000Z", "2026-03-29T01:00:00.000Z", "2026-03-30T00:30:00.000Z"]);
  schedules.advance(id, at("2026-10-24T12:00:00Z"));
  follow(2);
  // Le 25 octobre, 2 h 30 existe deux fois : une seule occurrence, la première.
  assert.deepEqual(seen, ["2026-10-25T00:30:00.000Z", "2026-10-26T01:30:00.000Z"]);
});

test("une horloge qui recule réveille à l'heure sans changer l'identifiant d'une occurrence déjà traitée", t => {
  const root = lineage(t), schedules = book(root, "2030-01-01T00:00:00Z");
  const daily = schedules.add({ cron: "0 9 * * *", tz: "UTC" }, "Relève", policy, at("2030-01-01T00:00:00Z"));
  const once = schedules.add({ at: "2030-01-02T00:00:00Z" }, "Une fois", policy, at("2030-01-01T00:00:00Z"));
  schedules.rebase(at("2026-12-24T08:00:00Z"));
  assert.equal(schedules.list()[0]!.next, "2026-12-24T09:00:00.000Z", "sans quoi le bot dormirait trois ans");
  assert.equal(schedules.list()[1]!.next, once.next, "une date choisie ne bouge pas");
  assert.equal(occurrenceId(schedules.list()[0]!), `${daily.id}:2026-12-24T09:00:00.000Z`);
  // Même correction quand le recul a eu lieu moteur arrêté.
  const { next } = new ScheduleBook(root, () => {}, at("2026-12-23T08:00:00Z")).list()[0]!;
  assert.equal(next, "2026-12-23T09:00:00.000Z");
});

test("une échéance invalide est refusée avec la marche à suivre, sans rien écrire", t => {
  const root = lineage(t), now = at("2026-12-23T10:00:00Z"), schedules = book(root, "2026-12-23T10:00:00Z");
  const refuse = (when: object, message: RegExp, text: unknown = "x") => assert.throws(() => schedules.add(when, text, policy, now), message);
  // `croner` accepterait les trois premières.
  for (const cron of ["@daily", "2027-01-01T00:00:00", "0 0 9 * * *", "", 5, "* ".repeat(80)]) refuse({ cron, tz: "UTC" }, /five fields/);
  refuse({ cron: "61 * * * *", tz: "UTC" }, /Invalid cron expression/);
  refuse({ cron: "0 0 30 2 *", tz: "UTC" }, /never matches/);
  for (const tz of ["", undefined, "Mars/Phobos"]) refuse({ cron: "0 9 * * *", tz }, /tz must be an IANA time zone.*This machine uses/);
  refuse({ at: "2026-12-23T09:00:00Z" }, /must be in the future/);
  for (const value of ["2026-12-25T09:00:00", "demain", 12]) refuse({ at: value }, /UTC offset/);
  for (const text of ["", "  ", "x".repeat(4097), 3]) refuse({ at: "2026-12-25T09:00:00Z" }, /1 to 4096/, text);
  assert.equal(existsSync(join(root, "schedules.json")), false);
  for (let i = 0; i < MAX_SCHEDULES; i++) schedules.add({ at: "2026-12-25T09:00:00Z" }, "x", policy, now);
  refuse({ at: "2026-12-25T09:00:00Z" }, /up to 64 schedules/);
});

test("un fichier d'échéances illisible, public ou perdu à un autre moteur n'est jamais remplacé", t => {
  const root = lineage(t), path = join(root, "schedules.json");
  for (const text of ["{", '{"schemaVersion":2,"schedules":[]}', '{"schemaVersion":1,"schedules":[{"id":"a"}]}']) {
    writeFileSync(path, text, { mode: 0o600 });
    assert.throws(() => book(root, "2026-12-23T10:00:00Z"));
    assert.equal(readFileSync(path, "utf8"), text);
  }
  writeFileSync(path, '{"schemaVersion":1,"schedules":[]}');
  chmodSync(path, 0o644);
  assert.throws(() => book(root, "2026-12-23T10:00:00Z"), /must be private/);
  chmodSync(path, 0o600);
  const lost = book(root, "2026-12-23T10:00:00Z", () => { throw new Error("Resume lock lost."); });
  assert.throws(() => lost.add({ at: "2026-12-25T09:00:00Z" }, "x", policy, at("2026-12-23T10:00:00Z")), /lock lost/);
  assert.deepEqual(lost.list(), [], "la mémoire suit le disque");
  assert.equal(readFileSync(path, "utf8"), '{"schemaVersion":1,"schedules":[]}');
});

test("un événement déposé deux fois ne compte qu'une fois, avant comme après son traitement", t => {
  const root = lineage(t), inbox = new EventInbox(root, () => {}), row = event("slack:C1/1700000000.1");
  assert.deepEqual(inbox.pending(), []);
  assert.equal(depositEvent(root, row), true);
  assert.equal(depositEvent(root, { ...row, text: "Autre texte" }), false, "le premier dépôt gagne");
  assert.deepEqual(inbox.pending(), [row]);
  const file = join(root, "inbox", eventFile(row.id));
  assert.equal(lstatSync(file).mode & 0o777, 0o600);
  assert.equal(lstatSync(join(root, "inbox")).mode & 0o777, 0o700);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), row);
  inbox.settle(row.id);
  assert.deepEqual(inbox.pending(), []);
  assert.equal(inbox.settled(row.id), true);
  assert.equal(depositEvent(root, row), false);
  // Un déposant qui ne consulte pas `done/` ne le fait pas revenir non plus.
  writeFileSync(file, JSON.stringify(row), { mode: 0o600 });
  assert.deepEqual(inbox.pending(), []);
  assert.equal(existsSync(file), false);
  assert.deepEqual(readdirSync(join(root, "inbox")), ["done"], "aucun fichier temporaire");
});

test("la boîte rend les événements par date et écarte sans bloquer ce qui ne respecte pas le contrat", t => {
  const root = lineage(t), rejected: string[] = [], inbox = new EventInbox(root, () => {}, file => rejected.push(file));
  depositEvent(root, event("b", { at: "2026-12-24T10:00:00+01:00" }));
  depositEvent(root, event("a", { at: "2026-12-24T08:59:59Z" }));
  const put = (name: string, text: string, mode = 0o600) => writeFileSync(join(root, "inbox", name), text, { mode });
  put(eventFile("cassé"), "{");
  put(eventFile("autre"), JSON.stringify(event("pas-le-bon-nom")));
  put(eventFile("futur"), JSON.stringify({ ...event("futur"), schemaVersion: 2 }));
  put(eventFile("gros"), JSON.stringify({ ...event("gros"), extra: "x".repeat(270_000) }));
  put(eventFile("public"), JSON.stringify(event("public")), 0o644);
  put(eventFile("ajout"), JSON.stringify({ ...event("ajout", { at: "2026-12-24T11:00:00Z" }), nouveau: true }));
  put("en-cours.tmp", "{");
  assert.deepEqual(inbox.pending().map(row => row.id), ["a", "b", "ajout"], "un champ inconnu ne gêne pas");
  assert.equal(inbox.pending()[1]!.at, "2026-12-24T09:00:00.000Z");
  assert.deepEqual(rejected.sort(), ["cassé", "autre", "futur", "gros", "public"].map(eventFile).sort());
  assert.deepEqual(readdirSync(join(root, "inbox", "rejected")).sort(), rejected);
  for (const fields of [{ source: "a b" }, { source: "" }, { at: "hier" }, { text: " " }, { text: "x".repeat(EVENT_TEXT_CHARS + 1) }, { source: "channel.essai", text: "x".repeat(CHANNEL_TEXT_CHARS + 1) }, { ifIdle: "plus tard" as "hold" }, { ifActive: "wake" as "hold" }])
    assert.throws(() => depositEvent(root, event("refus", fields)));
  assert.equal(depositEvent(root, event("max", { text: "\u0001".repeat(EVENT_TEXT_CHARS) })), true, "le plus long texte tient dans la limite du fichier");
  assert.equal(depositEvent(root, event("message", { source: "channel.essai", text: "\u0001".repeat(CHANNEL_TEXT_CHARS) })), true, "celui d'une messagerie aussi");
  assert.deepEqual(inbox.pending().map(row => row.id).filter(id => id === "max" || id === "message").sort(), ["max", "message"]);
});

test("un dossier de lignée ou une boîte ouverts à d'autres comptes sont refusés", t => {
  const root = lineage(t);
  mkdirSync(join(root, "inbox"), { mode: 0o755 });
  assert.throws(() => depositEvent(root, event("a")), /must be private/);
  assert.throws(() => new EventInbox(root, () => {}).pending(), /must be private/);
  chmodSync(join(root, "inbox"), 0o700);
  chmodSync(root, 0o755);
  assert.throws(() => depositEvent(root, event("a")), /must be private/);
  chmodSync(root, 0o700);
});

test("l'identifiant de demande d'un événement est stable, a la forme d'un UUID et ne se devine pas depuis un autre", () => {
  assert.equal(eventRequestId("a"), eventRequestId("a"));
  assert.notEqual(eventRequestId("a"), eventRequestId("b"));
  assert.match(eventRequestId("a"), SESSION_ID_PATTERN);
  const occurrence = (id: string, source = "schedule") => occurrenceOf(event(`${id}:2026-12-24T08:00:00.000Z`, { source }), "id-1");
  assert.deepEqual([occurrence("id-1"), occurrence("id-10"), occurrence("id-1", "slack")], [true, false, false]);
});

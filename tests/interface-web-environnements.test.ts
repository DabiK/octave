import assert from "node:assert/strict";
import test from "node:test";
import type { Home, Launcher } from "../gui/src/protocol/launcher.ts";
import type { SavedServer } from "../gui/src/protocol/servers.ts";
import { initialState } from "../gui/src/store/state.ts";
import { sidebarGroups } from "../gui/src/store/sessions.ts";
import { otherHosts, sessionLauncher, launchSession, readSessionHome, manageSelection } from "../gui/src/store/session-sources.ts";

const server = (host: string, enabled = true): SavedServer => ({ host, enabled, ready: true, checkedAt: "" });
const home = (title: string, startedAt = "2026-01-01"): Home => ({
  live: [], folders: [], currentSession: "shared", current: "/project", changes: "1",
  sessions: [{ id: "shared", folder: "/project", title, startedAt, status: "finished", model: "test" }],
});

test("la barre ne consulte que les autres environnements visibles et autorisés", () => {
  const servers = [server("one"), server("two"), server("off", false), { ...server("admin"), root: true as const }, server("root@host")];
  assert.deepEqual(otherHosts(servers, ""), ["one", "two"]);
  assert.deepEqual(otherHosts(servers, "one"), ["", "two"]);
  assert.deepEqual(otherHosts(servers, "one", ""), [""]);
  assert.deepEqual(otherHosts(servers, "", "two"), ["two"]);
  for (const filter of ["", "off", "admin", "unknown"]) assert.deepEqual(otherHosts(servers, "", filter), []);
  assert.deepEqual(otherHosts([], ""), []);
});

test("mêmes identifiants et chemins : session courante, bots et dossiers restent dans leur environnement", () => {
  const state = { ...initialState(), title: "Local" };
  const sources = [{ host: "", home: home("here") }, { host: "one", home: home("remote", "2026-02-01") },
    { host: "two", home: { ...home("elsewhere", "2026-03-01"), live: ["shared"], running: ["shared"] } }];
  const groups = sidebarGroups(state, "", sources, {});
  assert.deepEqual(groups.map(group => [group.host, group.current, group.entries[0]?.kind]), [
    ["two", false, "live"], ["one", false, "past"], ["", true, "current"],
  ]);
  assert.equal(new Set(groups.map(group => group.key)).size, 3);
  assert.equal(new Set(groups.map(group => group.entries[0]?.key)).size, 3);
  assert.equal(groups[0]!.entries[0]?.running, true);
  const flat = sidebarGroups(state, "", sources, { grouped: false, hidden: { shared: true } });
  assert.deepEqual(flat[0]!.entries.map(entry => entry.title), ["elsewhere", "remote"]);
  const titles = sidebarGroups(state, "one", sources, { grouped: false, sort: "title" });
  assert.deepEqual(titles[0]!.entries.map(entry => entry.title), ["elsewhere", "here", "Local"]);
  assert.deepEqual(sidebarGroups(state, "", sources.slice(1), { query: "Local" }), []);
});

test("un lanceur absent ou mal routé ne retombe jamais sur une session homonyme", () => {
  const local = { host: "" } as Launcher;
  assert.throws(() => sessionLauncher(local, "one"));
  local.at = () => local;
  assert.throws(() => sessionLauncher(local, "one"));
  assert.equal(sessionLauncher(local, ""), local);
});

test("ouverture du journal sans reprise, session active et suppression confirmée ciblent le bon lanceur", async () => {
  const calls: unknown[] = [];
  const at = (host: string): Launcher => ({ host, at,
    open: async (target: unknown) => { calls.push([host, "open", target]); },
    past: async (id: string) => { calls.push([host, "past", id]); },
    manageSessions: async (action: string, ids: string[]) => { calls.push([host, action, ids]); },
  } as Launcher);
  const page = at("one");
  await launchSession(page, "two", { past: "shared" });
  await launchSession(page, "", { live: "shared" });
  await launchSession(page, "two", "/project");
  const batch = { host: "two", titles: new Map([["shared", "Session"]]) };
  await assert.rejects(manageSelection(page, "delete", batch));
  await assert.rejects(manageSelection(page, "delete", batch, { ...batch, host: "one" }));
  await manageSelection(page, "delete", batch, batch);
  assert.deepEqual(calls, [["two", "past", "shared"], ["", "open", { live: "shared" }], ["two", "open", "/project"], ["two", "delete", ["shared"]]]);
});

test("la marque d’un autre environnement commande sa relecture et non celle de la page", async () => {
  let mark = "1", reads = 0;
  const remote = { host: "two", changes: async () => mark, home: async () => { reads++; return { ...home("elsewhere"), changes: mark }; } } as Launcher;
  const page: Launcher = { ...remote, host: "one", at: host => { assert.equal(host, "two"); return remote; } };
  const first = await readSessionHome(page, "two");
  assert.equal(await readSessionHome(page, "two", first), first);
  assert.equal(reads, 1);
  mark = "2";
  assert.equal((await readSessionHome(page, "two", first)).changes, "2");
  assert.equal(reads, 2);
});

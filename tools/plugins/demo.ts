// Démo jetable : interface réelle, aucun modèle et aucune connexion externe.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { startService } from "../../gui/server/service.ts";
import { standard } from "./standard.ts";
import { TestVault } from "./test-vault.ts";
import { readHome } from "../../gui/server/home.ts";
import { startGuiServer, type GuiServer } from "../../gui/server/static.ts";
import { documentationFixture } from "./docs-fixture.ts";
import { fakeJira } from "./jira-fixture.ts";
import { fixtures } from "./fixtures.ts";

const settings = mkdtempSync(join(tmpdir(), "octave-plugins-"));
const engine = standard(settings), demo = await fixtures(), vault = new TestVault();
const boot = async () => (await startService({ settings, port: 0, release: { home: settings, fingerprint: "demo" },
  pluginVault: vault, pluginSessions: () => [engine.sessionId],
  gmail: async () => ({
    async authorize(id, secret) {
      if (id !== "desktop" || secret !== "fiction") throw new Error("Use the demo file.");
      return { account: "demo@example.invalid", credentials: "fixture", cursor: "0" };
    },
    async execute(credentials, operation, args) {
      if (credentials !== "fixture" || operation !== "search") throw new Error();
      return { ids: args.query === "is:unread" ? ["demo-unread-1", "demo-unread-2"] : [] };
    },
    async check() { return "demo@example.invalid"; }, async revoke() {}, async poll() { return { cursor: "0", ids: [] }; },
  }),
} ))!;
const transport = globalThis.fetch, jira = fakeJira();
globalThis.fetch = async (url, init) => String(url).startsWith("http://127.0.0.1:")
  ? transport(url, init) : String(url).includes(".atlassian.com/") ? jira.offline(url, init) : documentationFixture(String(url), init);
let service = await boot();
const refuse = async (): Promise<never> => { throw new Error("Unavailable in this offline demo."); };
let gui: GuiServer | undefined;
try {
  gui = await startGuiServer({ root: fileURLToPath(new URL("../../gui/dist/", import.meta.url)), engine: () => engine.access,
    engineForSession: id => id === engine.sessionId ? "principal" : undefined,
    supervisor: {
      home: async () => ({ ...await readHome(settings, { HARNESS_SESSION_LOG_DIR: engine.root }, engine.sessionId), current: settings, currentSession: engine.sessionId, live: [engine.sessionId] }),
      changes: () => "offline", workflows: async () => ({ runs: [], ignored: 0, archived: 0 }),
      servers: async request => request.action === "state" ? { servers: [], aliases: [], terminal: false } : refuse(),
      start: refuse, journal: refuse,
      bots: async request => {
        if (!request.action.startsWith("plugin-") && !["list", "get", "watch", "notifications", "read", "connectors", "plugins"].includes(request.action)) return refuse();
        const reply = await (await service.localBots()).request(request);
        // Ne jamais ouvrir le navigateur sur le vrai fournisseur dans cette démo.
        if (request.action === "plugin-jira" && "launch" in reply && reply.launch) {
          await jira.approve(reply.launch);
          return {};
        }
        return reply;
      },
    },
  });
  await engine.start(gui.origins);
  const link = gui.mintLink("principal", `/sessions/${engine.sessionId}`);
  // La clé de fenêtre à usage unique reste dans le dossier privé, pas dans les journaux.
  writeFileSync(join(settings, "desktop.json"), JSON.stringify({ installed: { client_id: "desktop", client_secret: "fiction" } }), { mode: 0o600 });
  const entry = join(settings, "plugins.html");
  writeFileSync(join(settings, "mcp.json"), demo.json, { mode: 0o600 });
  console.log(`Optional: import ${join(settings, "mcp.json")} in Plugins. Both test inputs use demo-local.`);
  writeFileSync(entry, `<meta charset="utf-8"><a href="${link}">Open Plugins · offline demo</a>`, { mode: 0o600 });
  console.log(`Open ${entry} in a browser. Use desktop.json next to it for simulated Google consent. Send any message to test Paris and unread mail. Ctrl+C to remove the profile.`);
  console.log(`export HARNESS_AUTH_DIR='${settings}' OCTAVE_PLUGIN_SESSION=${engine.sessionId}`);
  console.log("Press Enter to restart only this test service, or type locked then Enter to simulate an unavailable vault. Reload the browser tab afterwards.");
  let restarting = Promise.resolve();
  process.stdin.on("data", line => {
    restarting = restarting.then(async () => {
      vault.available = String(line).trim() !== "locked";
      await service.stop("test restart"); service = await boot();
      console.log("Test service restarted. Reload Plugins.");
    }).catch(() => { console.error("Demo restart failed."); });
  });
  await new Promise<void>(done => { process.once("SIGINT", done); process.once("SIGTERM", done); });
  process.stdin.pause(); await restarting;
} finally {
  await gui?.close(); await engine.close(); await service.stop("end of demo"); globalThis.fetch = transport; demo.close(); rmSync(settings, { recursive: true, force: true });
}

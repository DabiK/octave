// Démo jetable : interface réelle, aucun modèle et aucune connexion externe.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { FakeEngine } from "../../features/web/support/fake-engine.ts";
import { readHome } from "../../gui/server/home.ts";
import { startGuiServer, type GuiServer } from "../../gui/server/static.ts";
import { fixtures } from "./fixtures.ts";
import { offlineProfile } from "./profile.ts";

const profile = await offlineProfile(), engine = new FakeEngine(), demo = await fixtures();
const { settings, bot, local } = profile;
const refuse = async (): Promise<never> => { throw new Error("Unavailable in this offline demo."); };
let gui: GuiServer | undefined;
try {
  gui = await startGuiServer({ root: fileURLToPath(new URL("../../gui/dist/", import.meta.url)), engine: () => engine.access,
    supervisor: {
      home: async () => ({ ...await readHome(settings, { HARNESS_SESSION_LOG_DIR: engine.root }), choosing: true, live: [] }),
      changes: () => "offline",
      servers: async request => request.action === "state" ? { servers: [], aliases: [], terminal: false } : refuse(),
      start: refuse, journal: refuse,
      bots: request => {
        if (!["list", "get", "watch", "notifications", "read", "connectors", "plugins", "plugin-import", "plugin-remove", "plugin-inspect", "plugin-toggle", "plugin-tools", "plugin-call"].includes(request.action)) return refuse();
        return local.request(request);
      },
    },
  });
  await engine.start(gui.origins);
  const link = gui.mintLink("principal", `/bots/${bot}/plugins`);
  // La clé de fenêtre à usage unique reste dans le dossier privé, pas dans les journaux.
  const entry = join(settings, "plugins.html");
  writeFileSync(join(settings, "mcp.json"), demo.json, { mode: 0o600 });
  console.log(`Optional: import ${join(settings, "mcp.json")} in Plugins. Both test inputs use demo-local.`);
  writeFileSync(entry, `<meta charset="utf-8"><a href="${link}">Open Plugins · offline demo</a>`, { mode: 0o600 });
  console.log(`Open ${entry} in a browser. Gmail and Notes contain fictional data. Ctrl+C to remove the profile.`);
  console.log(`export HARNESS_AUTH_DIR='${settings}' OCTAVE_PLUGIN_BOT=${bot}`);
  await new Promise<void>(done => { process.once("SIGINT", done); process.once("SIGTERM", done); });
} finally {
  await gui?.close(); await engine.close(); await profile.close(); demo.close();
}

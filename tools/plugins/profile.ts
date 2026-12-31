import { mkdtempSync, rmSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startService } from "../../gui/server/service.ts";
import { readService, serviceDirectory } from "../../gui/server/service-client.ts";
import { keepAccess } from "../../src/bot/access.ts";
import { TestVault } from "./test-vault.ts";
import { BotStore } from "../../src/bot/store.ts";

/** Un service neuf, un bot arrêté. Remplacer uniquement le transport du fournisseur, pas les vérifications d'Octave. */
export async function offlineProfile(vault = new TestVault(), pluginSessions?: () => string[]) {
  const settings = mkdtempSync(join(tmpdir(), "octave-plugins-"));
  const bot = "b_000000000184", directory = join(settings, "bots", bot);
  const hook = registerHooks({ resolve(specifier, context, next) {
    return specifier === "@googleapis/gmail" ? { shortCircuit: true, url: new URL("./gmail-fixture.ts", import.meta.url).href } : next(specifier, context);
  } });
  const store = new BotStore(directory, { create: true });
  let service: Awaited<ReturnType<typeof startService>>;
  async function boot() {
    service = await startService({ settings, pluginSessions, pluginVault: vault, port: 0, release: { home: settings, fingerprint: "demo" } });
    const info = readService(serviceDirectory(settings));
    if (!service || !info) throw new Error("No isolated service.");
    return { info, local: await service.localBots() };
  }
  const close = async () => {
    await service?.stop("end of demo");
    store.close(); hook.deregister();
    rmSync(settings, { recursive: true, force: true });
  };
  try {
    store.saveSettings({ ...store.settings, name: "Iris" });
    store.setMeta("wanted", "stopped");
    const grants = ["search"];
    const credentials = keepAccess(store, JSON.stringify({ clientId: "demo", clientSecret: "fiction", refreshToken: "fiction", grants }));
    store.insert("integrations", { type: "gmail", account: "demo@example.invalid", credentials, grants: JSON.stringify(grants) });
    let instance = await boot();
    const restart = async () => {
      await service!.stop("restart isolated demo");
      instance = await boot();
    };
    return { settings, bot, directory, vault, store, close, restart,
      get info() { return instance.info; }, get local() { return instance.local; } };
  } catch (error) { await close(); throw error; }
}

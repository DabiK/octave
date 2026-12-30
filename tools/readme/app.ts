// Photographie l'app pour le README. Aucun modèle n'est appelé.
// Usage : npm run gui:build && node tools/readme/app.ts [scène…] (il faut cwebp dans le PATH)
import { fileURLToPath } from "node:url";
import { scenes } from "./scenes.ts";
import { shoot } from "./stage.ts";

// Le Chromium du dépôt (npm run setup:browser).
process.env.PLAYWRIGHT_BROWSERS_PATH ??= fileURLToPath(new URL("../../.harness-state/browsers", import.meta.url));
const wanted = process.argv.length > 2 ? process.argv.slice(2) : Object.keys(scenes), unknown = wanted.filter(name => !scenes[name]);
if (unknown.length) { console.error(`Scène inconnue : ${unknown.join(", ")}. Scènes : ${Object.keys(scenes).join(", ")}.`); process.exit(1); }
const { chromium } = await import("playwright");
// Le cadre isolé d'un widget, dans son propre processus, serait coupé sur une photo en double résolution.
const browser = await chromium.launch({ channel: "chromium", args: ["--disable-features=IsolateSandboxedIframes"] });
try {
  for (const name of wanted) await shoot(browser, name, scenes[name]!);
} finally { await browser.close(); }

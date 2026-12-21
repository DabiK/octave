// Scénarios exécutables de la page web : Gherkin français sous features/web, étapes et page objects en TypeScript,
// chargés par Node 24 sans transpileur. Le navigateur est le Chromium installé par `npm run setup:browser`.
import { fileURLToPath } from "node:url";

process.env.PLAYWRIGHT_BROWSERS_PATH ??= fileURLToPath(new URL(".harness-state/browsers", import.meta.url));

const common = {
  import: ["features/web/support/**/*.ts", "features/web/steps/**/*.ts"],
  strict: true,
  format: ["progress"],
  parallel: 4,
};

/** `npm run check:web` et `npm run check` : toutes les fonctionnalités de la page. */
export default { ...common, paths: ["features/web/**/*.feature"] };

/** `npx cucumber-js -p cible features/web/fil.feature:12` : seulement les chemins donnés, un scénario à la fois. */
export const cible = { ...common, parallel: 0 };

// Gels de la page : la plus longue tâche qui a bloqué le fil principal du navigateur, mesurée par l'API Long Tasks
// depuis le chargement. Une page gelée ne répond ni aux clics ni à la saisie pendant ce temps.
import type { Page } from "playwright";

/** Installe la mesure avant le chargement de la page. */
export async function watchFreezes(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const scope = window as unknown as { octaveLongestFreeze: number };
    scope.octaveLongestFreeze = 0;
    new PerformanceObserver(list => {
      for (const entry of list.getEntries()) scope.octaveLongestFreeze = Math.max(scope.octaveLongestFreeze, entry.duration);
    }).observe({ type: "longtask", buffered: true });
  });
}

/** Durée du plus long gel observé, en millisecondes. */
export async function longestFreeze(page: Page): Promise<number> {
  return page.evaluate(() => (window as unknown as { octaveLongestFreeze?: number }).octaveLongestFreeze ?? Number.NaN);
}

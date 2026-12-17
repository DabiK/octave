import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const SCENARIO = /^\s*(?:Scénario|Scenario|Plan du scénario|Schéma du scénario|Esquisse du scénario|Scenario Outline)\s*:\s*(.+?)\s*$/i;
const TEST = /\b(?:test|it)(\.\w+)?\(\s*(["'`])((?:\\.|(?!\2)[^\\])*)\2/g;

/** Titres de scénarios déclarés dans les fichiers .feature d'un dossier, hors docstrings. Absence de dossier ou de scénario = erreur. */
export function scenarios(featuresDir: string): { file: string; title: string }[] {
  const files = readdirSync(featuresDir).filter(name => name.endsWith(".feature")).sort();
  const found = files.flatMap(file => {
    let docstring = false;
    return readFileSync(join(featuresDir, file), "utf8").split("\n").flatMap(line => {
      if (/^\s*("""|```)/.test(line)) { docstring = !docstring; return []; }
      const title = docstring ? undefined : SCENARIO.exec(line)?.[1];
      return title ? [{ file, title: title.normalize("NFC") }] : [];
    });
  });
  if (!found.length) throw new Error(`Aucun scénario dans ${featuresDir}.`);
  return found;
}

/** Titres des tests actifs (ni skip ni todo) de tests/*.test.ts, littéraux sans interpolation. */
export function testTitles(testsDir: string): Set<string> {
  const titles = new Set<string>();
  for (const name of readdirSync(testsDir).filter(file => file.endsWith(".test.ts"))) {
    const source = readFileSync(join(testsDir, name), "utf8").replace(/^\s*\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
    for (const [, modifier, quote, raw] of source.matchAll(TEST)) {
      if (modifier === ".skip" || modifier === ".todo" || (quote === "`" && raw!.includes("${"))) continue;
      titles.add(raw!.replace(/\\(.)/g, "$1").normalize("NFC"));
    }
  }
  return titles;
}

/** Scénarios sans test au titre identique, et titres de scénarios en double. */
export function checkScenarios(featuresDir: string, testsDir: string) {
  const declared = scenarios(featuresDir), titles = testTitles(testsDir), seen = new Set<string>();
  const duplicates = declared.filter(({ title }) => seen.has(title) || !seen.add(title));
  return { declared, missing: declared.filter(({ title }) => !titles.has(title)), duplicates };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL("../", import.meta.url));
  try {
    // Les scénarios de la TUI sont reliés à leurs tests par le titre ; ceux de la page web (features/web) s'exécutent par cucumber-js.
    const { declared, missing, duplicates } = checkScenarios(join(root, "features", "tui"), join(root, "tests"));
    for (const { file, title } of missing) console.error(`Scénario sans test : ${file} · ${title}`);
    for (const { file, title } of duplicates) console.error(`Scénario en double : ${file} · ${title}`);
    console.log(`${declared.length - missing.length}/${declared.length} scénarios reliés à un test.`);
    process.exitCode = missing.length || duplicates.length ? 1 : 0;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}

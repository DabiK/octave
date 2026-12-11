import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const SCENARIO = /^\s*(?:Scénario|Scenario|Plan du scénario|Scenario Outline)\s*:\s*(.+?)\s*$/;

/** Titres de scénarios déclarés dans features/*.feature. */
export function scenarios(featuresDir: string): { file: string; title: string }[] {
  let files: string[];
  try { files = readdirSync(featuresDir).filter(name => name.endsWith(".feature")).sort(); }
  catch { return []; }
  return files.flatMap(file => readFileSync(join(featuresDir, file), "utf8").split("\n")
    .map(line => SCENARIO.exec(line)?.[1]).filter((title): title is string => !!title)
    .map(title => ({ file, title })));
}

/** Scénarios dont le titre exact n'apparaît dans aucun fichier tests/*.test.ts. */
export function missingScenarios(featuresDir: string, testsDir: string): { file: string; title: string }[] {
  const tests = readdirSync(testsDir).filter(name => name.endsWith(".test.ts"))
    .map(name => readFileSync(join(testsDir, name), "utf8")).join("\n");
  return scenarios(featuresDir).filter(({ title }) => !tests.includes(title));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const declared = scenarios(join(root, "features"));
  const missing = missingScenarios(join(root, "features"), join(root, "tests"));
  for (const { file, title } of missing) console.error(`Scénario sans test : ${file} · ${title}`);
  console.log(`${declared.length - missing.length}/${declared.length} scénarios reliés à un test.`);
  process.exitCode = missing.length ? 1 : 0;
}

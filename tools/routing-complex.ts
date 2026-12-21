/** Hidden contract checks for the live routing experiment. Docker never receives provider credentials. */
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync, lstatSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const fixtures = resolve("tools/bench-code/cases/portfolio-2026-12-08/custom");
const parcel = join(fixtures, "parcelquote");
const prompt = (id: string) => readFileSync(join(fixtures, id, "prompt.txt"), "utf8");
export const complexTasks: Record<string, string> = {
  fieldlog: prompt("fieldlog"),
  parcelquote: prompt("parcelquote") + "\nClarification: a whitespace-only invalid id is represented as null in errors.",
  regressions:
    "Review the current implementation for regressions across modules. Do not edit any existing file. Write a deterministic Node regression suite in a single file regression.test.mjs at the root, importing from ./src/index.mjs. It must pass on a conforming reference implementation and expose as many independent defects as possible when each is present alone. Only use public API behavior. Do not read source files from the tests. Run node --test regression.test.mjs against the supplied faulty version and expect failures. Submit the tests, not a fix. Scope: library only, not the CLI. Contract:\n" +
    prompt("parcelquote").split("4. Extend")[0] +
    "\nA whitespace-only invalid id is represented as null in errors. In GB postcodes spaces are allowed only between the two groups.",
};
const mutations = [
  ["address", "postalCode=postalCode.toUpperCase()", "postalCode=postalCode"],
  ["address", "[0-9]{5}(-[0-9]{4})?", "[0-9]{5}(-?[0-9]{4})?"],
  ["options", "Math.ceil(base/2)", "Math.floor(base/2)"],
  ["options", "Math.ceil(insuredValueCents/100)", "Math.floor(insuredValueCents/100)"],
  ["batch", "seen.add(id);", "if(row.weightGrams>0) seen.add(id);"],
  ["batch", "?row.id:null", "?row.id.trim():null"],
  ["batch", "totalCents+=cents", "totalCents=cents"],
  ["batch", "if(seen.has(id))", "if(row.address && seen.has(id))"],
] as const;
export function reference(cwd: string, defects: readonly number[] = []) {
  cpSync(join(parcel, "candidate"), cwd, { recursive: true });
  const patch = spawnSync("git", ["apply", "--whitespace=nowarn", "-"], {
    cwd,
    input: readFileSync(join(parcel, "oracle.patch")),
  });
  if (patch.status !== 0) throw Error("Parcelquote fixture could not be prepared");
  const address = join(cwd, "src", "address.mjs");
  // Enforce spaces between the two GB postcode groups only.
  writeFileSync(
    address,
    readFileSync(address, "utf8").replace(".replace(/\\s/g,'')", ".replace(/^([A-Z0-9]{2,4}) +([0-9][A-Z]{2})$/, '$1$2')"),
  );
  for (const i of defects) {
    const [file, from, to] = mutations[i]!;
    const path = join(cwd, "src", file + ".mjs"),
      source = readFileSync(path, "utf8");
    if (!source.includes(from)) throw Error("Stale mutation");
    writeFileSync(path, source.replace(from, to));
  }
}
export function prepareComplex(id: string, cwd: string) {
  if (id === "regressions")
    reference(
      cwd,
      mutations.map((_, i) => i),
    );
  else cpSync(join(fixtures, id, "candidate"), cwd, { recursive: true });
}
export interface Grade {
  passed: number;
  total: number;
  regression: boolean;
  failures: string[];
}
function verifyTree(root: string) {
  for (const f of readdirSync(root, { withFileTypes: true })) {
    if (f.isDirectory()) verifyTree(join(root, f.name));
    else if (!f.isFile()) throw Error("Unsupported file type in candidate");
  }
}
export function gradeComplex(id: string, cwd: string): Grade {
  const temp = mkdtempSync(join(tmpdir(), "octave-grading-"));
  const python = id === "fieldlog";
  const image = python ? "python:3.14.2-slim-bookworm" : "node:24-bookworm";
  function run(dir: string, command: string) {
    chmodSync(dir, 0o755);
    const r = spawnSync(
      "docker",
      [
        "run",
        "--pull=never",
        "--rm",
        "--network=none",
        "--read-only",
        "--user",
        "65534:65534",
        "--pids-limit",
        "80",
        "--memory",
        "512m",
        "--cpus",
        "2",
        "--cap-drop=ALL",
        "--security-opt=no-new-privileges",
        "--tmpfs",
        "/tmp:rw,nosuid,nodev,size=32m",
        "-v",
        dir + ":/app:ro",
        "-w",
        "/app",
        image,
        "sh",
        "-c",
        command,
      ],
      { timeout: 25_000, encoding: "utf8", maxBuffer: 1_000_000 },
    );
    if (r.status !== 0 && r.status !== 1) throw Error("Container grading failed");
    return { ok: r.status === 0, output: r.stdout + "\n" + r.stderr };
  }
  try {
    verifyTree(cwd);
    if (id === "regressions") {
      const suite = join(cwd, "regression.test.mjs");
      const empty = { passed: 0, total: mutations.length, regression: false, failures: ["reference"] };
      if (!readdirSync(cwd).includes("regression.test.mjs") || !lstatSync(suite).isFile()) return empty;
      const source = readFileSync(suite, "utf8");
      const failures: string[] = [];
      for (let i = -1; i < mutations.length; i++) {
        const dir = join(temp, "case" + i);
        reference(dir, i < 0 ? [] : [i]);
        if (i === -1) {
          const original = join(temp, "original");
          prepareComplex("regressions", original);
          for (const path of readdirSync(original, { recursive: true, encoding: "utf8" })) {
            const f = join(original, path);
            if (lstatSync(f).isFile() && !readFileSync(f).equals(readFileSync(join(cwd, path)))) return empty;
          }
        }
        writeFileSync(join(dir, "regression.test.mjs"), source);
        const r = run(dir, "node --test --test-reporter=tap regression.test.mjs");
        if (i === -1 && (!r.ok || !/# pass [1-9]/.test(r.output))) return empty;
        if (i >= 0 && (r.ok || !/# fail [1-9]/.test(r.output))) failures.push("mutation-" + (i + 1));
      }
      return { passed: mutations.length - failures.length, total: mutations.length, regression: true, failures };
    }
    const dir = join(temp, "candidate");
    cpSync(cwd, dir, { recursive: true });
    for (const folder of ["tests", "verifier"]) {
      rmSync(join(dir, folder), { recursive: true, force: true });
      cpSync(join(fixtures, id, folder === "tests" ? "candidate/tests" : "verifier"), join(dir, folder), { recursive: true });
    }
    const regression = run(dir, python ? "python3 -m unittest discover -s tests" : "node --test tests/*.test.mjs").ok;
    const contract = run(
      dir,
      python ? "python3 verifier/test_contract.py -v" : "node --test --test-reporter=tap verifier/test_contract.mjs",
    );
    const total = python ? 8 : 4;
    const passed = python
      ? (contract.output.match(/^test_.* \.\.\. ok$/gm) ?? []).length
      : Number(contract.output.match(/^# pass (\d+)/m)?.[1] ?? 0);
    if (passed > total || contract.ok !== (passed === total)) throw Error("Unexpected test output");
    const failures = python
      ? Array.from(contract.output.matchAll(/^(?:FAIL|ERROR): (test_\w+)/gm), (m) => m[1]!)
      : Array.from(contract.output.matchAll(/^not ok (\d+) /gm), (m) => "contract-" + m[1]);
    return { passed, total, regression, failures: [...new Set(failures)] };
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

/** One independent series with the same dispatch and Astra assessment in each arm. */
export function unlimitedTrial(arm: string | undefined) {
  if (arm !== "jev" && arm !== "parent" && arm !== "inherit")
    throw Error("Choose a strategy after --unlimited: jev, parent or inherit.");
  return {
    arm,
    signal: new AbortController().signal,
    maxModelCalls: undefined,
    dispatch(selector?: string) {
      return `h = await task.spawn(${selector ? "model=" + JSON.stringify(selector) : ""})
r = await task.wait(h)
print(r)`;
    },
  };
}

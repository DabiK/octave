import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm, symlink, link, chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { sha256 } from "../tools/bench/inputs.ts";
import { gradeLetter, loadSuite, makeQuestionPrompt, RUBRIC, scoreCampaign } from "../tools/bench/evaluation.ts";
import type { CaseManifest, EvaluationCase, FileRef } from "../tools/bench/evaluation.ts";
import { runSuite } from "../tools/bench/suite.ts";
import { importLongBench, DATASET_REVISION, SELECTED_IDS } from "../tools/bench/longbench-import.ts";
import { main } from "../tools/bench/evaluate-cli.ts";

async function fixture(root: string) {
  const file = async (path: string, value: string): Promise<FileRef> => {
    await mkdir(join(root, path, ".."), { recursive: true }); await writeFile(join(root, path), value);
    return { path, sha256: sha256(value), bytes: Buffer.byteLength(value) };
  };
  const answers = { one: "A", two: "B", three: "C" }, cases: EvaluationCase[] = [];
  for (const [id, answer] of Object.entries(answers)) {
    const context = `Fixture document ${id}. Not an authentic benchmark case.`;
    const inputs = [await file(`${id}/document.txt`, context)];
    const question = `Fixture question ${id}?`, choices = { A: "First", B: "Second", C: "Third", D: "Fourth" };
    const prompt = await file(`${id}/prompt.txt`, makeQuestionPrompt(question, choices, inputs[0]!.path));
    const sourceRow = { _id: id, domain: "Fixture QA", sub_domain: "Fixture", difficulty: "hard", length: "short", question,
      choice_A: choices.A, choice_B: choices.B, choice_C: choices.C, choice_D: choices.D, answer, context };
    cases.push({ id, domain: "Fixture QA", subDomain: "Fixture", difficulty: "hard", length: "short", question, choices, inputs, prompt, sourceRowSha256: sha256(JSON.stringify(sourceRow)) });
  }
  const manifest: CaseManifest = { schemaVersion: 1, id: "offline-fixture-only", rubric: RUBRIC,
    source: { dataset: "fixture", revision: "1".repeat(40), split: "test", license: "fixture", url: "fixture", filterUrl: "fixture", responseSha256: "2".repeat(64), selection: "all fixtures", codeRevision: "3".repeat(40) },
    gold: await file("gold.json", JSON.stringify({ schemaVersion: 1, answers })), cases };
  const manifestPath = join(root, "manifest.json");
  const save = () => writeFile(manifestPath, JSON.stringify(manifest));
  await save(); return { manifest, manifestPath, save, file };
}
async function withFixture(fn: (root: string, f: Awaited<ReturnType<typeof fixture>>) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "bench-score-test-"));
  try { await fn(root, await fixture(root)); } finally { await rm(root, { recursive: true, force: true }); }
}

test("strict letter contract: exact, wrong, whitespace/lowercase and invalid formats; no compensated credit", () => {
  assert.deepEqual(gradeLetter(" \nb\t", "B"), { verdict: "correct", correct: 1, formatValid: true, reason: "Exact match" });
  assert.equal(gradeLetter("A", "B").verdict, "incorrect");
  for (const text of ["", "B or C", "The correct answer is B", "(B)", "**B**", "B.", "A\nB", '{"answer":"B"}', "Ｂ"]) {
    assert.equal(gradeLetter(text, "B").correct, 0); assert.equal(gradeLetter(text, "B").formatValid, false);
  }
  assert.throws(() => gradeLetter("A", "E"), /gold/);
});

test("authentic pilot validates provenance and has exactly the frozen IDs and original byte sizes", async () => {
  const suite = await loadSuite("tools/bench/cases/longbench-v2/manifest.json");
  assert.deepEqual(suite.manifest.cases.map(c => [c.id, c.subDomain, c.inputs[0]!.bytes]), [
    ["66eae4de5a08c7b9b35dd12d", "Academic", 58296], ["66ebca1e5a08c7b9b35df5e8", "Governmental", 94989], ["66ebd22e5a08c7b9b35e0126", "Legal", 83741],
  ]);
  assert.equal(suite.manifest.source.revision, "2b48e494f2c7a2f0af81aae178e05c7e1dde0fe9");
  assert.ok([...suite.prompts.values()].every(p => p.includes("Do not use the web, other files, or delegate") && p.includes("ONLY ONE LETTER")));
});

test("loader rejects malformed gold and choices, duplicate IDs and metadata/content hashes before model execution", async () => {
  await withFixture(async (_root, f) => {
    const original = JSON.stringify(f.manifest);
    for (const mutate of [
      () => { f.manifest.cases[0]!.choices.E = "Fifth"; },
      () => { f.manifest.cases[0]!.difficulty = "unknown" as "hard"; },
      () => { f.manifest.cases[1]!.id = "one"; },
      () => { f.manifest.cases[0]!.sourceRowSha256 = "f".repeat(64); },
      () => { f.manifest.cases[0]!.inputs[0]!.sha256 = "e".repeat(64); },
    ]) {
      Object.assign(f.manifest, JSON.parse(original)); mutate(); await f.save(); await assert.rejects(loadSuite(f.manifestPath));
    }
    Object.assign(f.manifest, JSON.parse(original));
    f.manifest.gold = await f.file("gold.json", JSON.stringify({ schemaVersion: 1, answers: { one: "E", two: "B", three: "C" } }));
    await f.save(); await assert.rejects(loadSuite(f.manifestPath), /gold answer/);
  });
});

test("loader rejects gold/reference paths, copies, hardlink aliases, symlinks, traversal and secrets", async () => {
  for (const attack of ["path", "copy", "hardlink", "symlink", "ancestor-symlink", "traversal", "secret"]) {
    await withFixture(async (root, f) => {
      const c = f.manifest.cases[0]!, gold = f.manifest.gold, data = await readFile(join(root, gold.path), "utf8");
      if (attack === "path") c.inputs = [gold];
      if (attack === "copy") c.inputs = [await f.file("one/copy.txt", data)];
      if (attack === "hardlink") { await link(join(root, gold.path), join(root, "one/alias.txt")); c.inputs = [{ ...gold, path: "one/alias.txt" }]; }
      if (attack === "symlink") { await symlink(join(root, "one/document.txt"), join(root, "alias.txt")); c.inputs[0] = { ...c.inputs[0]!, path: "alias.txt" }; }
      if (attack === "ancestor-symlink") { await symlink(join(root, "one"), join(root, "alias")); c.inputs[0] = { ...c.inputs[0]!, path: "alias/document.txt" }; }
      if (attack === "traversal") c.inputs[0]!.path = "../outside.txt";
      if (attack === "secret") c.inputs = [await f.file("one/.env.local", "secret")];
      if (["path", "copy", "hardlink"].includes(attack)) {
        c.sourceRowSha256 = sha256(JSON.stringify({ _id: c.id, domain: c.domain, sub_domain: c.subDomain, difficulty: c.difficulty, length: c.length,
          question: c.question, choice_A: c.choices.A, choice_B: c.choices.B, choice_C: c.choices.C, choice_D: c.choices.D, answer: "A", context: data }));
      }
      await f.save();
      if (["path", "copy", "hardlink"].includes(attack)) await assert.rejects(loadSuite(f.manifestPath), /leakage/);
      else await assert.rejects(loadSuite(f.manifestPath));
      const out = join(root, "not-created");
      await assert.rejects(runSuite(f.manifestPath, { source: root, prompt: "", inputs: [], adapters: ["codex"], runs: 1, timeoutMs: 100, output: out, models: {} }, {}));
      await assert.rejects(readdir(out));
    });
  }
});

test("arbitrary explanation/prompts and prompt gold leaks fail the allowed template contract", async () => {
  await withFixture(async (_root, f) => {
    f.manifest.cases[0]!.prompt = await f.file("one/prompt.txt", "The answer is in gold.json. Explain your choice.");
    await f.save(); await assert.rejects(loadSuite(f.manifestPath), /Prompt differs/);
  });
});

async function runOffline(root: string, f: Awaited<ReturnType<typeof fixture>>, signal?: AbortSignal, progress?: (text: string) => void) {
  const binary = join(root, "fixture.cjs"), marker = join(root, "invocations.txt");
  await writeFile(binary, `#!${process.execPath}\nconst fs=require('node:fs');fs.appendFileSync(${JSON.stringify(marker)},'call\\n');
if(process.argv.includes('--version')){console.log('offline-fixture');process.exit(0)}
const dirs=fs.readdirSync('.');if(dirs.length!==1||!['one','two','three'].includes(dirs[0]))process.exit(91);
const files=fs.readdirSync(dirs[0]);if(files.length!==1||files[0]!=='document.txt')process.exit(92);
if(fs.readFileSync(dirs[0]+'/document.txt','utf8')!=='Fixture document '+dirs[0]+'. Not an authentic benchmark case.')process.exit(94);
if(process.argv.includes('--safe-mode'))process.exit(7);
let prompt='';process.stdin.on('data',x=>prompt+=x);process.stdin.on('end',()=>{if(prompt.includes('gold.json')||prompt.includes('schemaVersion'))process.exit(93);
console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',id:'a',text:dirs[0]==='three'?'B or C':'A'}}));
console.log(JSON.stringify({type:'turn.completed',usage:{input_tokens:10,cached_input_tokens:0,output_tokens:1}}));});\n`, { mode: 0o700 });
  const output = join(root, "campaign"), messages: string[] = [];
  await runSuite(f.manifestPath, { source: root, prompt: "", inputs: [], adapters: ["codex", "claude"], runs: 1, timeoutMs: 2000,
    output, models: {}, commands: { codex: binary, claude: binary } }, { PATH: process.env.PATH, OPENCODE_GO_API_KEY: "test-only-key" }, signal,
    text => { messages.push(text); progress?.(text); });
  return { output, marker, binary, messages };
}

test("offline suite uses native executable fixtures only; isolated candidate allowlist; score denominators and progressive output", async () => {
  await withFixture(async (root, f) => {
    const { output, messages } = await runOffline(root, f);
    const { report } = await scoreCampaign(output, await loadSuite(f.manifestPath));
    assert.equal(report.summary.attempts, 6); assert.equal(report.summary.evaluable, 3); assert.equal(report.summary.correct, 1);
    assert.equal(report.summary.executionErrors, 3); assert.equal(report.summary.graderErrors, 0);
    assert.deepEqual(report.summary.accuracy, { numerator: 1, denominator: 3, rate: 1 / 3 });
    assert.equal(report.summary.endToEnd.denominator, 6); assert.equal(report.summary.formatValid, 2);
    assert.equal(report.summary.durationMsAllAttempts.n, 6); assert.equal(report.summary.durationMsCorrectOnly.n, 1);
    assert.equal(report.byHarness.claude!.accuracy.denominator, 0); assert.equal(report.byHarness.claude!.accuracy.rate, null);
    assert.equal(report.byHarness.codex!.accuracy.denominator, 3); assert.equal(report.grader.modelCalls, 0); assert.equal(report.grader.tokens, 0);
    assert.equal(messages.filter(x => x.startsWith("QUALITY")).length, 6);
    assert.deepEqual(report.evaluations.map(r => r.verdict), ["correct", "unscored", "incorrect", "unscored", "invalid_format", "unscored"]);
  });
});

test("rescore never spawns or modifies raw results, rejects incompatible gold, and detects answer/corpus corruption as grader errors", async t => {
  await withFixture(async (root, f) => {
    const { output, marker, binary } = await runOffline(root, f);
    const rawPath = join(output, "cases/one/results.json"), raw = await readFile(rawPath), before = await readFile(marker, "utf8");
    await rm(binary);
    const spawn = t.mock.method(childProcess, "spawn", () => { throw new Error("rescore must not spawn"); });
    const spawnSync = t.mock.method(childProcess, "spawnSync", () => { throw new Error("rescore must not spawnSync"); });
    syncBuiltinESMExports();
    try {
      const first = await scoreCampaign(output, await loadSuite(f.manifestPath));
      const next = await scoreCampaign(output, await loadSuite(f.manifestPath));
      assert.notEqual(first.output, next.output);
      assert.deepEqual(first.report.evaluations, next.report.evaluations);
      assert.equal(await readFile(marker, "utf8"), before); assert.deepEqual(await readFile(rawPath), raw);
      const trial = JSON.parse(raw.toString()).trials[0];
      await writeFile(join(output, "cases/one", trial.artifacts.answer), "B");
      const corrupt = await scoreCampaign(output, await loadSuite(f.manifestPath));
      assert.equal(corrupt.report.summary.graderErrors, 1); assert.equal(corrupt.report.summary.evaluable, 2);
      assert.equal(corrupt.report.summary.executionErrors, 3); assert.match(corrupt.report.evaluations[0]!.reason, /Answer hash/);
      await writeFile(join(output, "cases/one", trial.artifacts.answer), "A");
      const archived = join(output, "cases/one/inputs/one/document.txt");
      await chmod(archived, 0o600); await writeFile(archived, "tampered");
      const corpus = await scoreCampaign(output, await loadSuite(f.manifestPath));
      assert.equal(corpus.report.summary.graderErrors, 2); // both harnesses share the damaged case snapshot
      assert.match(corpus.report.evaluations[0]!.reason, /corpus hash/);
      f.manifest.gold = await f.file("gold.json", JSON.stringify({ schemaVersion: 1, answers: { one: "D", two: "B", three: "C" } }));
      // A structurally valid but different manifest must never rescore the old campaign.
      const c = f.manifest.cases[0]!;
      c.sourceRowSha256 = sha256(JSON.stringify({ _id: c.id, domain: c.domain, sub_domain: c.subDomain, difficulty: c.difficulty, length: c.length,
        question: c.question, choice_A: c.choices.A, choice_B: c.choices.B, choice_C: c.choices.C, choice_D: c.choices.D, answer: "D", context: (await readFile(join(root, c.inputs[0]!.path), "utf8")) }));
      await f.save();
      await assert.rejects(scoreCampaign(output, await loadSuite(f.manifestPath)), /incompatible/);
      assert.equal(spawn.mock.callCount(), 0); assert.equal(spawnSync.mock.callCount(), 0);
    } finally { t.mock.restoreAll(); syncBuiltinESMExports(); }
  });
});

test("interruption conserves finished trials and partial coverage can be rescored offline", async () => {
  await withFixture(async (root, f) => {
    const controller = new AbortController();
    const { output } = await runOffline(root, f, controller.signal, text => { if (text.startsWith("codex/1: ok")) controller.abort(); });
    const { report } = await scoreCampaign(output, await loadSuite(f.manifestPath));
    assert.equal(report.summary.attempts, 1); assert.equal(report.summary.pending, 5); assert.equal(report.summary.correct, 1);
    assert.equal(report.summary.endToEnd.denominator, 1);
    assert.equal(JSON.parse(await readFile(join(output, "suite.json"), "utf8")).cases[0].state, "interrupted");
  });
});

test("evaluation CLI rejects custom candidate inputs, unknown cases, invalid modes; help stays offline", async () => {
  for (const args of [["score"], ["run", "--suite", "x", "--input", "gold.json"], ["score", "--suite", "x", "--campaign", "x", "--runs", "3"], ["other"]])
    await assert.rejects(main(args));
  for (const mode of ["run", "score"]) {
    const help = childProcess.spawnSync(process.execPath, ["tools/bench/evaluate-cli.ts", mode, "--help"], { encoding: "utf8", env: {}, timeout: 5000 });
    assert.equal(help.status, 0); assert.match(help.stdout, /36 executions/); assert.equal(help.stderr, "");
  }
});

test("all suite credentials are checked before the first case, not only before their own trial", async () => {
  await withFixture(async (root, f) => {
    const output = join(root, "not-created");
    await assert.rejects(runSuite(f.manifestPath, { source: root, prompt: "", inputs: [], adapters: ["codex"], runs: 1,
      timeoutMs: 100, output, models: {} }, { OPENCODE_GO_API_KEY: "document three" }), /credential/);
    await assert.rejects(readdir(output));
  });
});

test("bounded dataset importer refuses changed revision, wrong ID or truncated cells before writing any candidate", async t => {
  const root = await mkdtemp(join(tmpdir(), "bench-import-test-"));
  try {
    for (const kind of ["revision", "id", "truncated"]) {
      const output = join(root, kind);
      t.mock.method(globalThis, "fetch", async () => new Response(JSON.stringify({ rows: [{ row: { _id: kind === "id" ? "wrong" : SELECTED_IDS[0] }, truncated_cells: kind === "truncated" ? ["context"] : [] }] }),
        { headers: { "x-revision": kind === "revision" ? "changed" : DATASET_REVISION } }));
      await assert.rejects(importLongBench(output), /revision|coverage/);
      await assert.rejects(readdir(output));
      t.mock.restoreAll();
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("validated corpus bytes are frozen for later cases, even if source files change before launch", async () => {
  await withFixture(async (root, f) => {
    const { output } = await runOffline(root, f, undefined, text => {
      if (text.startsWith("Case 1/")) writeFileSync(join(root, "two/document.txt"), "Changed after loader validation");
    });
    const raw = JSON.parse(await readFile(join(output, "cases/two/results.json"), "utf8"));
    assert.equal(raw.trials[0].status, "ok"); // executable fixture checks exact original bytes
    assert.equal(await readFile(join(output, "cases/two/inputs/two/document.txt"), "utf8"), "Fixture document two. Not an authentic benchmark case.");
  });
});

test("suite CLI exits nonzero on transport failure while a wrong QCM answer is a valid measured run", async () => {
  await withFixture(async (root, f) => {
    const { binary } = await runOffline(root, f);
    const invoke = (name: string, executable: string) => childProcess.spawnSync(process.execPath,
      ["tools/bench/evaluate-cli.ts", "run", "--suite", f.manifestPath, "--case", "two", "--adapters", "codex", "--runs", "1", "--timeout-ms", "2000", "--bin", `codex=${executable}`, "--output", join(root, name)],
      { encoding: "utf8", env: { PATH: process.env.PATH, OPENCODE_GO_API_KEY: "test-only-key" }, timeout: 10_000 });
    const wrong = invoke("wrong-letter", binary);
    assert.equal(wrong.status, 0, wrong.stderr); assert.match(wrong.stdout, /correct=0\/1/);
    const transport = invoke("missing-executable", join(root, "absent-fixture"));
    assert.equal(transport.status, 1, transport.stderr); assert.match(transport.stdout, /executionErrors=1/);
    assert.ok((await readdir(join(root, "missing-executable/evaluations"))).length);
  });
});

test("import is idempotent; changed fetched payload refuses without altering existing files", async t => {
  const root = await mkdtemp(join(tmpdir(), "bench-import-idempotent-"));
  let changed = false;
  try {
    t.mock.method(console, "log", () => {});
    t.mock.method(globalThis, "fetch", async (url: string | URL | Request) => {
      const offset = Number(new URL(String(url)).searchParams.get("offset"));
      const index = [95, 293, 292].indexOf(offset);
      assert.ok(index >= 0);
      const row = { _id: SELECTED_IDS[index], domain: "Single-Document QA", sub_domain: ["Academic", "Governmental", "Legal"][index], difficulty: "hard", length: "short",
        question: changed ? "Changed question?" : "Fixture question?", choice_A: "First", choice_B: "Second", choice_C: "Third", choice_D: "Fourth", answer: "A", context: Array(8000).fill("fixture").join(" ") };
      return new Response(JSON.stringify({ rows: [{ row, truncated_cells: [] }] }), { headers: { "x-revision": DATASET_REVISION } });
    });
    await importLongBench(root);
    const files = ["manifest.json", "gold.json", ...SELECTED_IDS.flatMap(id => [`${id}/document.txt`, `${id}/prompt.txt`])];
    const before = await Promise.all(files.map(p => readFile(join(root, p))));
    await importLongBench(root);
    assert.deepEqual(await Promise.all(files.map(p => readFile(join(root, p)))), before);
    changed = true;
    await assert.rejects(importLongBench(root), /differ from existing/);
    assert.deepEqual(await Promise.all(files.map(p => readFile(join(root, p)))), before);
  } finally { t.mock.restoreAll(); await rm(root, { recursive: true, force: true }); }
});

test("a technically completed empty/whitespace final answer is invalid format scored zero, not a transport failure", async () => {
  await withFixture(async (root, f) => {
    const binary = join(root, "empty-fixture.cjs");
    await writeFile(binary, `#!${process.execPath}\nif(process.argv.includes('--version')){console.log('offline-empty-fixture');process.exit(0)}
process.stdin.resume();process.stdin.on('end',()=>{console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',id:'a',text:'  \\n'}}));console.log(JSON.stringify({type:'turn.completed',usage:{input_tokens:1,cached_input_tokens:0,output_tokens:0}}));});\n`, { mode: 0o700 });
    const { evaluation } = await runSuite(f.manifestPath, { source: root, prompt: "", inputs: [], adapters: ["codex"], runs: 1,
      timeoutMs: 2000, output: join(root, "empty"), models: {}, commands: { codex: binary } }, { OPENCODE_GO_API_KEY: "test-only-key" }, undefined, undefined, "one");
    assert.equal(evaluation!.report.evaluations[0]!.executionStatus, "ok");
    assert.equal(evaluation!.report.evaluations[0]!.verdict, "invalid_format");
    assert.equal(evaluation!.report.evaluations[0]!.correct, 0);
    assert.equal(evaluation!.report.summary.accuracy.denominator, 1);
    assert.equal(evaluation!.report.summary.executionErrors, 0);
  });
});

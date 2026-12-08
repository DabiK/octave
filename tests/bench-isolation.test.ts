import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm, stat, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, isAbsolute } from "node:path";
import { makeSpec, privateEnvironment } from "../tools/bench/adapters.ts";
import { runBenchmark } from "../tools/bench/runner.ts";

const external = ["codex", "opencode", "claude"] as const;
const privatePaths = ["HOME", "USERPROFILE", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME", "XDG_STATE_HOME", "CODEX_HOME", "CLAUDE_CONFIG_DIR"] as const;
const hostileEnvironment = (oldHome: string): NodeJS.ProcessEnv => ({
  PATH: process.env.PATH, LANG: "C", OPENCODE_GO_API_KEY: "fixture-go-only",
  HOME: oldHome, USERPROFILE: oldHome, XDG_CONFIG_HOME: join(oldHome, ".config"),
  XDG_DATA_HOME: join(oldHome, ".local/share"), XDG_CACHE_HOME: join(oldHome, ".cache"),
  XDG_STATE_HOME: join(oldHome, ".local/state"), CODEX_HOME: join(oldHome, ".codex"), CLAUDE_CONFIG_DIR: join(oldHome, ".claude"),
  XDG_CONFIG_DIRS: oldHome, XDG_DATA_DIRS: oldHome,
  CODEX_CONFIG: join(oldHome, "config.toml"), CODEX_PROFILE: "personal", CODEX_THREAD_ID: "old-session",
  CLAUDE_CODE_SETTINGS_PATH: join(oldHome, "settings.json"), CLAUDE_CODE_PLUGIN_ROOT: oldHome,
  CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD: "1", CLAUDE_CODE_AUTO_MEMORY_PATH: oldHome,
  CLAUDE_CODE_DISABLE_AUTO_MEMORY: "0", CLAUDE_CODE_SESSION_ID: "old-session",
  OPENCODE_CONFIG: join(oldHome, "opencode.json"), OPENCODE_CONFIG_DIR: oldHome,
  OPENCODE_CONFIG_CONTENT: '{"mcp":{"personal":{}},"plugin":["personal"],"instructions":["personal.md"]}',
  OPENCODE_URL: "http://personal.invalid", OPENCODE_SESSION: "old-session",
  OPENCODE_DISABLE_PROJECT_CONFIG: "0", OPENCODE_DISABLE_CLAUDE_CODE: "0",
  MCP_CONFIG: join(oldHome, "mcp.json"), MEMORY_PATH: oldHome,
  NODE_OPTIONS: `--require=${join(oldHome, "hook.cjs")}`, NODE_PATH: oldHome,
  BASH_ENV: join(oldHome, "hook.sh"), ENV: join(oldHome, "hook.sh"), ZDOTDIR: oldHome,
  ANTHROPIC_API_KEY: "fixture-unrelated", OPENAI_API_KEY: "fixture-unrelated",
});

test("private environment rebuilds an allowlist instead of inheriting personal paths and injection options", () => {
  const source = hostileEnvironment("/fixture/old-user");
  const before = { ...source };
  const env = privateEnvironment("/fixture/new-trial", source);
  assert.deepEqual(Object.keys(env).sort(), [...privatePaths, "PATH", "LANG", "NO_COLOR", "TERM"].sort());
  assert.equal(env.PATH, source.PATH);
  assert.equal(env.LANG, "C");
  assert.equal(env.HOME, "/fixture/new-trial");
  for (const key of privatePaths) assert.ok(env[key]!.startsWith("/fixture/new-trial"), key);
  assert.doesNotMatch(JSON.stringify(env), /old-user|old-session|personal|fixture-unrelated/);
  assert.deepEqual(source, before);
});

test("external specs retain native tools and require fresh isolated CLI configuration", async () => {
  const root = await mkdtemp(join(tmpdir(), "bench-isolation-spec-"));
  try {
    for (const adapter of external) {
      const state = join(root, adapter);
      const workdir = join(state, "case");
      await mkdir(state, { mode: 0o700 });
      await mkdir(workdir);
      const spec = await makeSpec(adapter, adapter === "opencode" ? "opencode-go/flash" : "flash", workdir, state, "read", hostileEnvironment(join(root, "old-user")));
      assert.equal(spec.cwd, workdir);
      for (const key of privatePaths) {
        assert.ok(spec.env[key] === state || spec.env[key]!.startsWith(state + "/"), key);
        assert.equal((await stat(spec.env[key]!)).mode & 0o777, 0o700);
      }
      for (const arg of ["resume", "--resume", "--continue", "--session", "--session-id", "--fork-session", "--system-prompt", "--append-system-prompt", "--tools", "--allowedTools", "--plugin-dir"])
        assert.ok(!spec.args.includes(arg), `${adapter}: ${arg}`);
      assert.equal(spec.env.NODE_OPTIONS, undefined);
      assert.equal(spec.env.OPENCODE_CONFIG_CONTENT, undefined);
      assert.equal(spec.env.CLAUDE_CODE_AUTO_MEMORY_PATH, undefined);
      assert.ok(!JSON.stringify(spec).includes(join(root, "old-user")));
      if (adapter === "codex") {
        assert.equal(spec.args[0], "exec");
        for (const flag of ["--ephemeral", "--ignore-user-config", "--ignore-rules"]) assert.ok(spec.args.includes(flag));
        assert.ok(spec.args.includes("project_doc_max_bytes=0"));
        assert.equal(spec.env.OPENCODE_API_KEY, "fixture-go-only");
      } else if (adapter === "opencode") {
        assert.equal(spec.args[0], "run");
        assert.ok(spec.args.includes("--standalone"));
        for (const key of ["OPENCODE_DISABLE_PROJECT_CONFIG", "OPENCODE_DISABLE_CLAUDE_CODE", "OPENCODE_DISABLE_CLAUDE_CODE_PROMPT"]) assert.equal(spec.env[key], "1");
      } else {
        for (const flag of ["--print", "--safe-mode", "--no-session-persistence", "--strict-mcp-config"]) assert.ok(spec.args.includes(flag));
        assert.equal(spec.args[spec.args.indexOf("--setting-sources") + 1], "");
        assert.deepEqual(JSON.parse(spec.args[spec.args.indexOf("--mcp-config") + 1]!), { mcpServers: {} });
        assert.equal(spec.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY, "1");
        assert.ok(!spec.args.includes("--bare"));
      }
      assert.deepEqual((await readdir(state)).sort(), ["cache", "case", "claude", "codex", "config", "data", "state"]);
      for (const path of ["config", "claude", "codex"]) assert.deepEqual(await readdir(join(state, path)), []);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("offline CLI fixtures get a fresh state for each trial and leave a fake old user untouched", async () => {
  const root = await mkdtemp(join(tmpdir(), "bench-isolation-run-"));
  try {
    const oldHome = join(root, "old-user");
    const sentinels = [".codex/config.toml", ".codex/memories/MEMORY.md", ".codex/skills/personal/SKILL.md", ".claude/settings.json", ".claude/hooks/personal.sh", ".claude/plugins/personal/plugin.json", ".claude/projects/old/memory/MEMORY.md", ".config/opencode/opencode.json", ".config/opencode/plugins/personal.js", "AGENTS.md", "CLAUDE.md"];
    for (const file of sentinels) {
      await mkdir(dirname(join(oldHome, file)), { recursive: true });
      await writeFile(join(oldHome, file), `personal sentinel: ${file}`, { mode: 0o600 });
    }
    const snapshot = async () => Promise.all(sentinels.map(async file => {
      const path = join(oldHome, file), info = await stat(path);
      return { file, data: await readFile(path, "utf8"), mode: info.mode, mtime: info.mtimeMs };
    }));
    const before = await snapshot();
    const oldEntries = await readdir(oldHome, { recursive: true });
    const source = join(root, "source");
    await mkdir(source);
    await writeFile(join(source, "README.md"), "frozen input");
    await writeFile(join(source, "AGENTS.md"), "personal project rule, excluded from inputs");
    const fake = join(root, "native-fixture.cjs");
    // Test executable only: no installed CLI, provider, or real user config is accessed.
    await writeFile(fake, `#!${process.execPath}
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
if (process.argv.includes('--version')) { console.log('isolation-fixture 1'); process.exit(0); }
const env = process.env, args = process.argv.slice(2), home = fs.realpathSync(env.HOME);
assert.equal(path.dirname(process.cwd()), home);
assert.equal(fs.readFileSync('README.md', 'utf8'), 'frozen input');
assert.deepEqual(fs.readdirSync('.'), ['README.md']);
const marker = path.join(home, 'previous-session');
assert.equal(fs.existsSync(marker), false);
for (const key of ['NODE_OPTIONS','NODE_PATH','OPENCODE_CONFIG','OPENCODE_CONFIG_CONTENT','OPENCODE_CONFIG_DIR','MCP_CONFIG','MEMORY_PATH','CODEX_THREAD_ID','CLAUDE_CODE_SESSION_ID','OPENCODE_SESSION']) assert.equal(env[key], undefined, key);
fs.writeFileSync(marker, 'only this trial');
const answer = JSON.stringify({ home, cwd: process.cwd(), paths: Object.fromEntries(${JSON.stringify(privatePaths)}.map(key => [key, env[key]])) });
const emit = row => console.log(JSON.stringify(row));
process.stdin.resume(); process.stdin.on('end', () => {
 if (args[0] === 'exec') { emit({type:'item.completed',item:{type:'agent_message',id:'a',text:answer}}); emit({type:'turn.completed',usage:{input_tokens:1,output_tokens:1}}); }
 else if (args[0] === 'run') { emit({type:'text',part:{id:'a',text:answer,time:{end:1}}}); emit({type:'step_finish',part:{id:'f',reason:'stop',tokens:{input:1,output:1,reasoning:0,cache:{read:0,write:0}}}}); }
 else emit({type:'result',subtype:'success',result:answer,usage:{input_tokens:1,output_tokens:1}});
});
`, { mode: 0o700 });
    const output = join(root, "report");
    const data = await runBenchmark({ source, prompt: "read", inputs: ["README.md"], adapters: [...external], runs: 2,
      timeoutMs: 2000, output, models: {}, commands: { codex: fake, opencode: fake, claude: fake } }, hostileEnvironment(oldHome));
    assert.equal(data.trials.length, 6);
    assert.match(data.protocol.join("\n"), /project_doc_max_bytes=0/);
    assert.match(data.protocol.join("\n"), /CLAUDE_CODE_DISABLE_AUTO_MEMORY=1/);
    assert.match(data.protocol.join("\n"), /politiques système\/administrateur/);
    const homes = new Set<string>(), workdirs = new Set<string>();
    const sourcePath = await realpath(source);
    for (const trial of data.trials) {
      assert.equal(trial.status, "ok", trial.error ?? trial.adapter);
      const observed = JSON.parse(await readFile(join(output, trial.artifacts.answer), "utf8"));
      homes.add(observed.home); workdirs.add(observed.cwd);
      assert.equal(dirname(observed.cwd), observed.home);
      // Neither inside the source tree nor an ancestor that could discover its rules.
      for (const [from, to] of [[sourcePath, observed.cwd], [observed.cwd, sourcePath]]) {
        const path = relative(from!, to!);
        assert.ok(path === ".." || path.startsWith("../") || isAbsolute(path));
      }
      for (const key of privatePaths) assert.ok(observed.paths[key].startsWith(observed.paths.HOME));
      await assert.rejects(stat(observed.home), { code: "ENOENT" });
      await assert.rejects(stat(trial.executedWorkdir!), { code: "ENOENT" });
      assert.deepEqual(await readdir(join(output, trial.artifacts.workdir)), ["README.md"]);
    }
    assert.equal(homes.size, 6); assert.equal(workdirs.size, 6);
    assert.deepEqual(await snapshot(), before);
    assert.deepEqual(await readdir(oldHome, { recursive: true }), oldEntries);
  } finally { await rm(root, { recursive: true, force: true }); }
});

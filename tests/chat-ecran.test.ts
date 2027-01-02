import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import test from "node:test";
import type { TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import type { Terminal } from "@earendil-works/pi-tui";
import { ChatUI } from "../src/chat-ui.ts";
import type { ChatAgentEvent, ChatUIOptions } from "../src/chat-ui.ts";
import type { ChatSource } from "../src/chat-source.ts";
import { ChatTheme, formatElapsed } from "../src/chat-theme.ts";
import { diffRows } from "../src/chat-views.ts";
import { pluginQuestion } from "../src/plugins/proposal.ts";

const TRUECOLOR = { TERM: "xterm-256color", COLORTERM: "truecolor", LANG: "fr_FR.UTF-8" };
const UP = "\x1b[A", DOWN = "\x1b[B", ENTER = "\r", ESCAPE = "\x1b", TAB = "\t", NEXT_TAB = "\x1b[Z", PALETTE = "\x07", LAST_CELL = "\x0f";

class Screen implements Terminal {
  columns: number; rows: number; kittyProtocolActive = false; output = "";
  input!: (data: string) => void;
  constructor(columns: number, rows: number) { this.columns = columns; this.rows = rows; }
  start(input: (data: string) => void) { this.input = input; }
  stop() {} async drainInput() {} write(text: string) { this.output += text; }
  moveBy() {} hideCursor() {} showCursor() {} clearLine() {} clearFromCursor() {} clearScreen() {} setTitle() {} setProgress() {} setProgramStatus() {}
}

function open(t: TestContext, { columns = 120, rows = 36, env = TRUECOLOR as Record<string, string>, ...options }: { columns?: number; rows?: number; env?: Record<string, string> } & Partial<ChatUIOptions> = {}) {
  const terminal = new Screen(columns, rows);
  const ui = new ChatUI({ output: new PassThrough(), terminal: true, terminalAdapter: terminal, onInterrupt() {}, theme: new ChatTheme(env), place: "projet · vps-1", ...options });
  t.after(() => ui.close());
  let emit!: (event: ChatAgentEvent) => void;
  ui.attach({ state: { model: { provider: "openai", id: "gpt-6.2-sol" } }, subscribe(listener: typeof emit) { emit = listener; return () => {}; } }, "main");
  ui.start("openai/gpt-6.2-sol");
  const raw = () => ui.screenLines(), lines = () => raw().map(line => stripTerminalSequences(line)), text = () => lines().join("\n");
  const until = async (check: () => unknown) => {
    for (let i = 0; i < 300; i++) { if (check()) return; await delay(10); }
    assert.fail(`Attendu : ${check}\n${text()}`);
  };
  return { ui, terminal, raw, lines, text, until, emit: (event: ChatAgentEvent) => emit(event), press: (...keys: string[]) => { for (const key of keys) terminal.input(key); } };
}

/** Une réponse est définitive : l'écran laisse le temps de lire avant qu'Entrée seule choisisse. */
const SETTLE = 450;
const question = { type: "question" as const, id: "q1", text: "Quel format garder ?", options: ["Les deux", "Le nouveau seulement", "L'ancien"] };

/** Un tour avec deux cellules, dont une en échec, et deux workers, dont un terminé. */
function mission(ui: ChatUI): void {
  ui.beginTurn("Corrige la reprise après une coupure réseau, puis ajoute un test qui échouait avant");
  ui.trace({ type: "context_gauge", percent: 8 });
  ui.trace({ type: "cell_start", cellId: "1", code: "# Rejouer la coupure\nrejouer()" });
  ui.trace({ type: "cell_end", cellId: "1", result: { status: "ok", stdout: "ligne 1\nligne 2\nligne 3\nligne 4" } });
  ui.trace({ type: "cell_start", cellId: "2", code: "# Lire la séquence\nlire()" });
  ui.trace({ type: "cell_end", cellId: "2", result: { status: "error", errorType: "KeyError", error: { evalue: "'since'", traceback: ["TRACE-COMPLÈTE"] } } });
  for (const [agentId, name] of [["child:1", "correcteur"], ["child:2", "charge"]]) ui.trace({ type: "child_admitted", agentId, name, model: "openai/gpt-6.2-astra", objective: `Mission de ${name}` });
  ui.trace({ type: "task_finished", agentId: "child:1", result: { status: "complete", artifact: { answer: "Séquence conservée." }, checks: [], remaining: [] } });
  ui.trace({ type: "agent_settled", agentId: "child:1", status: "done" });
  ui.trace({ type: "model_input", agentId: "main" });
}

test("l'état se lit sans couleur, en une forme et un mot", async t => {
  const { ui, terminal, lines, until } = open(t, { env: { TERM: "xterm-256color", NO_COLOR: "1" } });
  const header = () => lines()[0]!;
  await until(() => /⠶ ready/.test(header()));
  mission(ui);
  await until(() => /[⣷⣯⣟⡿⢿⣻⣽⣾] running/.test(header()));
  ui.userEvent(question);
  await until(() => /⠿ needs your answer/.test(header()));
  ui.userEvent({ type: "expired", id: "q1" });
  ui.failTurn("Panne du fournisseur.");
  await until(() => lines().some(line => /⠭ Panne du fournisseur\./.test(line)));
  assert.ok(lines().some(line => /⠭ Cell 2 · Lire la séquence +failed/.test(line)));
  assert.ok(lines().some(line => /⠶ correcteur finished · complete/.test(line)));
  assert.doesNotMatch(terminal.output, /\x1b\[(?:\d+;)*(?:3[0-8]|4[0-8]|9\d|10[0-7])(?:;\d+)*m/, "NO_COLOR : aucune couleur ni aucun fond");
});

test("un terminal sans Unicode reçoit des signes ASCII", async t => {
  for (const env of [{ TERM: "linux" }, { TERM: "xterm", LC_ALL: "fr_FR.ISO-8859-1" }, { TERM: "xterm", LANG: "fr_FR.UTF-8", OCTAVE_ASCII: "1" }] as Record<string, string>[]) {
    const { ui, text, until, press } = open(t, { env, columns: 90, rows: 30 });
    mission(ui);
    ui.userEvent(question);
    await until(() => /\? needs your answer/.test(text()));
    press(LAST_CELL);
    await until(() => text().includes("[Error]"));
    assert.match(text(), /^\+-+.*Question/m);
    const signs = /[\u2010-\u28ff·]/;
    assert.doesNotMatch(text(), signs, JSON.stringify(env));
    press(ESCAPE);
    ui.userEvent({ type: "expired", id: "q1" });
    ui.trace({ type: "cell_start", cellId: "3", code: "# Un intitulé de cellule beaucoup trop long pour tenir sur la ligne\nx()" });
    ui.finishTurn("Un tableau :\n\n| Cas | Coût |\n|---|---|\n| Coupure | “faible” |");
    for (let i = 0; i < 30; i++) press(`ligne ${i}`, "\x1b\r");
    await until(() => /\^ \d+ more/.test(text()) && /Coupure/.test(text()));
    assert.doesNotMatch(text(), signs, JSON.stringify(env));
    ui.close();
  }
});

test("l'écran garde l'état, la saisie et l'aide de 46 à 120 colonnes", async t => {
  for (const [columns, rows] of [[120, 36], [100, 30], [80, 24], [46, 40], [60, 12]] as const) {
    const { ui, raw, text, lines, until, press } = open(t, { columns, rows });
    const check = (name: string) => {
      assert.equal(raw().length, rows, `${name} ${columns}×${rows}`);
      assert.ok(raw().every(line => visibleWidth(line) <= columns), `${name} ${columns}×${rows}`);
      assert.match(lines()[0]!, /octave.*(ready|running|needs your answer)/, `${name} ${columns}×${rows}`);
      assert.match(text(), /╭[^]*╰/, `${name} ${columns}×${rows} : saisie visible`);
      assert.match(lines().at(-1)!, /F1 help|Esc close/, `${name} ${columns}×${rows} : une issue reste indiquée`);
    };
    await until(() => raw().length === rows);
    check("accueil");
    assert.match(text(), /What would you like to do\?/);
    mission(ui);
    await until(() => text().includes("Steer this turn"));
    check("tour");
    press(LAST_CELL);
    await until(() => text().includes("KeyError"));
    check("cellules");
    press(NEXT_TAB);
    await until(() => text().includes("[Agents]"));
    check("agents");
    press(ESCAPE);
    ui.userEvent(question);
    await until(() => text().includes("Quel format garder ?"));
    check("question");
    assert.match(text(), /› 1 +Les deux/);
    press("\x1bOP");
    await until(() => text().includes("Octave help"));
    check("aide");
    ui.close();
  }
});

test("un panneau ouvert laisse toujours écrire", async t => {
  const { ui, text, until, press } = open(t);
  mission(ui);
  press(LAST_CELL);
  await until(() => text().includes("[Cells]"));
  // Ces lettres et ces chiffres sont le début de vraies phrases : aucun ne doit agir sur le panneau.
  for (const character of "1 continue, refais, merge, x") press(character);
  await until(() => text().includes("1 continue, refais, merge, x"));
  assert.match(text(), /\[Cells\]/, "le panneau reste ouvert à côté");
  press(TAB);
  await until(() => text().includes("Shift+Tab next tab"));
  press(ESCAPE);
  await until(() => !text().includes("[Cells]"));
  assert.match(text(), /1 continue, refais, merge, x/);
});

test("une question se répond aux flèches ou au clavier", async t => {
  const sent: string[] = [];
  const { ui, text, until, press } = open(t, { onCommand: command => { sent.push(command); return true; } });
  mission(ui);
  press("brouillon");
  press("\x15");
  ui.userEvent(question);
  await until(() => /› 1 +Les deux/.test(text()));
  assert.match(text(), /Or write your own answer/);
  press(DOWN);
  await until(() => /› 2 +Le nouveau seulement/.test(text()));
  await delay(SETTLE);
  press(ENTER);
  assert.deepEqual(sent, ["/answer q1 2"]);
  ui.userEvent({ type: "answered", id: "q1" });
  await until(() => !text().includes("needs your answer"));
  assert.match(text(), /Quel format garder \?[^]*› Le nouveau seulement/, "la question et la réponse restent dans le fil");
  ui.userEvent({ ...question, id: "q2", text: "Et la date ?" });
  await until(() => text().includes("Et la date ?"));
  press("Lundi matin", ENTER);
  assert.equal(sent.at(-1), "/answer q2 Lundi matin");
});

test("un plugin proposé par l'agent donne la commande qui l'ajoute", async t => {
  const sent: string[] = [];
  const { ui, text, until, press } = open(t, { onCommand: command => { sent.push(command); return true; } });
  mission(ui);
  // Exactement ce que le moteur envoie pour une proposition.
  const ask = (id: string, server: string): void => ui.userEvent({ type: "question", id, ...pluginQuestion(server, "Read your invoices") });
  ask("q1", "https://api.acme.example/mcp");
  await until(() => /› 1 +It is connected/.test(text()));
  assert.match(text(), /Read your invoices/);
  assert.match(text(), /octave plugins add https:\/\/api\.acme\.example\/mcp/);
  await delay(SETTLE);
  press(ENTER);
  assert.deepEqual(sent, ["/answer q1 1"]);
  ui.userEvent({ type: "answered", id: "q1" });
  await until(() => !text().includes("needs your answer"));
  assert.match(text(), /Connect api\.acme\.example\?[^]*› It is connected/);
  ask("q2", '{"mcpServers":{"acme":{"url":"https://api.acme.example/mcp","headers":{"Authorization":"Bearer ${API_KEY}"}}}}');
  // Trop longue pour la saisie, la commande entière reste dans le fil.
  await until(() => text().replace(/[\s│]+/g, "").includes('octavepluginsadd\'{"mcpServers":{"example-acme":{"url":"https://api.acme.example/mcp","headers":{"Authorization":"Bearer${API_KEY}"}}}}\''));
});

test("une question ne détourne ni un message commencé, ni un panneau, ni un second Entrée", async t => {
  const sent: string[] = [];
  const { ui, text, lines, until, press } = open(t, { onCommand: command => !command.startsWith("/agent") && !!sent.push(command) });
  mission(ui);
  // Un message commencé dans le principal part comme un message.
  press("garde la ");
  ui.userEvent(question);
  await until(() => /Enter sends your message first/.test(text()) && /Enter steer/.test(lines().at(-1)!));
  press("compatibilité", ENTER);
  assert.deepEqual(sent, ["/steer garde la compatibilité"]);
  await until(() => /Enter answer/.test(lines().at(-1)!) && /› 1 +Les deux/.test(text()));
  ui.userEvent({ type: "expired", id: "q1" });
  // Un détour par un autre fil n'en fait pas une réponse, pas plus qu'un refus reçu pendant ce détour.
  press("ne supprime rien");
  ui.userEvent({ ...question, id: "q0" });
  await until(() => /Enter sends your message first/.test(text()));
  for (const refuse of [false, true]) {
    press(PALETTE, "charge", ENTER);
    await until(() => /Main › charge/.test(lines()[0]!));
    if (refuse) ui.refused("ne supprime rien", "No active turn to steer.");
    press(ESCAPE);
    await until(() => /│ +ne supprime rien/.test(text()) && /Enter steer/.test(lines().at(-1)!));
    press(ENTER);
    assert.equal(sent.pop(), "/steer ne supprime rien");
  }
  // Une réponse refusée garde son adresse quand une autre question passe avant elle.
  ui.userEvent({ ...question, id: "q9" });
  ui.answerRefused("q9", "Lundi", "The connection dropped before this answer arrived.");
  await until(() => /│ +\/answer q9 Lundi/.test(text()));
  press("\x15");
  ui.userEvent({ type: "expired", id: "q0" });
  ui.userEvent({ type: "expired", id: "q9" });
  // Un panneau garde ses touches : Entrée y ouvre le worker choisi, sans répondre à la place de la personne.
  press("/agents", ENTER);
  await until(() => text().includes("[Agents]"));
  press(DOWN);
  ui.userEvent({ ...question, id: "q2" });
  await until(() => /needs your answer/.test(lines()[0]!));
  await delay(SETTLE);
  press(ENTER);
  await until(() => /Main › correcteur/.test(lines()[0]!));
  assert.equal(sent.length, 1);
  // Un message commencé dans le fil d'un worker ne change pas de destination en route.
  ui.userEvent({ type: "expired", id: "q2" });
  press("relis ");
  ui.userEvent({ ...question, id: "q3" });
  await until(() => /⠿ Main asks a question · Esc to answer/.test(text()));
  press("la séquence", ENTER);
  assert.equal(sent.at(-1), "/steer relis la séquence");
  // Deux questions ouvertes, deux Entrée rapprochés : la seconde n'a pas été lue, elle attend.
  ui.userEvent({ ...question, id: "q4", text: "Et la date ?" });
  await until(() => /Question 1 of 2/.test(text()));
  press(DOWN, DOWN);
  await delay(SETTLE);
  press(ENTER);
  ui.userEvent({ type: "answered", id: "q3" });
  press(ENTER);
  await until(() => /Et la date \?[^]*› 1 +Les deux/.test(text()));
  press(ENTER);
  assert.deepEqual(sent.slice(2), ["/answer q3 3"]);
  await delay(SETTLE);
  press(ENTER);
  assert.equal(sent.at(-1), "/answer q4 1");
});

test("Ctrl+L ferme le panneau qui couvre le fil", async t => {
  for (const [columns, kept] of [[80, false], [120, true]] as const) {
    const { ui, text, until, press } = open(t, { columns });
    mission(ui);
    press(LAST_CELL);
    await until(() => text().includes("[Cells]"));
    press("\x0c");
    await until(() => text().includes("[Cells]") === kept && /Rejouer la coupure/.test(text()));
  }
});

test("le terme d'une connexion reste atteignable dans un petit terminal", async t => {
  const before = process.env.SSH_CONNECTION;
  process.env.SSH_CONNECTION = "192.0.2.1 1 192.0.2.2 22";
  t.after(() => { if (before === undefined) delete process.env.SSH_CONNECTION; else process.env.SSH_CONNECTION = before; });
  const url = `https://example.invalid/connexion?state=${Array.from({ length: 100 }, (_, i) => String(i).padStart(4, "0")).join("")}FIN`;
  for (const [columns, rows] of [[46, 10], [46, 14], [46, 24], [60, 20]] as const) {
    const { ui, text, until, press } = open(t, { columns, rows });
    ui.beginTurn("tour en cours");
    ui.beginLogin(() => {});
    ui.showLoginUrl(url);
    const code = ui.promptLogin({ type: "manual_code", message: "Paste the final redirect URL here:" }, new AbortController().signal);
    code.catch(() => {});
    await until(() => /1 +Open this address/.test(text()));
    let seen = text();
    for (let i = 0; i < 12; i++) { press("\x1b[6~"); await delay(40); seen += text(); }
    for (const line of url.match(new RegExp(`.{1,${columns}}`, "g"))!) assert.ok(seen.includes(line), `${columns}×${rows} : ${line}`);
    assert.match(seen.replace(/\s+/g, " "), /3 Copy the address of that last page and.*below/, `${columns}×${rows}`);
    // Fermée pendant un tour, la connexion rend l'écran au tour.
    ui.endLogin();
    await until(() => /running/.test(text().split("\n")[0]!) && /Preparing request/.test(text()));
  }
});

test("sans liaison, Ctrl+C quitte même pendant un tour", async t => {
  const codes: number[] = [];
  let interrupted = 0;
  const { ui, text, until, press } = open(t, { onInterrupt: code => { codes.push(code); } });
  ui.beginTurn("tour en cours", () => { interrupted++; });
  press("\x03");
  assert.equal(interrupted, 1);
  ui.setOffline(true);
  press("\x03");
  await until(() => text().includes("Press Ctrl+C again to quit"));
  press("\x03");
  assert.deepEqual([interrupted, ...codes], [1, 130]);
});

test("Ctrl+G mène à une commande, un agent ou une cellule", async t => {
  const { ui, text, until, press } = open(t);
  mission(ui);
  press(PALETTE);
  await until(() => text().includes("Go to"));
  press(..."charge", ENTER);
  await until(() => text().includes("Main › charge"));
  assert.match(text(), /Mission de charge/);
  press(ESCAPE);
  await until(() => !text().includes("Main › charge"));
  press(PALETTE, ..."séquence", ENTER);
  await until(() => text().includes("TRACE-COMPLÈTE"));
  press(ESCAPE, PALETTE);
  await until(() => text().includes("Go to"));
  press(ESCAPE);
  await until(() => !text().includes("Go to"));
});

const context = { tokens: 21400, window: 272000, percent: 8, source: "usage", parts: [{ id: "tool_results", tokens: 12000 }, { id: "user", tokens: 900 }], compaction: { compactAt: 204000 } };
function source(settled: string[], running = false): ChatSource {
  return {
    async context() { return { context, usage: { providers: [{ id: "openai", limits: { windows: [{ label: "5 h", usedPercent: 42, resetsAt: new Date(Date.now() + 3 * 3600_000).toISOString() }] } }] } } as never; },
    async lots() { return { coordination: { spaces: [], lots: [{ name: "taches", lots: [{ id: "a", version: 1, owner: "child:2", state: null, title: "Rejouer les pannes" }] }],
      messages: [{ seq: 1, from: "child:1", to: "main", text: "Panne reproduite.", receivedAt: "2026-01-01T10:00:00Z" }], progress: { "child:2": "2 sur 3" }, reminders: {}, access: {} } } as never; },
    async branches() { return settled.length ? [] : [{ id: "child:1", name: "correcteur", status: running ? "running" : "done", running }] as never; },
    async diff() { return { patch: "diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-essais = 3\n+essais = 5\n", truncated: false }; },
    async settle(agentId, action) { settled.push(`${action} ${agentId}`); },
  };
}

test("le contexte et les échanges de l'équipe s'ouvrent dans le panneau", async t => {
  const { ui, text, until, press } = open(t, { source: source([]) });
  mission(ui);
  press("/context", ENTER);
  await until(() => text().includes("21,400 of 272,000 tokens"));
  assert.match(text(), /Compacts by itself at 75%/);
  assert.match(text(), /5 h .*42%, resets in (?:3 h 00|2 h 59) min/);
  assert.doesNotMatch(text(), /Lots|Branches/, "un onglet rarement utile n'apparaît pas avant d'avoir servi");
  press("/lots", ENTER);
  await until(() => text().includes("Rejouer les pannes"));
  assert.match(text(), /Rejouer les pannes +charge/);
  assert.match(text(), /correcteur to Main/);
  assert.match(text(), /Panne reproduite\./);
});

test("les changements d'un worker se relisent avant d'être fusionnés ou jetés", async t => {
  const settled: string[] = [];
  const { ui, text, until, press } = open(t, { source: source(settled) });
  mission(ui);
  press("/branches", ENTER);
  await until(() => /⠶ correcteur +done/.test(text()));
  press(ENTER);
  await until(() => text().includes("+essais = 5"));
  assert.match(text(), /-essais = 3/);
  press(ENTER);
  await until(() => /› Decide later/.test(text()));
  press(DOWN, ENTER);
  await until(() => text().includes("They cannot be recovered"));
  press(ENTER);
  await until(() => !text().includes("They cannot be recovered"));
  assert.deepEqual(settled, [], "jeter demande un second accord, et garder est le choix par défaut");
  press(ENTER);
  await until(() => text().includes("Decide later"));
  press(UP, ENTER);
  await until(() => text().includes("Changes of correcteur merged"));
  assert.deepEqual(settled, ["merge child:1"]);
  await until(() => text().includes("No isolated branch."));
});

test("fusionner vise la branche dont les changements sont à l'écran", async t => {
  const settled: string[] = [], sent: string[] = [], waiting = new Map<string, () => void>();
  let finish = () => {};
  const branch = (id: string, name: string) => ({ id, name, running: false, status: "done" as const });
  const { ui, text, until, press } = open(t, { onCommand: command => command.startsWith("/steer") && !!sent.push(command),
    source: { ...source(settled), settle: (id, action) => { settled.push(`${action} ${id}`); return new Promise<void>(resolve => { finish = resolve; }); }, async branches() { return [branch("child:1", "alpha"), branch("child:2", "beta")]; },
    diff: id => new Promise(resolve => waiting.set(id, () => resolve({ patch: `@@ -1 +1 @@\n+changement de ${id}`, truncated: false }))) } });
  mission(ui);
  press("/branches", ENTER);
  await until(() => /alpha[^]*beta/.test(text()));
  press(ENTER);
  await until(() => text().includes("Reading the changes of alpha"));
  // Le curseur change de branche pendant la lecture, et la première réponse arrive après la seconde.
  press(DOWN, ENTER);
  await until(() => waiting.size === 2);
  waiting.get("child:2")!();
  await until(() => text().includes("+changement de child:2"));
  waiting.get("child:1")!();
  await delay(50);
  assert.doesNotMatch(text(), /changement de child:1/);
  // Des Entrée répétés ouvrent et ferment le choix, sans jamais fusionner.
  for (let i = 0; i < 5; i++) { press(ENTER); await delay(20); }
  assert.deepEqual(settled, []);
  await until(() => text().includes("Changes of beta"));
  press(UP, ENTER);
  await until(() => settled.length === 1);
  assert.deepEqual(settled, ["merge child:2"]);
  // La fusion prend du temps : ce que j'écris entre-temps reste dans la saisie, et Entrée l'envoie.
  press("la suite");
  finish();
  await until(() => text().includes("Changes of beta merged"));
  await delay(50);
  press(" du plan", ENTER);
  assert.deepEqual(sent, ["/steer la suite du plan"]);
});

test("un nom de variable ne pilote pas le terminal", async t => {
  const { ui, terminal, text, until, press } = open(t);
  const hostile = "\x1b]52;c;UElFR0U=\x07\x1b[2Jnom";
  ui.showVariables({ variables: [{ name: hostile, type: `dict${hostile}`, preview: "<2 items>" }, { name: hostile, type: "custom object/module/function", preview: "" }], omitted: 0 }, ui.viewed().key);
  await until(() => /nom · dict/.test(text()));
  ui.showVariableValue({ name: hostile, path: [], type: "dict", preview: "", total: 1, omitted: 0, offset: 0, next: null, children: [{ index: 0, label: hostile, type: "str", preview: "x", expandable: false }] }, ui.viewed().key);
  await until(() => /nom · str/.test(text()));
  assert.doesNotMatch(terminal.output, /\x1b\]52;c;UElFR0U=|\x1b\[2Jnom/);
  // Certains terminaux codent les lettres : elles écrivent aussi depuis un panneau.
  press("\x1b[97u");
  await until(() => /│ +a/.test(text()));
});

test("une clé écrite à la suite de /login ne revient pas avec la flèche haut", async t => {
  const { text, until, press } = open(t, { onCommand: () => true });
  for (const command of ["/login anthropic CLE-COLLEE", "/login sk-CLE-COLLEE"]) {
    press("/login anthropic", ENTER, command, ENTER, "\x1b[A");
    await until(() => /│ +\/login anthropic +│/.test(text()));
    assert.doesNotMatch(text(), /CLE-COLLEE/);
    press(DOWN);
    // L'écran se redessine après coup : repartir d'une saisie vide, sinon l'essai suivant lirait l'image de celui-ci.
    await until(() => !text().includes("/login anthropic"));
  }
});

test("l'écran ne montre que les cellules et les données de l'agent", async t => {
  const { ui, text, lines, until, press, emit } = open(t);
  ui.trace({ type: "cell_start", cellId: "boot", phase: "bootstrap", code: "import interne" });
  ui.trace({ type: "cell_end", cellId: "boot", result: { status: "ok" } });
  mission(ui);
  ui.trace({ type: "cell_start", agentId: "child:2", cellId: "boot", phase: "bootstrap", code: "import interne" });
  ui.trace({ type: "cell_start", cellId: "3", code: "# Écrire le test\necrire()" });
  ui.trace({ type: "cell_end", cellId: "3", result: { status: "ok" } });
  press(LAST_CELL);
  await until(() => /› ⠶ 3 Écrire le test/.test(text()));
  assert.match(text(), /1 Rejouer la coupure[^]*2 Lire la séquence/, "les cellules de l'hôte ne laissent pas de trou dans les numéros");
  assert.doesNotMatch(text(), /interne|setup/);
  press(ESCAPE);
  ui.showVariables({ variables: [{ name: "task", type: "custom object/module/function", preview: "<not inspected>" }, { name: "rapport", type: "dict", preview: "<2 items>" }, { name: "bash", type: "custom object/module/function", preview: "<not inspected>" }], omitted: 0 }, ui.viewed().key);
  await until(() => /› rapport · dict/.test(text()));
  assert.match(text(), /Tools, functions and objects/);
  assert.equal(lines().filter(line => /task, bash/.test(line)).length, 1);
  assert.doesNotMatch(text(), /not inspected/);
  press(ESCAPE);
  const usage = { input: 1000, output: 200, cacheRead: 0, cacheWrite: 0, totalTokens: 1200, cost: { input: 0.001, output: 0.001, cacheRead: 0, cacheWrite: 0, total: 0.002 } };
  emit({ type: "message_end", message: { role: "assistant", content: [], stopReason: "stop", usage } });
  ui.finishTurn("Terminé.");
  await until(() => /Turn · 1,200 tokens · ≈ 0\.002 USD · [\d.]+ s/.test(text()));
  assert.doesNotMatch(text(), /uncached|Session ·|for subagents/, "le détail reste dans /context");
});

test("les réglages d'affichage s'appliquent sans quitter la session", async t => {
  const { ui, raw, text, until, press } = open(t, { env: { TERM: "xterm-256color", COLORTERM: "truecolor" } });
  mission(ui);
  await until(() => text().includes("Steer this turn"));
  assert.doesNotMatch(raw().join(""), /\x1b\[48;/, "fond du terminal inconnu : aucun fond posé");
  press("/settings", ENTER);
  await until(() => text().includes("Theme: auto"));
  press(ENTER);
  await until(() => text().includes("Theme: dark"));
  await until(() => /\x1b\[48;2;32;32;30m/.test(raw().join("")));
  press(DOWN, ENTER);
  await until(() => text().includes("Symbols: plain"));
  press(ESCAPE);
  await until(() => !text().includes("Theme: dark"));
  assert.match(text(), /^\+-+/m);
  press("/settings symbols dots", ENTER);
  await until(() => /╭/.test(text()));
  assert.match(text(), /Display · theme dark · symbols dots/);
});

test("le diff d'un worker montre toute ligne changée, même celles qui ressemblent à un en-tête", () => {
  const theme = new ChatTheme({ TERM: "xterm-256color", NO_COLOR: "1" });
  const patch = ["diff --git a/a.sql b/a.sql", "index 1..2 100644", "--- a/a.sql", "+++ b/a.sql", "@@ -1,2 +1,2 @@", "--- ancien commentaire", "+++ compteur", " select 1;",
    "diff --git a/image.png b/image.png", "new file mode 100644", "index 0..3", "Binary files /dev/null and b/image.png differ"].join("\n");
  const rows = diffRows(patch, false, 80, theme).map(row => stripTerminalSequences(row.text).trimEnd());
  assert.deepEqual(rows, ["a.sql", "@@ -1,2 +1,2 @@", "--- ancien commentaire", "+++ compteur", " select 1;", "", "image.png", "new file mode 100644", "Binary files /dev/null and b/image.png differ"]);
});

test("une durée se lit sans calcul", () => {
  assert.deepEqual([400, 59_000, 134_000, 11_100_000, 300_000_000].map(formatElapsed), ["0 s", "59 s", "2 min 14 s", "3 h 05 min", "3 d 11 h"]);
});

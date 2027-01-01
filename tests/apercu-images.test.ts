import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { parseFrame } from "../gui/src/protocol/frames.ts";
import { initialState, reduce } from "../gui/src/store/reducer.ts";
import type { AppState } from "../gui/src/store/state.ts";
import { KEPT_PREVIEW_CHARS } from "../src/engine/cell-images.ts";
import { EngineHub } from "../src/engine/hub.ts";
import type { EnginePeer } from "../src/engine/hub.ts";
import { createModelAccess } from "../src/models.ts";
import { PREVIEW_CHARS, ReplImages } from "../src/repl-images.ts";
import { SessionLog } from "../src/session-log.ts";
import { AgentSession } from "../src/session.ts";

const SECRET = "valeur-secrete-123";
const logo = "assets/octave-logo.png";
/** Image d'un pixel, pour les tests qui en joignent beaucoup. */
const DOT = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
function dotFile(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "octave-apercus-")), path = join(dir, "point.png");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(path, DOT);
  return path;
}

/** Page branchée au vrai hub : ses trames passent par le vrai décodage et le vrai réducteur. */
class Page implements EnginePeer {
  readonly state: AppState = initialState();
  /** Trames d'image reçues, telles quelles. */
  readonly frames: string[] = [];
  /** Nombre d'images reçues avant que la connexion tombe. */
  cutAfter = Infinity;
  /** Une page qui ne lit rien laisse tout dans la file du moteur. */
  reads = true;
  private queued = 0;
  send(json: string) {
    if (this.frames.length >= this.cutAfter) return;
    if (!this.reads) this.queued += json.length;
    const frame = parseFrame(json);
    assert.ok(frame, `trame illisible : ${json.slice(0, 80)}`);
    if (frame.type === "cell_image") this.frames.push(json);
    reduce(this.state, frame);
  }
  close(_code: number, reason: string) { assert.fail(`page fermée : ${reason}`); }
  buffered() { return this.queued; }
  /** Images par cellule, dans l'ordre du fil. */
  images() { return this.state.cellOrder.map(key => this.state.cells[key]!.images?.map(image => image.name) ?? []); }
  sources() { return this.state.cellOrder.flatMap(key => this.state.cells[key]!.images?.map(image => image.src) ?? []); }
}

function setup(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "octave-apercus-"));
  const log = new SessionLog({ root, mode: "chat", model: "openai/gpt-essai", environment: {}, secrets: [SECRET] } as never);
  t.after(() => { try { log.finish("finished"); } finally { rmSync(root, { recursive: true, force: true }); } });
  const hub = new EngineHub({ closed: false, interrupt() {}, runTurn: async () => "" } as never, log);
  return { root, log, hub, journal: () => readFileSync(log.path, "utf8") };
}

/** Hub dont les aperçus sont remis à la main, pour une cellule déjà au journal. */
function handmade(t: TestContext) {
  const engine = setup(t), images = new ReplImages();
  engine.hub.onAgent({ subscribe: () => () => {} } as never, "main", { images });
  const trace = (event: object) => { engine.log.onTrace(event as never); engine.hub.onTrace(event as never); };
  return { ...engine,
    cell: (cellId: string) => trace({ type: "cell_start", agentId: "main", cellId, toolCallId: `outil-${cellId}`, code: "1" }),
    show: (cell: string, name: string, data = "AAAA") => images.onPreview!({ cell, name, mimeType: "image/png", data }),
  };
}

async function until(ready: () => boolean) {
  for (const limit = Date.now() + 20_000; !ready();) {
    assert.ok(Date.now() < limit, "délai dépassé");
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

test("une image jointe par repl.image se voit sur sa cellule, en petit, sans entrer au journal ni dans les traces", async t => {
  const { root, log, hub, journal } = setup(t);
  const capture = join(root, `capture-${SECRET}.png`);
  copyFileSync(logo, capture);
  const sent: string[] = [], traces: unknown[] = [], outputs: string[] = [];
  let calls = 0;
  const stream: StreamFn = (model, context) => {
    sent.push(...context.messages.flatMap(m => m.role === "toolResult" ? m.content.flatMap(p => p.type === "image" ? [p.data] : []) : []));
    outputs.push(...context.messages.flatMap(m => m.role === "toolResult" ? m.content.flatMap(p => p.type === "text" ? [p.text] : []) : []));
    const code = [`print("rien à voir")`, `(await repl.image(${JSON.stringify(capture)})).width`][calls++];
    const message: AssistantMessage = { role: "assistant", api: model.api, model: model.id, provider: model.provider, timestamp: Date.now(),
      content: code ? [{ type: "toolCall", id: `c${calls}`, name: "python_repl", arguments: { code } }] : [{ type: "text", text: "fini" }], stopReason: code ? "toolUse" : "stop",
      usage: { input: 1, output: 1, totalTokens: 2, cacheRead: 0, cacheWrite: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
    const events = createAssistantMessageEventStream();
    events.push({ type: "done", message, reason: code ? "toolUse" : "stop" });
    events.end();
    return events;
  };
  const page = new Page();
  hub.attach(page);
  // Le même branchement que `src/cli.ts`.
  const session = await AgentSession.start({ ...createModelAccess({ OPENAI_API_KEY: "test" }), stream }, "openai/gpt-6.3-astra", undefined, { cwd: root,
    onTrace: event => { traces.push(event); log.onTrace(event); hub.onTrace(event); },
    onAgent: (agent, agentId, runtime) => { log.onAgent(agent, agentId); hub.onAgent(agent, agentId, runtime); } });
  t.after(() => session.close());
  await session.run("regarde la capture");
  await until(() => page.frames.length === 1);

  const shown = page.images().filter(names => names.length);
  assert.deepEqual(shown, [["capture-[REDACTED].png"]], "une seule cellule porte l'image, sous le nom masqué de son fichier");
  const pixels = page.sources()[0]!.replace(/^data:image\/(png|jpeg);base64,/, "");
  assert.ok(pixels.length < PREVIEW_CHARS, `aperçu de ${pixels.length} caractères`);
  assert.equal(sent.length, 1, "le modèle reçoit son image une seule fois");
  assert.ok(sent[0]!.length > pixels.length, "le modèle garde l'image entière, pas l'aperçu");
  assert.match(outputs.join("\n"), /1312/, "Python reçoit toujours les dimensions");
  const probe = pixels.slice(0, 60);
  assert.ok(!journal().includes(probe) && !journal().includes(sent[0]!.slice(0, 60)), "aucun pixel au journal");
  assert.ok(!JSON.stringify(traces).includes(probe), "aucun pixel dans les traces");
  assert.ok(!page.frames[0]!.includes(root), "l'image porte le nom du fichier, pas son dossier");

  const reloaded = new Page();
  hub.attach(reloaded);
  assert.deepEqual(reloaded.sources(), page.sources(), "l'image revient après un rechargement");
});

test("sans interface, aucun aperçu n'est préparé", async () => {
  const images = new ReplImages(), seen: string[] = [];
  images.enabled = true;
  const size = await images.add(logo, "cell-1", new AbortController().signal);
  assert.deepEqual(size, { width: 1312, height: 1199, originalWidth: 1312, originalHeight: 1199 });
  // Les aperçus gardent leur ordre : celui de la première image, s'il existait, arriverait avant le second.
  images.onPreview = ({ cell }) => { seen.push(cell); };
  await images.add(logo, "cell-2", new AbortController().signal);
  await until(() => seen.length > 0);
  assert.deepEqual(seen, ["cell-2"]);
});

test("les images du modèle passent avant les aperçus", async t => {
  const images = new ReplImages(), order: string[] = [], dot = dotFile(t);
  images.enabled = true;
  images.onPreview = ({ cell }) => { order.push(`aperçu ${cell}`); };
  for (const cell of ["1", "2", "3"]) { await images.add(dot, cell, new AbortController().signal); order.push("image"); }
  await until(() => order.length === 6);
  assert.deepEqual(order, ["image", "image", "image", "aperçu 1", "aperçu 2", "aperçu 3"]);
});

test("des images jointes sans répit retardent les aperçus sans les empêcher, et seuls les derniers restent en attente", async t => {
  const images = new ReplImages(), seen: number[] = [], dot = dotFile(t);
  let added = 0, before = 0;
  const add = async () => {
    await images.add(dot, `${++added}`, new AbortController().signal);
    images.clear();
  };
  images.enabled = true;
  images.onPreview = ({ cell }) => { seen.push(Number(cell)); before ||= added; };
  // Borné par le nombre d'images, pas par l'heure : une machine lente fait le même essai.
  while ((!seen.length || added < 60) && added < 400) await add();
  assert.ok(before, "un aperçu passe même si les images n'arrêtent pas");
  // Chaque aperçu en attente retient son image entière : au-delà de 32, les plus anciens sont abandonnés.
  const last = added, drawn = seen.length;
  await until(() => seen.at(-1) === last);
  assert.ok(seen.length <= drawn + 33, `${seen.length} aperçus, dont ${drawn} pendant les ajouts`);
  assert.ok(seen.length < last, "les plus anciens sont abandonnés");
  assert.deepEqual(seen, seen.toSorted((a, b) => a - b));
});

test("un aperçu qui échoue ne fait pas échouer repl.image, et les aperçus gardent l'ordre des images", async t => {
  const images = new ReplImages(), seen: string[] = [];
  images.enabled = true;
  images.onPreview = ({ name }) => { seen.push(name); throw new Error("interface en panne"); };
  const dir = mkdtempSync(join(tmpdir(), "octave-apercus-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const name of ["a.png", "b.png"]) copyFileSync(logo, join(dir, name));
  for (const name of ["a.png", "b.png"]) await images.add(join(dir, name), "cell-1", new AbortController().signal);
  await until(() => seen.length === 2);
  assert.deepEqual(seen, ["a.png", "b.png"]);
  writeFileSync(join(dir, "c.png"), "pas une image");
  await assert.rejects(images.add(join(dir, "c.png"), "cell-1", new AbortController().signal), /Unrecognized image format/);
  assert.equal(seen.length, 2, "une image refusée n'a pas d'aperçu");
});

test("une coupure ne double ni ne perd une image, qu'elle soit vue avant ou prête pendant", t => {
  const { hub, cell, show } = handmade(t), page = new Page();
  hub.attach(page);
  cell("cell-1"); show("cell-1", "a.png");
  hub.detach(page);
  show("cell-1", "b.png");
  cell("cell-2"); show("cell-2", "c.png");
  hub.attach(page, page.state.lastSeq);
  assert.deepEqual(page.images(), [["a.png", "b.png"], ["c.png"]]);
});

test("une connexion qui tombe pendant que les images reviennent n'en perd aucune et n'en renvoie pas", t => {
  const { hub, cell, show } = handmade(t), names = ["a.png", "b.png", "c.png"];
  for (const [index, name] of names.entries()) { cell(`cell-${index}`); show(`cell-${index}`, name); }
  cell("cell-fin");
  for (const received of [0, 1, 2, 3]) {
    const page = new Page();
    page.cutAfter = received;
    hub.attach(page);
    hub.detach(page);
    page.cutAfter = Infinity;
    hub.attach(page, page.state.lastSeq);
    assert.deepEqual(page.images(), [["a.png"], ["b.png"], ["c.png"], []], `coupure après ${received} image(s)`);
    // Une connexion instable ne recharge pas des mégaoctets à chaque retour : au plus la dernière image, dont la réception est incertaine.
    assert.ok(page.frames.length <= names.length + 1, `${page.frames.length} trames`);
  }
});

test("ni une relecture pleine d'images ni une cellule qui en joint quatre ne ferment une page lente", t => {
  const { hub, cell, show } = handmade(t), data = "A".repeat(PREVIEW_CHARS), page = new Page();
  cell("cell-1");
  for (let sent = 0; sent < KEPT_PREVIEW_CHARS; sent += data.length) show("cell-1", "ancienne.png", data);
  page.reads = false;
  hub.attach(page);
  cell("cell-2");
  for (const name of ["1", "2", "3", "4"]) show("cell-2", name, data);
  cell("cell-3");
  assert.equal(page.images().length, 3);
  assert.deepEqual(page.images()[1], ["1", "2", "3", "4"]);
});

test("le moteur ne garde que les derniers aperçus, et un aperçu sans cellule connue est ignoré", t => {
  const { hub, cell, show } = handmade(t), data = "A".repeat(KEPT_PREVIEW_CHARS / 4);
  cell("cell-1");
  for (const name of ["1", "2", "3", "4", "5", "6"]) show("cell-1", name, data);
  show("cell-inconnue", "x");
  const page = new Page();
  hub.attach(page);
  assert.deepEqual(page.images(), [["4", "5", "6"]]);
});

test("la page refuse un aperçu qui n'est pas une image connue", () => {
  const frame = { type: "cell_image", agentId: "main", cellId: "cell-1", id: 1, name: "a.svg", mimeType: "image/svg+xml", data: "AAAA" };
  assert.equal(parseFrame(JSON.stringify(frame)), undefined);
  assert.equal(parseFrame(JSON.stringify({ ...frame, mimeType: "image/png" }))?.type, "cell_image");
});

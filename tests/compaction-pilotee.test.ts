import "./fixtures/terminal.ts";
import { summaryInput } from "./fixtures/pi-summary.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import type { TestContext } from "node:test";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { contentText, createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { stripTerminalSequences } from "@earendil-works/pi-tui";
import type { Terminal } from "@earendil-works/pi-tui";
import { runChat } from "../src/chat.ts";
import { ChatUI } from "../src/chat-ui.ts";
import { interactiveCompaction, parseSubagentsArgs } from "../src/cli-options.ts";
import { contextSize, messageGroups } from "../src/compaction/context.ts";
import type { SourceRef } from "../src/compaction/archive.ts";
import { runEngineTui } from "../src/engine/tui-client.ts";
import type { EngineMessage } from "../src/engine/protocol.ts";
import { createModelAccess } from "../src/models.ts";
import type { ReplObserver } from "../src/repl-tool.ts";
import { AgentSession } from "../src/session.ts";
import { inspectSession, SessionLog } from "../src/session-log.ts";
import type { SessionEvent } from "../src/session-log.ts";
import { loadResume, resumeCompaction } from "../src/session-resume.ts";
import type { ResumeBase } from "../src/session-resume.ts";

const catalog = createModelAccess({ OPENAI_API_KEY: "test-local", OPENCODE_GO_API_KEY: "test-local" });
const selector = "openai/gpt-4.1-mini";
const smaller = "opencode-go/deepseek-v4.1-flash";
const limits = { timeout: 15_000 };
const window = 12_000;
const longCell = "print('ENTRÉE-ANCIENNE-' + 'x'*14000)";
const isSummary = (options: Parameters<StreamFn>[2]) => options?.sessionId?.endsWith(":compaction");

function reply(model: Parameters<StreamFn>[0], text: string, tokens = 100, stopReason: "stop" | "length" = "stop") {
  return respond(model, [{ type: "text", text }], tokens, stopReason);
}
function cell(model: Parameters<StreamFn>[0], id: string, code: string, tokens = 100) {
  return respond(model, [{ type: "toolCall", id, name: "python_repl", arguments: { code } }], tokens, "toolUse");
}
function respond(model: Parameters<StreamFn>[0], content: AssistantMessage["content"], tokens: number, stopReason: "stop" | "toolUse" | "length") {
  const part = Math.floor(tokens / 4);
  const message: AssistantMessage = { role: "assistant", content, api: model.api, provider: model.provider, model: model.id, stopReason, timestamp: Date.now(),
    usage: { input: part, cacheRead: part, cacheWrite: part, output: tokens - 3 * part, totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
  const events = createAssistantMessageEventStream();
  events.push({ type: "done", message, reason: stopReason });
  events.end();
  return events;
}

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "harness-compaction-pilotee-"));
  const env = { ...process.env, HARNESS_SESSION_LOG_DIR: root, HARNESS_AUTH_DIR: join(root, "auth"), PI_MODEL: selector,
    OPENAI_API_KEY: "", OPENCODE_GO_API_KEY: "", OPENCODE_API_KEY: "", OCTAVE_CONTEXT_WINDOW: String(window),
    OCTAVE_COMPACTION_INVITE: "60", OCTAVE_COMPACTION_NET: "85" };
  const closes: (() => Promise<void>)[] = [];
  t.after(async () => {
    try { for (const close of closes) await close(); }
    finally { rmSync(root, { recursive: true, force: true }); }
  });
  async function start(stream: StreamFn, options: { resume?: ResumeBase; trace?: ReplObserver; ui?: ChatUI; secrets?: string[] } = {}) {
    const log = new SessionLog({ root, model: selector, mode: "chat", resumedFrom: options.resume?.transcript.sessionId, environment: {}, secrets: options.secrets });
    let session: AgentSession | undefined;
    const close = async () => { try { await session?.close(); } finally { log.finish("finished"); } };
    closes.push(close);
    const compaction = interactiveCompaction(true, log.directory, "on", { OCTAVE_CONTEXT_WINDOW: String(window) })!;
    const simulated: StreamFn = (...args) => {
      try { return stream(...args); }
      catch (error) { t.diagnostic(String((error as Error).stack)); throw error; }
    };
    const access = { ...catalog, stream: simulated, resolve: (name: string) => ({ ...catalog.resolve(name), contextWindow: name === smaller ? 8500 : window }) };
    const current = session = await AgentSession.start(access, selector, undefined, { compaction: { ...compaction, keepRecentTokens: 150 },
      resume: options.resume, resumeSave: { directory: log.directory, sessionId: log.identity.sessionId },
      replDisplayChars: 32768, resourceDiscovery: "none", secrets: options.secrets,
      onAgent(agent, id, runtime) { log.onAgent(agent, id); options.ui?.attach(agent, id, runtime); },
      onTrace(event) { log.onTrace(event); options.ui?.trace(event); options.trace?.(event); } });
    const journal = () => readFileSync(log.path, "utf8");
    const events = (): SessionEvent[] => journal().trim().split("\n").map(line => JSON.parse(line));
    return { session: current, log, access, close, journal, events };
  }
  function cli(args: string[]) {
    return spawnSync(process.execPath, [resolve("src/cli.ts"), ...args], { input: "/compact\n/exit\n", encoding: "utf8", env, timeout: 8000 });
  }
  return { root, env, start, cli, load: (id: string) => loadResume(root, process.cwd(), id) };
}

test("la jauge suit l'usage réel du dernier appel", limits, async t => {
  const f = fixture(t);
  let calls = 0;
  let session: AgentSession;
  const h = await f.start((model, _context, options) => {
    if (isSummary(options)) return reply(model, "Synthèse pour la jauge.");
    const service = session.compaction!, messages = session.agent.state.messages;
    if (++calls === 1) return cell(model, "long", longCell, 1300);
    if (calls === 2) {
      const expected = 1300 + contextSize(messages.slice(-1)).estimatedTokens;
      assert.deepEqual(service.occupation(), { tokens: expected, window, percent: Math.round(expected / window * 100), source: "usage" });
      assert.equal(service.status().tokens, expected);
      return cell(model, "demande", "assert (await compaction.status())['source'] == 'usage'\nawait compaction.compact()", 2500);
    }
    const estimate = contextSize(service.resumeMessages(messages)).estimatedTokens;
    assert.equal(service.occupation().source, "estimate");
    assert.equal(service.occupation().tokens, estimate);
    return reply(model, "Jauge vérifiée", 0);
  });
  session = h.session;
  assert.equal(await session.runTurn("Mesure le contexte."), "Jauge vérifiée");
  const gauges = h.events().filter(event => event.type === "context_gauge");
  assert.deepEqual(gauges.map(event => event.data.source), ["usage", "usage", "estimate"]);
  assert.deepEqual(gauges.slice(0, 2).map(event => event.data.tokens), [1300, 2500]);
});

test("la carte d'occupation apparaît au-delà du seuil d'invitation", limits, async t => {
  const f = fixture(t);
  let main = 0, worker = 0, principalId: string | undefined;
  const h = await f.start((model, context, options) => {
    principalId ??= options?.sessionId;
    const text = JSON.stringify(context.messages);
    if (options?.sessionId !== principalId) {
      assert.doesNotMatch(text, /\[Context\]/);
      return ++worker === 1 ? cell(model, "courrier", "await team.send('main', 'Message du worker')", 10_400) : reply(model, "Envoyé.");
    }
    if (++main === 1) {
      assert.doesNotMatch(text, /\[Context\]/);
      return cell(model, "equipe", "await task.run('Envoie un message', name='courrier', team_brief='Une équipe de test')", 7500);
    }
    if (main === 3) {
      assert.doesNotMatch(text, /\[Context\]|\[Team inbox\]/);
      return reply(model, "Carte vue");
    }
    assert.equal((text.match(/\[Context\]/g) ?? []).length, 1);
    assert.equal((text.match(/\[Team inbox\]/g) ?? []).length, 1);
    assert.match(JSON.stringify(context.messages.at(-1)), /\[Context\] \d+% of 12,000 tokens \([0-9,]+\)\. Automatic compaction at 85%.*await compaction\.compact/);
    return cell(model, "lu", "await team.messages(unread=True)", 100);
  });
  // La troisième requête suit la baisse d’occupation et la lecture du message.
  assert.equal(await h.session.runTurn("Travaille en équipe."), "Carte vue");
  assert.equal(h.events().filter(event => event.type === "context_notice").length, 1);
  assert.ok(h.session.compaction!.archive.list().every(row => !["model_input", "model_payload", "runtime_event"].includes(row.kind)));
  assert.doesNotMatch(JSON.stringify(h.session.agent.state.messages.filter(message => message.role !== "system")), /\[Context\]|\[Team inbox\]/);
  assert.doesNotMatch(h.journal(), /\[Context\]|Compact when appropriate/);
});

test("l'agent compacte avec une consigne", limits, async t => {
  const f = fixture(t);
  const secret = "sésame-déclaré-secret";
  const instruction = "Garde les chemins";
  let calls = 0, summaries = 0;
  const h = await f.start((model, context, options) => {
    if (isSummary(options)) {
      summaries++;
      assert.equal(summaryInput(context).agentInstructions, `${instruction} [credential removed]`);
      assert.doesNotMatch(JSON.stringify(context), /\[Context\]|PREMIÈRE-CONSIGNE|sésame-déclaré-secret/);
      return reply(model, "Passation unique et confidentielle.");
    }
    if (++calls === 1) return cell(model, "initial", "raccourci = compaction.compact\n" + longCell, 2500);
    if (calls === 2) return cell(model, "instructions", [
      "await raccourci('PREMIÈRE-CONSIGNE')",
      "try:",
      "    await raccourci('🧪'*2001)",
      "except ValueError:",
      "    pass",
      "else:",
      "    raise AssertionError('consigne trop longue acceptée')",
      `await raccourci('${instruction} ${secret}')`,
    ].join("\n"), 10_400);
    assert.match(JSON.stringify(context.messages), /Passation unique/);
    return reply(model, "Terminé");
  }, { secrets: [secret] });
  await assert.rejects(h.session.compaction!.handle({ type: "compaction.compact", instructions: "a".repeat(2001) }), /2,000 characters/);
  assert.equal(await h.session.runTurn("Garde l’essentiel."), "Terminé");
  assert.equal(summaries, 1);
  const finished = h.events().find(event => event.type === "compaction_finished")?.data;
  assert.equal(finished?.trigger, "agent");
  assert.equal(finished?.instructions, true);
  assert.equal((finished?.before as { source: string }).source, "usage");
  assert.equal((finished?.after as { source: string }).source, "estimate");
  assert.ok((finished?.before as { tokens: number }).tokens > (finished?.after as { tokens: number }).tokens);
  const archived = h.session.compaction!.archive.read(h.session.compaction!.status().current!).payload as { agentInstructions: string };
  assert.equal(archived.agentInstructions, `${instruction} [credential removed]`);
  assert.doesNotMatch(h.journal(), /Garde les chemins|PREMIÈRE-CONSIGNE|sésame-déclaré-secret|Passation unique et confidentielle/);
});

test("le filet compacte automatiquement", limits, async t => {
  const f = fixture(t);
  let calls = 0, summaries = 0;
  const h = await f.start((model, context, options) => {
    if (isSummary(options)) {
      summaries++;
      return reply(model, `Passation ${summaries}`, 150, summaries === 3 ? "length" : "stop");
    }
    switch (++calls) {
      case 1: return cell(model, "ancien", longCell, 5500);
      case 2:
        assert.match(JSON.stringify(context.messages), /\[Context\]/);
        return cell(model, "initiative", "await compaction.compact('Garde les faits')", 10400);
      case 3: return cell(model, "nouveau", longCell, 5500);
      case 4: return cell(model, "filet", "print('frontière')", 10_200);
      case 5:
        assert.match(JSON.stringify(context.messages), /Passation 2/);
        return cell(model, "suite", longCell, 5500);
      case 6: return cell(model, "refus", "print('frontière suivante')", 10_300);
      case 7: case 8: case 9:
        assert.equal(summaries, 3);
        return cell(model, `délai-${calls}`, "print('attente')", 10_300);
      case 10:
        assert.equal(summaries, 4);
        return reply(model, "Suite terminée");
      default: assert.fail("Appel inattendu");
    }
  });
  assert.equal(await h.session.runTurn("Enchaîne les étapes."), "Suite terminée");
  assert.deepEqual(h.events().filter(event => ["context_notice", "compaction_finished", "compaction_refused"].includes(event.type))
    .filter(event => event.type !== "context_notice" || Number(event.data.percent) < 85)
    .map(event => event.data.trigger ?? "carte"), ["carte", "agent", "carte", "net", "carte", "net", "net"]);
  const refused = h.events().filter(event => event.type === "compaction_refused");
  assert.equal(refused.length, 1);
  assert.equal(refused[0]?.data.trigger, "net");

  const lowered = await f.start((model, context, options) => {
    if (isSummary(options)) return reply(model, "Passation dans la petite fenêtre.");
    if (model.contextWindow === window) return reply(model, "Tour terminé " + "x".repeat(14_000), 8000);
    assert.match(JSON.stringify(context.messages), /Passation dans la petite fenêtre/);
    return reply(model, "Tour repris");
  });
  await lowered.session.runTurn("Premier tour.");
  assert.ok(lowered.session.compaction!.occupation().tokens < lowered.session.compaction!.ceiling);
  lowered.session.configure({ model: smaller });
  assert.ok(lowered.session.compaction!.occupation().tokens >= lowered.session.compaction!.ceiling);
  assert.equal(await lowered.session.runTurn("Autre tour."), "Tour repris");
  assert.equal(lowered.events().find(event => event.type === "compaction_finished")?.data.trigger, "net");
});

test("le chat et le moteur activent la compaction par défaut", limits, async t => {
  const f = fixture(t);
  const enabled = f.cli(["--chat"]);
  assert.equal(enabled.status, 0, enabled.stderr);
  assert.match(enabled.stdout, /Compaction requested/);
  const [id] = readdirSync(f.root).filter(entry => entry !== "auth");
  const archive = join(f.root, id!, "compaction");
  assert.equal(statSync(archive).mode & 0o777, 0o700);
  assert.equal(statSync(join(archive, "records")).mode & 0o777, 0o700);
  assert.match(f.cli(["--chat", "--compaction", "off"]).stdout, /Compaction disabled/);
  assert.match(f.cli(["--chat", "--compaction", "invalide"]).stderr, /--compaction on\|off/);
  const parsed = parseSubagentsArgs(["--serve", "--port", "0"]);
  assert.ok(interactiveCompaction(parsed.args[0] === "--serve", f.root, resumeCompaction(undefined, parsed.compaction), f.env));
  assert.equal(interactiveCompaction(false, f.root, "on", f.env), undefined);
  assert.throws(() => interactiveCompaction(true, f.root, "on", { OCTAVE_COMPACTION_INVITE: "85" }), /below the automatic threshold/);
  assert.throws(() => interactiveCompaction(true, f.root, "on", { OCTAVE_COMPACTION_NET: "84.5" }), /OCTAVE_COMPACTION_NET must be a positive integer/);

  let calls = 0;
  const h = await f.start((model, context, options) => {
    if (isSummary(options)) {
      const input = summaryInput(context);
      assert.equal(input.agentInstructions, "garde les chemins utiles");
      const second = input.conversation.flat();
      assert.ok(second.some((row: { role: string; content: string }) => row.role === "user" && JSON.stringify(row).includes("Deuxième demande")));
      assert.ok(second.some((row: { role: string; content: string }) => row.role === "assistant" && JSON.stringify(row).includes("Réponse entière du deuxième tour")));
      return reply(model, "Synthèse des deux premiers tours.");
    }
    switch (++calls) {
      case 1: return reply(model, "Première réponse");
      case 2: return reply(model, "Réponse entière du deuxième tour " + "x".repeat(14_000), 5000);
      case 3:
        assert.equal(`${model.provider}/${model.id}`, smaller);
        const text = JSON.stringify(context.messages);
        assert.match(text, /Première demande.*Synthèse des deux premiers tours.*Troisième demande/);
        assert.doesNotMatch(text, /Deuxième demande|Réponse entière du deuxième tour/);
        return reply(model, "Troisième réponse");
      default: assert.fail("Appel inattendu");
    }
  });
  const commands = ["Première demande", "Deuxième demande", `/model ${smaller}`, "/effort low", "/compact garde les chemins utiles", "Troisième demande", "/exit"];
  const output = new PassThrough();
  let text = "";
  output.on("data", data => { text += String(data); });
  await runChat(h.session, { input: Readable.from(commands.map(line => line + "\n")), output, diagnostics: output,
    onInterrupt() {}, signal: new AbortController().signal, modelAccess: h.access });
  assert.match(text, /Model: opencode-go.*Compaction requested.*Troisième réponse/s);
  assert.equal(h.session.compaction!.options.contextWindow, 8500);
  assert.equal(h.session.compaction!.ceiling, 7225);
  assert.equal(h.events().find(event => event.type === "compaction_finished")?.data.trigger, "user");
  assert.doesNotMatch(h.journal(), /garde les chemins utiles|Synthèse des deux premiers tours/);
});

test("un fork part de l'historique compacté", limits, async t => {
  const f = fixture(t);
  let main = 0;
  const branches = new Map<string, number>();
  const h = await f.start((model, context, options) => {
    if (isSummary(options)) return reply(model, "Synthèse disponible pour les branches.");
    assert.equal(options?.sessionId, h.session.agent.sessionId);
    const text = JSON.stringify(context.messages);
    const user = context.messages.findLast(message => message.role === "user");
    const mission = user && contentText(user.content, "");
    if (mission === "branche ancienne" || mission === "branche récente" || mission === "branche du checkpoint") {
      const count = (branches.get(mission) ?? 0) + 1;
      branches.set(mission, count);
      assert.match(text, /Only the main agent can read the archive references/);
      if (mission === "branche ancienne") assert.doesNotMatch(text, /Synthèse disponible pour les branches/);
      else {
        assert.match(text, /Synthèse disponible pour les branches/);
        assert.doesNotMatch(text, /ENTRÉE-ANCIENNE-/);
        assert.match(text, /POINT-RÉCENT/);
      }
      assert.ok(messageGroups(context.messages, () => ({ id: "test", digest: "" })).every(group => group.closed));
      if (count === 1) return cell(model, `vérifie-${mission}`, [
        "assert valeur == 42",
        "try:",
        "    assert 'compaction' not in globals()",
        "    from harness_compaction import compaction",
        "    await compaction.status()",
        "except Exception as e:",
        "    assert 'Compaction disabled' in str(e), e",
        "else:",
        "    raise AssertionError('service accessible')",
        "print('BRANCHE OK')",
      ].join("\n"));
      assert.match(text, /BRANCHE OK/);
      return reply(model, "Branche réussie");
    }
    if (++main === 1) return cell(model, "gros", `valeur = 42\nancien = await task.checkpoint('ancien')\n${longCell}`);
    if (main === 2) return cell(model, "recent", "await compaction.compact()\nprint('POINT-RÉCENT')");
    if (main === 3) return cell(model, "fork", [
      "recent = await task.checkpoint('recent')",
      "for mission, point in [('branche ancienne', ancien), ('branche récente', None), ('branche du checkpoint', recent)]:",
      "    remise = await task.wait(await task.fork(mission, at=point))",
      "    print(remise.answer_text)",
    ].join("\n"));
    assert.match(text, /Branche réussie/);
    return reply(model, "Branches terminées");
  });
  assert.equal(await h.session.runTurn("Crée trois branches."), "Branches terminées");
  assert.deepEqual([...branches.values()], [2, 2, 2]);
  const gauges = h.events().filter(event => event.type === "context_gauge").map(event => event.agentId);
  assert.deepEqual([...new Set(gauges)], ["main", "child:1", "child:2", "child:3"], "chaque branche tient sa propre jauge");
});

test("un fork et une reprise partent de la dernière mesure, sans synthèse inutile", limits, async t => {
  const f = fixture(t);
  const order: string[] = [];
  let main = 0;
  const h = await f.start((model, context, options) => {
    if (isSummary(options)) { order.push("synthèse"); return reply(model, "Synthèse inutile."); }
    const user = context.messages.findLast(message => message.role === "user");
    if (user && contentText(user.content, "") === "mission mesurée") { order.push("branche"); return reply(model, "Branche finie", 5100); }
    order.push("principal");
    // Le fournisseur compte 5 000 jetons là où l'estimation en voit plus que le filet.
    if (++main === 1) return cell(model, "gros", "print('x'*32000)", 1300);
    if (main === 2) return cell(model, "fork", "print((await task.wait(await task.fork('mission mesurée'))).answer_text)", 5000);
    return reply(model, "Terminé", 5200);
  });
  assert.equal(await h.session.runTurn("Mesure puis délègue."), "Terminé");
  assert.ok(contextSize(h.session.agent.state.messages).estimatedTokens > h.session.compaction!.ceiling);
  assert.deepEqual(order, ["principal", "principal", "branche", "principal"]);
  await h.close();

  order.length = 0;
  const next = await f.start((model, _context, options) => {
    order.push(isSummary(options) ? "synthèse" : "principal");
    return reply(model, isSummary(options) ? "Synthèse demandée." : "Repris", 5300);
  }, { resume: await f.load(h.log.identity.sessionId) });
  assert.deepEqual([next.session.compaction!.occupation().source, next.session.compaction!.occupation().tokens], ["usage", 5200]);
  assert.equal(await next.session.runTurn("Continue."), "Repris");
  assert.deepEqual(order, ["principal"]);
  // Une vue déjà résumée ne dit pas si la dernière mesure précède la synthèse : elle reste estimée.
  next.session.compaction!.request("user");
  await next.session.runTurn("Encore.");
  assert.deepEqual(order, ["principal", "synthèse", "principal"]);
  await next.close();
  const compacted = await f.start(model => reply(model, "Prêt"), { resume: await f.load(next.log.identity.sessionId) });
  assert.equal(compacted.session.compaction!.occupation().source, "estimate");
});

test("la reprise retrouve l'archive des synthèses", limits, async t => {
  const f = fixture(t);
  let calls = 0;
  let citation: SourceRef | undefined;
  const old = await f.start((model, context, options) => {
    if (isSummary(options)) {
      citation = summaryInput(context).conversation.flat().find((row: { role: string }) => row.role === "toolResult").ref;
      return reply(model, `Synthèse à la fermeture. Source ${JSON.stringify(citation)}`);
    }
    if (++calls === 1) return cell(model, "source", longCell);
    if (calls === 2) return cell(model, "compact", "await compaction.compact()");
    return reply(model, "Session à fermer");
  });
  await old.session.runTurn("Archive le détail.");
  const oldId = old.log.identity.sessionId, status = old.session.compaction!.status();
  const savedPrompt = old.session.agent.state.systemPrompt;
  assert.ok(status.current && citation);
  await old.close();
  const base = await f.load(oldId);
  assert.equal(base.transcript.compaction, "on");
  const resumed = f.cli(["--chat", "--resume", oldId]);
  assert.equal(resumed.status, 0, resumed.stderr);
  assert.match(resumed.stdout, /Compaction requested/);
  const contradicted = f.cli(["--chat", "--resume", oldId, "--compaction", "off"]);
  assert.equal(contradicted.status, 1, contradicted.stderr);
  assert.match(contradicted.stderr, /saved setting is --compaction on/);
  assert.equal(resumeCompaction({ ...base.transcript, compaction: undefined }), "off");
  calls = 0;
  const next = await f.start((model, context, options) => {
    if (isSummary(options)) {
      assert.match(summaryInput(context).previousSummary, /Synthèse à la fermeture/);
      return reply(model, "Nouvelle synthèse après la reprise.");
    }
    if (++calls === 1) {
      assert.match(JSON.stringify(context.messages), /Synthèse à la fermeture/);
      return cell(model, "relecture", `données = await compaction.read_json(${JSON.stringify(citation)})\nassert 'ENTRÉE-ANCIENNE-' + 'x'*14000 in données['message']['content'][0]['text']\nawait compaction.compact()\nprint('ARCHIVE OK')`);
    }
    assert.match(JSON.stringify(context.messages), /ARCHIVE OK/);
    assert.match(JSON.stringify(context.messages), /Nouvelle synthèse après la reprise/);
    return reply(model, "Reprise et synthèse réussies");
  }, { resume: base });
  assert.equal(next.session.agent.state.systemPrompt, savedPrompt);
  assert.equal(await next.session.runTurn("Relis la source puis compacte."), "Reprise et synthèse réussies");
  await next.close();
  const recent = await f.load(next.log.identity.sessionId);
  const chain = await f.start(model => reply(model, "Prêt"), { resume: recent });
  const oldSummary = await chain.session.compaction!.handle({ type: "compaction.read", ref: status.current });
  assert.match(JSON.stringify(oldSummary), /Synthèse à la fermeture/);
  await assert.rejects(chain.session.compaction!.handle({ type: "compaction.read", ref: { ...citation, digest: "0".repeat(64) } }), /Source digest mismatch/);
  assert.ok(!JSON.stringify(await chain.session.compaction!.handle({ type: "compaction.sources" })).includes(status.current.id));
  await chain.close();

  chmodSync(join(old.log.directory, "compaction"), 0o755);
  let note = "";
  const output = new PassThrough();
  output.on("data", data => { note += String(data); });
  const ui = new ChatUI({ terminal: false, output, onInterrupt() {} });
  const invalid = await f.start((model, context) => {
    assert.match(JSON.stringify(context.messages), /previous compaction archive unavailable/);
    return reply(model, "Reprise maintenue");
  }, { resume: recent, trace(event) { if (event.type === "session_resumed") ui.showResume(event); } });
  assert.equal(invalid.events().find(event => event.type === "session_resumed")?.data.compactionArchive, "previous compaction archive unavailable");
  assert.match(note, /previous compaction archive unavailable/);
  await assert.rejects(invalid.session.compaction!.handle({ type: "compaction.read", ref: citation }), /previous compaction archive unavailable/);
  assert.equal(await invalid.session.runTurn("Continue la conversation."), "Reprise maintenue");
});

class Screen implements Terminal {
  columns = 130;
  rows = 50;
  kittyProtocolActive = false;
  output = "";
  start() {}
  stop() {}
  async drainInput() {}
  write(data: string) { this.output += stripTerminalSequences(data); }
  moveBy() {} hideCursor() {} showCursor() {} clearLine() {} clearFromCursor() {} clearScreen() {} setTitle() {} setProgress() {} setProgramStatus() {}
}

test("la TUI montre l'occupation du principal", limits, async t => {
  const f = fixture(t);
  const screen = new Screen(), output = new PassThrough();
  const ui = new ChatUI({ terminal: true, terminalAdapter: screen, output, onInterrupt() {} });
  t.after(() => ui.close());
  let calls = 0;
  const h = await f.start((model, _context, options) => {
    if (isSummary(options)) return reply(model, "Passation pour l’interface.");
    if (++calls === 1) return cell(model, "détail", longCell);
    if (calls === 2) return cell(model, "compact", "await compaction.compact()", 7680);
    return reply(model, "Occupation affichée", 7680);
  }, { ui });
  ui.start(selector);
  await h.session.runTurn("Affiche l’occupation.");
  const waitForScreen = async (target: Screen) => {
    const deadline = performance.now() + 2000;
    while ((!/ 64% ─╯/.test(target.output) || !/Compaction · agent/.test(target.output)) && performance.now() < deadline) await delay(10);
    assert.match(target.output, / 64% ─╯/);
    assert.match(target.output, /Compaction · agent · \d+% → \d+%/);
  };
  await waitForScreen(screen);
  assert.ok(!ui.cells.list().some(c => c.code.includes("import harness_python_state")));
  h.log.onTrace({ type: "compaction_refused", agentId: "main", reason: "summary_timeout", trigger: "net" });

  const attached = new Screen(), input = new PassThrough();
  const socket = Object.assign(new EventTarget(), { readyState: WebSocket.OPEN, send() {}, close() {} });
  const frames: EngineMessage[] = [
    { type: "hello", protocol: 1, schemaVersion: 1, sessionId: h.log.identity.sessionId, model: selector, activity: "idle" },
    ...h.events().map((event): EngineMessage => ({ type: "event", event })),
    { type: "live", seq: h.log.lastSeq },
  ];
  const done = runEngineTui({ ...h.log.identity, url: "ws://localhost:49152", token: "essai" }, {
    output, input, terminalAdapter: attached,
    createSocket() {
      queueMicrotask(() => {
        socket.dispatchEvent(new Event("open"));
        for (const frame of frames) socket.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(frame) }));
      });
      return socket;
    },
  });
  try {
    await waitForScreen(attached);
    assert.match(attached.output, /timed out · previous context retained/);
  }
  finally { input.destroy(); await done; }
});

function overflow(model: Parameters<StreamFn>[0], fragment?: string) {
  const events = createAssistantMessageEventStream();
  const error: AssistantMessage = { role: "assistant", content: [], api: model.api, provider: model.provider, model: model.id,
    stopReason: "error", timestamp: Date.now(), errorMessage: "400 This model's maximum context length is 12000 tokens. However, your messages resulted in 15000 tokens",
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
  if (fragment) {
    const partial = { ...error, errorMessage: undefined, stopReason: "stop" as const, content: [{ type: "text" as const, text: fragment }] };
    events.push({ type: "start", partial: { ...partial, content: [] } });
    events.push({ type: "text_start", contentIndex: 0, partial });
    events.push({ type: "text_delta", contentIndex: 0, delta: fragment, partial });
  }
  events.push({ type: "error", reason: "error", error });
  events.end();
  return events;
}

test("un dépassement après une cellule compacte avec Pi et reprend sans rejouer la cellule", limits, async t => {
  const f = fixture(t);
  let agents = 0, summaries = 0;
  const h = await f.start((model, context, options) => {
    if (isSummary(options)) {
      summaries++;
      assert.match(JSON.stringify(context), /<conversation>/);
      assert.doesNotMatch(JSON.stringify(context), /python-state snapshot/);
      return reply(model, "Le compteur est initialisé.");
    }
    if (++agents === 1) return cell(model, "une-fois", "compteur = globals().get('compteur', 0) + 1\n" + longCell);
    if (agents === 2) return overflow(model);
    assert.match(JSON.stringify(context), /python-state snapshot.*compteur/);
    assert.doesNotMatch(JSON.stringify(context), /ENTRÉE-ANCIENNE/);
    return reply(model, "Repris");
  });
  assert.equal(await h.session.runTurn("Initialise."), "Repris");
  assert.deepEqual([agents, summaries], [3, 1]);
  assert.equal((await h.session.runtime.execute("print(compteur)")).stdout.trim(), "1");
  assert.equal(h.events().find(e => e.type === "compaction_finished")?.data.trigger, "overflow");
});

test("un /compact demandé pendant un secours ne fait pas échouer le tour", limits, async t => {
  const f = fixture(t);
  let agents = 0;
  const h = await f.start((model, _context, options) => {
    if (isSummary(options)) return reply(model, "Synthèse de secours.");
    if (++agents === 1) return cell(model, "source", longCell);
    return agents === 2 ? overflow(model) : reply(model, "Tour terminé.");
  }, { trace(event) { if (event.type === "compaction_finished" && event.trigger === "overflow") h.session.compaction!.request("user"); } });
  assert.match(await h.session.runTurn("Calcule."), /Tour terminé/);
});

test("un dépassement persistant ne relance le modèle qu’une fois après réduction", limits, async t => {
  const f = fixture(t);
  let agents = 0, summaries = 0;
  const h = await f.start((model, _context, options) => {
    if (isSummary(options)) { summaries++; return reply(model, "Synthèse de secours."); }
    if (++agents === 1) return cell(model, "une-fois", longCell);
    return overflow(model);
  });
  await assert.rejects(h.session.runTurn("Initialise."), /context too long/);
  assert.deepEqual([agents, summaries], [3, 1]);
  assert.equal(h.session.runtime.usable, true);
});

test("la reprise actualise les noms Python et réutilise la synthèse Pi sans ancien inventaire", limits, async t => {
  const f = fixture(t);
  let calls = 0;
  const old = await f.start((model, _context, options) => {
    if (isSummary(options)) return reply(model, "Le premier calcul a réussi.");
    switch (++calls) {
      case 1: return cell(model, "a", "ancien_nom = 42\n" + longCell);
      case 2: return cell(model, "b", "await compaction.compact()");
      case 3: return cell(model, "c", "nouveau_nom = ancien_nom\ndel ancien_nom\n" + longCell);
      default: return reply(model, "Prêt");
    }
  });
  await old.session.runTurn("Calcul.");
  const ref = old.session.compaction!.status().current;
  assert.ok(ref);
  await old.close();
  const resume = await f.load(old.log.identity.sessionId);
  let checked = false;
  const next = await f.start((model, context, options) => {
    if (isSummary(options)) {
      assert.match(JSON.stringify(context), /<previous-summary>.*Le premier calcul a réussi/);
      assert.doesNotMatch(JSON.stringify(context), /python-state snapshot/);
      checked = true;
      return reply(model, "La suite est prête.");
    }
    const names = context.messages.filter(m => JSON.stringify(m).includes("[python-state snapshot"));
    assert.equal(names.length, 1);
    assert.match(JSON.stringify(names), /nouveau_nom/);
    assert.doesNotMatch(JSON.stringify(names), /ancien_nom/);
    return reply(model, "Suite");
  }, { resume });
  assert.deepEqual(next.session.compaction!.status().current, ref);
  await next.session.runTurn("Vérifie.");
  next.session.compaction!.request("user");
  await next.session.runTurn("Encore.");
  assert.ok(checked);
});

test("le seuil interactif réduit un premier lot qui dépasse le filet avec le système", limits, async t => {
  const f = fixture(t);
  let agents = 0;
  const h = await f.start((model, context, options) => {
    if (isSummary(options)) {
      assert.match(JSON.stringify(context), /DÉBUT-LOT/);
      return reply(model, "Le lot de validation est passé.");
    }
    if (++agents === 1) return cell(model, "gros", "print('DÉBUT-LOT' + 'x'*32000)", 2700);
    assert.match(JSON.stringify(context), /Le lot de validation est passé/);
    assert.doesNotMatch(JSON.stringify(context), /DÉBUT-LOT/);
    return reply(model, "Fin");
  });
  assert.equal(await h.session.runTurn("Vérifie le lot."), "Fin");
  assert.equal(h.events().find(e => e.type === "compaction_finished")?.data.trigger, "net");
});

test("un tour coupé et l’historique qui le précède tiennent dans une seule synthèse", limits, async t => {
  const f = fixture(t);
  let agents = 0, summaries = 0;
  const h = await f.start((model, context, options) => {
    const text = JSON.stringify(context.messages);
    if (isSummary(options)) {
      summaries++;
      assert.match(text, /HISTORIQUE-PI.*ENTRÉE-ANCIENNE/);
      assert.doesNotMatch(text, /RÉCENT-r/);
      return reply(model, "Passé vérifié, étape en cours", 160);
    }
    if (++agents === 1) return reply(model, "HISTORIQUE-PI " + "x".repeat(2000));
    if (agents === 2) return cell(model, "ancienne", longCell);
    if (agents === 3) return cell(model, "récente", "await compaction.compact()\nprint('RÉCENT-' + 'r'*1000)");
    assert.match(text, /Passé vérifié, étape en cours.*RÉCENT-/);
    assert.doesNotMatch(text, /HISTORIQUE-PI|ENTRÉE-ANCIENNE/);
    return reply(model, "Suite");
  });
  await h.session.runTurn("Premier tour.");
  assert.equal(await h.session.runTurn("Deuxième tour."), "Suite");
  assert.equal(summaries, 1);
  const inspection = await inspectSession(f.root, h.log.identity.sessionId);
  assert.equal((inspection.workers.main!.usage as { responses: number }).responses, agents + summaries);
  assert.equal(h.events().filter(e => e.type === "compaction_finished").length, 1);
});

test("une synthèse de secours refusée ne renvoie pas le contexte trop long", limits, async t => {
  const f = fixture(t);
  let agents = 0, summaries = 0;
  const h = await f.start((model, _context, options) => {
    if (isSummary(options)) { summaries++; return reply(model, "Incomplet", 100, "length"); }
    return ++agents === 1 ? cell(model, "source", longCell) : overflow(model);
  });
  await assert.rejects(h.session.runTurn("Calcule."), /context too long/);
  assert.deepEqual([agents, summaries], [2, 1]);
  assert.equal(h.session.compaction!.status().current, null);
  assert.match(JSON.stringify(h.session.agent.state.messages), /ENTRÉE-ANCIENNE/);
  assert.equal(h.session.compaction!.status().reason, "summary_incomplete");
});

test("une demande seule trop grande est préservée sans synthèse ni réessai inutile", limits, async t => {
  const f = fixture(t);
  let calls = 0;
  const h = await f.start(model => { calls++; return overflow(model); });
  const prompt = "Entrée protégée " + "v".repeat(52000);
  await assert.rejects(h.session.runTurn(prompt), /context too long/);
  assert.equal(calls, 1);
  assert.equal(h.session.compaction!.status().current, null);
  await h.close();
  assert.ok(JSON.stringify((await f.load(h.log.identity.sessionId)).transcript.messages).includes(prompt));
});

test("un refus de contexte après le premier fragment ne relance pas le modèle", limits, async t => {
  const f = fixture(t);
  let agents = 0, summaries = 0;
  const h = await f.start((model, _context, options) => {
    if (isSummary(options)) { summaries++; return reply(model, "Synthèse inattendue"); }
    return ++agents === 1 ? cell(model, "source", longCell) : overflow(model, "Réponse commencée");
  });
  await assert.rejects(h.session.runTurn("Vérifie."), /context too long/);
  assert.deepEqual([agents, summaries], [2, 0]);
  assert.equal(h.session.compaction!.status().current, null);
});

test("une image refusée avec le contexte accompagne la reprise puis disparaît", limits, async t => {
  const f = fixture(t);
  const seen: string[] = [];
  let summaries = 0;
  const h = await f.start((model, context, options) => {
    const images = context.messages.flatMap(m => m.role === "toolResult" ? m.content.filter(p => p.type === "image") : []);
    if (isSummary(options)) {
      summaries++;
      assert.equal(images.length, 0);
      assert.match(JSON.stringify(context), /ENTRÉE-ANCIENNE/);
      return reply(model, "Lot initial traité.");
    }
    seen.push(images.map(i => i.mimeType).join());
    if (seen.length === 1) return cell(model, "source", longCell);
    if (seen.length === 2) return cell(model, "image", `await repl.image(${JSON.stringify(resolve("assets/octave-logo.png"))})`);
    if (seen.length === 3) return overflow(model);
    if (seen.length === 4) return cell(model, "suite", "print('ok')");
    return reply(model, "Terminé");
  });
  assert.equal(await h.session.runTurn("Observe."), "Terminé");
  assert.deepEqual(seen, ["", "", "image/png", "image/png", ""]);
  assert.equal(summaries, 1);
  assert.doesNotMatch(JSON.stringify(h.session.agent.state.messages), /"type":"image"/);
});

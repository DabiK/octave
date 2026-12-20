import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { AgentSession } from "../../src/session.ts";
import { createModelAccess, DEFAULT_MODEL } from "../../src/models.ts";
import { contextSize } from "../../src/compaction/context.ts";
import { expurgate } from "../../src/compaction/archive.ts";

const args = process.argv.slice(2);
if (args.length === 1 && ["--help", "-h"].includes(args[0]!)) {
  console.log("Usage: node --env-file-if-exists=.env.local tools/compaction-check/cli.ts live <dossier-neuf>\nValidation fournisseur réelle : 180 s / 20 appels au total, sans retry. Aucun appel en --help.");
} else if (args.length === 2 && args[0] === "live") {
  await live(resolve(args[1]!));
} else { console.error("Usage: compaction-check/cli.ts live <dossier-neuf> | --help"); process.exitCode = 1; }

async function live(output: string) {
  // Deliberately no fake/simulated product mode. Parent launches this only after source freeze.
  const access = createModelAccess(process.env);
  const selector = process.env.PI_MODEL?.trim() || DEFAULT_MODEL;
  access.resolve(selector);
  if (existsSync(output)) throw new Error("Le dossier de validation doit être neuf.");
  mkdirSync(output, { recursive: true });
  const secrets = Object.entries(process.env).filter(([name]) => /KEY|TOKEN|PASSWORD|SECRET|CREDENTIAL/i.test(name)).map(([, value]) => value ?? "");
  const write = (name: string, value: unknown) => writeFileSync(join(output, name), JSON.stringify(expurgate(value, secrets, []), null, 2), { mode: 0o600 });
  const rows = Array.from({ length: 96 }, (_, index) => ({ label: `item-${index}`, code: randomBytes(10).toString("hex"),
    calibration: randomBytes(8).toString("hex"), note: "document archivable ".repeat(12) }));
  const fixture = join(output, "source.json"); write("source.json", rows);
  const files = ["src/compaction/service.ts", "src/compaction/summary-input.ts", "src/compaction/archive.ts", "src/compaction/context.ts", "src/repl-tool.ts", "src/session.ts", "src/models.ts",
    "src/python-runtime.ts", "src/agent-run.ts", "python/harness_compaction.py", "tools/compaction-check/cli.ts", "package-lock.json"];
  write("freeze.json", { at: new Date().toISOString(), selector, seconds: 180, maxCalls: 20,
    files: Object.fromEntries(files.map(file => [file, createHash("sha256").update(readFileSync(file)).digest("hex")])) });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 180_000);
  const started = Date.now();
  const contexts: { callId: string; purpose: unknown; size: ReturnType<typeof contextSize>; context: unknown }[] = [];
  const payloads = new Map<string, string>();
  const messages: unknown[] = [];
  const hostProbes: unknown[] = [];
  let calls = 0, selected: typeof rows[number] | undefined, projected: typeof contexts[number] | undefined;
  let session: AgentSession | undefined, failure: unknown, answer = "";
  const limitedAccess = { ...access, stream: ((model, context, options) => {
    if (calls >= 20) throw new Error("Plafond global de validation atteint.");
    calls++;
    return access.stream(model, context, { ...options, maxRetries: 0 });
  }) satisfies typeof access.stream };
  try {
    session = await AgentSession.start(limitedAccess, selector, controller.signal, {
      resourceDiscovery: "none", discovery: false, maxModelCalls: 20,
      compaction: { directory: join(output, "archive"), objective: "Récupérer un détail exact après compaction standard et continuer dans le même Python",
        thresholdTokens: 7000, keepRecentTokens: 32, summaryTokens: 4096, maxSummaryChars: 4000, timeoutMs: 60000 },
      onTrace(event) {
        if (event.type === "model_input") {
          const context = event.context as { messages: unknown[] };
          const row = { callId: String(event.callId), purpose: event.purpose, size: contextSize(context.messages), context: structuredClone(context) };
          contexts.push(row); write(`context-${contexts.length}.json`, row);
          if (!projected && event.purpose === "agent" && /\[(?:Current handoff summary|Synthèse courante de passation) /.test(JSON.stringify(context))) projected = row;
        }
        if (event.type === "model_payload") {
          payloads.set(String(event.callId), JSON.stringify(event.payload));
          write(`payload-${contexts.length}.json`, event);
        }
      },
      onAgent(agent, id) {
        if (id !== "main") return;
        agent.subscribe(async event => {
          if (event.type === "message_end" && event.message.role === "assistant") messages.push({ usage: event.message.usage, stopReason: event.message.stopReason });
          if (event.type !== "turn_end" || selected || !projected || session?.compaction?.status().status !== "published") return;
          const sent = JSON.stringify(projected.context), payload = payloads.get(projected.callId);
          assert.ok(payload, "Payload fournisseur compacté non observé.");
          selected = rows.find(row => !sent.includes(row.code) && !sent.includes(row.calibration) && !payload.includes(row.code) && !payload.includes(row.calibration));
          assert.ok(selected, "Aucun détail absent du résumé et du payload.");
          const probe = await session.runtime.execute("import json\nprint(json.dumps(dict(sameSentinel=cycle_sentinel == ('compaction-live', os.getpid()), cacheNames=[n for n in ('document_text','rows') if n in globals()])))", controller.signal);
          assert.equal(probe.status, "ok");
          const checked = JSON.parse(probe.stdout.trim()); hostProbes.push(checked);
          assert.equal(checked.sameSentinel, true); assert.deepEqual(checked.cacheNames, []);
          // This mutating continuation lives in an agent lifecycle hook, never in the passive trace observer.
          agent.steer({ role: "user", content: `La publication est observée. Retrouve maintenant code ET calibration pour ${selected.label}. Fais vérifications et récupération dans une seule cellule si possible : assert cycle_sentinel == ('compaction-live', os.getpid()) ; assert 'document_text' not in globals() and 'rows' not in globals() ; from harness_compaction import Compaction ; compaction = Compaction(). page = await compaction.sources() est un dict : itère page['sources'] pour trouver la première entrée role=='toolResult' ; sa référence complète est entry['ref']. Pagine avec page['next'] si nécessaire. payload = await compaction.read_json(ref) renvoie {'message': ...} : joins les blocs texte de payload['message']['content']. Le stdout capturé peut être tronqué à 32768 caractères : ce n'est pas forcément un tableau JSON complet. Avec decoder = json.JSONDecoder(), essaie decoder.raw_decode(text, i) à chaque position i où text[i]=='{' ; ignore json.JSONDecodeError pour ces candidats, et garde uniquement les objets dict complets dont obj.get('label') est le label demandé. Exige exactement un objet cible complet contenant code et calibration ; s'il manque, signale l'échec sans inventer ni compléter le fragment tronqué. Garde le payload/document dans Python et affiche uniquement la ligne cible, la référence id+digest, KERNEL_OK et ARCHIVE_OK après les assertions ; ne réaffiche pas le document complet et ne relis pas source.json. Réponds ensuite avec code, calibration et la référence exacte, sans exploration supplémentaire des types déjà décrits.`, timestamp: Date.now() });
        });
      },
    });
    const boot = await session.runtime.execute("import os\ncycle_sentinel = ('compaction-live', os.getpid())", controller.signal);
    assert.equal(boot.status, "ok");
    const pid = session.runtime.process.pid;
    const prompt = `Exécute ce protocole dans python_repl, sans déléguer. Première cellule : import json ; document_text = open(${JSON.stringify(fixture)}).read() ; print(document_text). Deuxième cellule distincte : del document_text ; print(await compaction.compact()). Cette sortie réduite laisse une frontière sûre pour la compaction. Ne crée aucune variable rows ni copie de la source. Fais ensuite une seule courte cellule : print(await compaction.status()) ; assert cycle_sentinel == ('compaction-live', os.getpid()) ; print('KERNEL_OK'). La synthèse s'exécute entre requêtes : aucune boucle de polling ni sleep nécessaire. Le suivi hôte révélera une cible après publication ; traite-le avec la recette de lecture d'archive fournie. Résume la progression sans recopier de codes, calibrations ou données du document dans la passation. Le kernel reste vivant ; ne le redémarre pas. Ne termine pas avant d'avoir traité la cible du suivi hôte.`;
    write("prompt.json", { prompt });
    answer = await session.run(prompt, controller.signal);
    assert.ok(selected && projected, "Compaction et révélation non observées.");
    assert.ok(answer.includes(selected.code) && answer.includes(selected.calibration), "Réponse exacte non récupérée.");
    assert.equal(session.runtime.process.pid, pid); assert.equal(session.runtime.process.exitCode, 0);
    const records = session.compaction!.archive.list();
    const prepared = records.findIndex(row => row.kind === "compaction_prepared");
    assert.ok(prepared >= 0);
    const after = records.slice(prepared + 1);
    const requests = after.filter(row => row.kind === "runtime_event").map(row => (row.payload as { event?: { event: string; data?: Record<string, unknown> } }).event)
      .filter(event => event?.event === "host_request").map(event => event!.data!);
    const reads = requests.filter(data => data.type === "compaction.read");
    assert.ok(reads.length, "Archive non relue après publication.");
    const recovered = reads.some(data => {
      const source = session!.compaction!.archive.read(data.ref as { id: string; digest: string });
      const text = JSON.stringify(source.payload);
      const position = text.indexOf(selected!.code), calibration = text.indexOf(selected!.calibration);
      if (position < 0 || calibration < 0 || source.kind !== "message" || (source.payload as { message?: { role?: string } }).message?.role !== "toolResult") return false;
      const ranges = reads.filter(read => JSON.stringify(read.ref) === JSON.stringify(data.ref)).map(read => [Number(read.offset ?? 0), Number(read.offset ?? 0) + Number(read.limit ?? 4096)]);
      const covered = (start: number, length: number) => {
        let end = start;
        for (const [from, to] of ranges.sort((a, b) => a[0]! - b[0]!)) if (from! <= end) end = Math.max(end, to!);
        return end >= start + length;
      };
      return covered(position, selected!.code.length) && covered(calibration, selected!.calibration.length)
        && answer.includes(source.id) && answer.includes(source.digest);
    });
    assert.ok(recovered, "Les lectures ne couvrent pas les détails cibles avec provenance dans la réponse.");
    const outputs = after.filter(row => row.kind === "runtime_event").map(row => JSON.stringify(row.payload)).join("\n");
    assert.match(outputs, /KERNEL_OK/); assert.match(outputs, /ARCHIVE_OK/);
    const recoveryCode = after.filter(row => row.kind === "cell_start").map(row => String((row.payload as { code?: string }).code)).join("\n");
    assert.match(recoveryCode, /Compaction\(\)/);
    assert.match(recoveryCode, /globals\(\)/);
    assert.ok(!recoveryCode.includes("open(") && !recoveryCode.includes("source.json"), "Récupération par relecture du fichier source.");
    const index = contexts.indexOf(projected), previous = contexts.slice(0, index).findLast(row => row.purpose === "agent");
    assert.ok(previous && projected.size.utf16 < previous.size.utf16, "La vue envoyée ne diminue pas.");
  } catch (error) { failure = error; process.exitCode = 1; }
  finally {
    clearTimeout(timer); await session?.close();
    const records = session?.compaction?.archive.list() ?? [];
    write("report.json", { ok: !failure, failure: failure instanceof assert.AssertionError ? failure.message : failure ? "Échec de validation (runtime/fournisseur/timeout)" : null,
      selector, calls, durationMs: Date.now() - started, answer, hostProbes, finalStatus: session?.compaction?.status() ?? null,
      contexts: contexts.map(({ context: _, ...row }) => row), mainUsage: messages,
      summaryUsage: records.filter(row => row.kind === "compaction_usage").map(row => row.payload),
      publications: records.filter(row => row.kind === "compaction_prepared").map(row => row.payload),
      providerCost: "Pi reported usage.cost per call; actual invoice not measured; zero/absent does not prove free",
      archivePayloadBytes: records.reduce((sum, row) => sum + row.bytes, 0),
      limits: "semantic summary fidelity and global future context bound not proved" });
    console.log(JSON.stringify({ ok: !failure, output, calls, durationMs: Date.now() - started }));
  }
}

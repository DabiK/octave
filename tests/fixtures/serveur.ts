// Faux serveur pour `octave move` : un `ssh` de remplacement lance la commande reçue sur cette machine, avec un autre dossier
// personnel et un environnement vide, comme une vraie connexion. L'octave du serveur est celui de ce dépôt. Aucun réseau.
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import type { TestContext } from "node:test";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { runMove } from "../../bin/move.ts";
import type { MoveRuntime } from "../../bin/move.ts";
import { parseMoveArgs } from "../../bin/octave.ts";
import { interactiveCompaction } from "../../src/cli-options.ts";
import { createModelAccess } from "../../src/models.ts";
import { AgentSession } from "../../src/session.ts";
import { SessionLog } from "../../src/session-log.ts";
import { loadResume } from "../../src/session-resume.ts";

const catalog = createModelAccess({ OPENAI_API_KEY: "test-seulement" }), selector = "openai/gpt-4.1-mini";
type Model = Parameters<StreamFn>[0];
export const limit = { timeout: 60_000, skip: process.platform === "win32" && "macOS et Linux" };
function response(model: Model, content: AssistantMessage["content"], reason: "stop" | "toolUse") {
  const message: AssistantMessage = { role: "assistant", content, api: model.api, provider: model.provider, model: model.id, stopReason: reason, timestamp: Date.now(),
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
  const stream = createAssistantMessageEventStream();
  stream.push({ type: "done", reason, message });
  stream.end();
  return stream;
}
export const reply = (model: Model, text: string) => response(model, [{ type: "text", text }], "stop");
export const cell = (model: Model, code: string, id: string) => response(model, [{ type: "toolCall", name: "python_repl", id, arguments: { code } }], "toolUse");

export const sessions = (folder: string) => join(folder, ".harness-state/sessions");
/** Ouvre une vraie session de chat, avec un modèle simulé et un vrai Python. */
export async function start(cwd: string, stream: StreamFn, resumed?: { id: string; here?: boolean }) {
  const base = resumed ? await loadResume(sessions(cwd), cwd, resumed.id, undefined, resumed.here) : undefined;
  const log = new SessionLog({ cwd, root: sessions(cwd), model: selector, mode: "chat", environment: {}, resumedFrom: base?.transcript.sessionId, savedIn: base?.savedIn });
  const session = await AgentSession.start({ ...catalog, stream }, selector, undefined, { cwd, resourceDiscovery: "none", onAgent: log.onAgent, onTrace: log.onTrace,
    resumeSave: { directory: log.directory, sessionId: log.identity.sessionId }, compaction: interactiveCompaction(true, log.directory, "on", {}), ...(base ? { resume: base } : {}) });
  let open = true;
  const close = async () => { if (!open) return; open = false; try { await session.close(); } finally { log.finish("finished"); } };
  return { session, id: log.identity.sessionId, directory: log.directory, close };
}

/** Une session fermée, avec une variable Python et une réponse. */
export async function saved(cwd: string, code = "compteur = 41", text = "Le code de la porte est turquoise.", resumed?: { id: string }) {
  let calls = 0;
  const opened = await start(cwd, model => ++calls === 1 ? cell(model, code, `appel-${Math.random()}`) : reply(model, text), resumed);
  try { await opened.session.runTurn("Retiens le compteur"); } finally { await opened.close(); }
  return opened.id;
}

export function server(t: TestContext) {
  const parent = realpathSync(mkdtempSync(join(tmpdir(), "octave-serveur-"))), home = join(parent, "mac"), remote = join(parent, "vps"), bin = join(parent, "bin");
  t.after(() => rmSync(parent, { recursive: true, force: true, maxRetries: 5 }));
  for (const folder of [home, remote, bin, join(remote, ".local/bin")]) mkdirSync(folder, { recursive: true });
  const project = join(home, "projet"), hub = join(parent, "github.git"), calls = join(parent, "appels.txt"), fault = join(parent, "panne"), orders = join(parent, "connexion.txt");
  const script = (path: string, text: string) => { writeFileSync(path, text); chmodSync(path, 0o755); };
  const install = (help = "") => script(join(remote, ".local/bin/octave"), help
    || `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(resolve("bin/octave.ts"))} "$@"\n`);
  install();
  // `panne` contient « avant ÉTAPE » (rien n'arrive), « après ÉTAPE » (l'étape a lieu, sa réponse se perd) ou « pendant ÉTAPE SECONDES »
  // (la liaison tombe aussitôt, l'étape commence après ce délai et continue seule) ou « lent ÉTAPE SECONDES » (elle tarde). Elle ne sert qu'une fois.
  script(join(bin, "ssh"), `#!/bin/sh
control=
while [ $# -gt 0 ]; do case $1 in -M|-N|-f|-T) [ "$1" = -N ] && control=1; shift ;; -O) control=1; echo "$2" >>${JSON.stringify(orders)}; shift 2 ;; -S|-o) shift 2 ;; *) break ;; esac; done
[ "$1" = serveur ] || { echo "ssh: Could not resolve hostname $1" >&2; exit 255; }
[ -n "$control" ] && exit 0
step=$(printf '%s' "$2" | sed -n "s/.*octave-move '\\([a-z]*\\)'.*/\\1/p")
echo "$step" >>${JSON.stringify(calls)}
when= ; [ -f ${JSON.stringify(fault)} ] && read -r when at delay <${JSON.stringify(fault)}
if [ "$when" ] && [ "$at" = "$step" ]; then rm ${JSON.stringify(fault)}; else when=; fi
# open garde son entrée ouverte jusqu’à la réponse. La fermeture lève ce verrou sans délai arbitraire.
[ "$when" = attente ] && { cat >/dev/null; exit 255; }
[ "$when" = lent ] && sleep "$delay"
[ "$when" = avant ] && { echo "Connection reset by peer" >&2; exit 255; }
cd ${JSON.stringify(remote)} || exit 1
[ "$when" = pendant ] && { if [ "$step" = open ]; then head -n 1; else cat; fi >${JSON.stringify(join(parent, "entree"))}; (sleep "$delay"; exec env -i HOME=${JSON.stringify(remote)} PATH=/usr/bin:/bin:/usr/sbin:/sbin sh -c "$2") <${JSON.stringify(join(parent, "entree"))} >/dev/null 2>&1 & echo "Connection reset by peer" >&2; exit 255; }
echo "Bienvenue sur le serveur"
env -i HOME=${JSON.stringify(remote)} PATH=/usr/bin:/bin:/usr/sbin:/sbin sh -c "$2" >${JSON.stringify(join(parent, "reponse"))}.$$
code=$?
[ "$when" = "après" ] && { echo "Broken pipe" >&2; exit 255; }
cat ${JSON.stringify(join(parent, "reponse"))}.$$
exit $code
`);
  const before = { HOME: process.env.HOME, PATH: process.env.PATH };
  Object.assign(process.env, { HOME: home, PATH: `${bin}${delimiter}${before.PATH}` });
  t.after(() => { Object.assign(process.env, before); });
  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=Essai", "-c", "user.email=essai@exemple.fr", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  return { parent, home, remote, project, hub, install, git,
    steps: () => { try { return readFileSync(calls, "utf8").trim().split("\n"); } catch { return []; } },
    /** La connexion partagée a été fermée. */
    closed: () => existsSync(orders) && readFileSync(orders, "utf8").includes("exit"),
    fail: (when: "avant" | "après" | "pendant" | "lent" | "attente", step: string, seconds = 0) => writeFileSync(fault, `${when} ${step} ${seconds}\n`),
    /** Ce que contient le dossier personnel du serveur, hors installation. */
    received: () => readdirSync(remote).filter(name => name !== ".local" && name !== ".gitconfig").sort(),
    async move(args: string[], answers?: string[], place: Partial<MoveRuntime> = {}) {
      const lines: string[] = [], questions: string[] = [];
      const code = await runMove(parseMoveArgs(["serveur", ...args]), { cwd: project, environment: {}, service: join(home, ".harness/service"), say: line => { lines.push(line); }, ...place,
        ...(answers ? { ask: async (question: string) => { questions.push(question); return answers.shift() ?? ""; } } : {}) });
      return { code, text: lines.join("\n"), questions };
    } };
}

/** Un dépôt simple avec une session fermée, et ce qui ne doit pas bouger ici quand un déplacement échoue. */
export async function simple(t: TestContext) {
  const box = server(t), { project, git } = box;
  mkdirSync(project);
  git(project, "init", "-q", "-b", "main");
  writeFileSync(join(project, ".gitignore"), ".harness-state/\nsecret.txt\n"); writeFileSync(join(project, "a.txt"), "un\n");
  git(project, "add", "-A"); git(project, "commit", "-qm", "Premier");
  return { ...box, id: await saved(project) };
}

import { realpathSync } from "node:fs";
import { isAbsolute } from "node:path";
import type { Api, Model, TranscriptContext } from "@earendil-works/pi-ai";
import { sandboxInstructions } from "./agent-instructions.ts";
import { projectScopes } from "./agent-resources.ts";
import type { PythonRuntime } from "./python-runtime.ts";

// Au lancement, le dossier est connu sans aller-retour Python. Par la suite,
// os.chdir() peut l’avoir changé. Le canal display privé préserve stdout et _.
export async function currentDirectory(runtime: PythonRuntime, initial: boolean, signal?: AbortSignal): Promise<string | null> {
  if (initial && runtime.process.guestCwd) return runtime.process.guestCwd;
  if (initial) {
    try { return realpathSync(runtime.cwd); } catch { return null; }
  }
  if (!runtime.usable || runtime.activeCellId) return null;
  let cwd: string | null = null;
  const mime = "application/vnd.octave.cwd+json";
  const cell = await runtime.execute(
    `__import__("rlm").emit({"${mime}": __import__("os").getcwd()})`,
    signal, { internal: true, numbered: false, onDisplay(data) {
      const path = data[mime];
      if (typeof path === "string" && isAbsolute(path) && !path.includes("\0")) cwd = path;
    } },
  );
  return cell.status === "ok" ? cwd : null;
}

// Section propre à la requête, absente du transcript sauvegardé, des forks et de la synthèse.
export function withEnvironment(context: TranscriptContext, model: Model<Api>, cwd: string | null, guestRoot?: string, sandbox?: "parent" | "child"): TranscriptContext {
  const [system, ...rest] = context.messages;
  if (system?.role !== "system") return context;
  const project = !guestRoot && cwd ? projectScopes(cwd) : undefined;
  const data = JSON.stringify({
    model: `${model.provider}/${model.id}`,
    current_date: new Date().toLocaleDateString("sv-SE"),
    cwd,
    workspace_root: guestRoot ?? project?.scopes[0] ?? null,
    git: project?.git ?? null,
  }).replaceAll("<", "\\u003c");
  const environment = `<environment_context>\n${data}\n</environment_context>`;
  const content = sandbox && typeof system.content === "string" ? sandboxInstructions(system.content, sandbox) : system.content;
  return { ...context, messages: [{ ...system, content, sections: { ...system.sections, environment } }, ...rest] };
}

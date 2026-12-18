import type { ModelAccess } from "../../src/models.ts";
import type { TaskResult } from "../../src/task-result.ts";
import { parseCodeProfile } from "./profile.ts";
import type { CodeProfile } from "./profile.ts";

/** Benchmark-only exact catalogue. No substitution; ordinary sessions retain free selection. */
export function benchmarkAccess(base: ModelAccess, selector: string, profile: CodeProfile = "legacy"): ModelAccess {
  parseCodeProfile(profile);
  const allowed = base.resolve(selector);
  if (allowed.provider !== "opencode-go" || allowed.api !== "openai-completions") throw new Error("Pilot supports only Go chat completions locally");
  const remap: ModelAccess["resolve"] = requested => {
    const model = base.resolve(requested);
    if (model.provider !== allowed.provider || model.id !== allowed.id) throw new Error("Model not authorized in this benchmark catalogue");
    return { ...model, baseUrl: "http://gateway:8080/openai/v1" };
  };
  // Catalogue exact : aucun modèle de décision n'entre dans le protocole.
  const refused = (): never => { throw new Error("Decision models are not authorized in this benchmark catalogue"); };
  return { resolve: remap, list: () => [remap(selector)], resolveClassifier: refused, listClassifiers: async () => [], classify: async () => refused(),
    stream: (model, context, options) => base.stream(remap(`${model.provider}/${model.id}`), context, {
      ...options, ...(profile === "legacy" ? { maxTokens: Math.min(options?.maxTokens ?? 4096, 4096) } : {}),
    }) };
}

/** Transport rendering only; the unchanged AST scorer still requires complete code. */
export function benchmarkAnswer(result: TaskResult | undefined, fallback: string): string {
  const artifact = result?.artifact;
  if (!artifact || typeof artifact !== "object") return fallback;
  if ("source" in artifact && typeof artifact.source === "string") {
    return artifact.source.trimStart().startsWith("```") ? artifact.source : "```python\n" + artifact.source.trimEnd() + "\n```";
  }
  return "answer" in artifact && typeof artifact.answer === "string" ? artifact.answer : fallback;
}

export const ADAPTERS = ["codex", "opencode", "claude", "local"] as const;
export type Adapter = typeof ADAPTERS[number];
export const GO_MODEL = "deepseek-v4.1-flash";

export interface Tokens {
  input: number | null;
  output: number | null;
  cacheRead: number | null;
  cacheWrite: number | null;
  reasoning: number | null;
  inputIncludingCache: number | null;
  outputIncludingReasoning: number | null;
  inputSemantics: "includes-cache" | "excludes-cache" | "unknown";
  reasoningSemantics: "subset-of-output" | "separate-from-output" | "unknown";
}
export interface Metrics {
  tokens: Tokens;
  partialTokens: Tokens | null;
  usageComplete: boolean | null;
  modelCalls: number | null;
  toolCalls: number | null;
  agents: number | null;
  coverage: string;
  usageSource: string;
  effectiveModels: string[];
  sessionIds: string[];
  cost: { usd: number | null; kind: "cli-reported" | "catalog-estimate" | "unknown"; billed: false };
}
export interface Parsed {
  metrics: Metrics;
  answer: string;
  completed: boolean;
  error: string | null;
  invalidLines: number;
}
export interface Trial {
  adapter: Adapter;
  run: number;
  order: number;
  requestedModel: string;
  version: string | null;
  trialId: string;
  executedWorkdir: string | null;
  status: "ok" | "error" | "timeout" | "interrupted";
  exitCode: number | null;
  signal: string | null;
  error: string | null;
  durationMs: number;
  firstStdoutMs: number | null;
  firstTokenMs: null;
  outputTruncated: boolean;
  answerSha256: string;
  collection: { durationMs: number; exitCode: number | null; accepted: boolean; error: string | null } | null;
  metrics: Metrics;
  trace?: { status: "complete" | "incomplete" | "error"; omittedEvents: number; error: string | null };
  artifacts: { answer: string; events: string; stderr: string; workdir: string; sessionExport?: string; collectionStderr?: string; localTrace?: string };
}
export interface InputSnapshot { path: string; sha256: string; bytes: number }
export interface Benchmark {
  schemaVersion: 1;
  startedAt: string;
  prompt: string;
  promptSha256: string;
  inputs: InputSnapshot[];
  adapters: Adapter[];
  requestedRuns: number;
  timeoutMs: number;
  comparison: string;
  protocol: string[];
  trials: Trial[];
}
export function emptyMetrics(): Metrics {
  return {
    tokens: { input: null, output: null, cacheRead: null, cacheWrite: null, reasoning: null,
      inputIncludingCache: null, outputIncludingReasoning: null, inputSemantics: "unknown", reasoningSemantics: "unknown" },
    partialTokens: null, usageComplete: null,
    modelCalls: null, toolCalls: null, agents: null, coverage: "unknown", usageSource: "none",
    effectiveModels: [], sessionIds: [], cost: { usd: null, kind: "unknown", billed: false },
  };
}

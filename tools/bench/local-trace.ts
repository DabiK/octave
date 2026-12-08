import { closeSync, openSync, writeSync } from "node:fs";
import { open } from "node:fs/promises";
import { createHash } from "node:crypto";
import { redactor } from "./process.ts";
import type { ReplObserver } from "../../src/repl-tool.ts";

export const TRACE_LIMITS = { bytes: 64 * 1024 * 1024, eventBytes: 2 * 1024 * 1024 } as const;
export interface TraceSummary { status: "complete" | "incomplete" | "error"; omittedEvents: number; error: string | null }
export class TracePersistenceError extends Error {}
export const TRACE_FAILURE_MESSAGE = "Trace persistence failed; observability incomplete";

/** Redact string values BEFORE serialization (including secrets containing JSON escapes).
 * Thinking blocks/signatures are deliberately absent; text/tool content stays verbatim apart from redaction. */
function safeValue(value: unknown, clean: (text: string) => string): unknown {
  if (typeof value === "string") return clean(value);
  if (Array.isArray(value)) return value.filter(item => !(item && typeof item === "object" &&
    ["thinking", "reasoning", "redacted_thinking"].includes(String(item.type)))).map(item => safeValue(item, clean));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !["thinking", "thinkingSignature", "thoughtSignature", "reasoning_content", "encrypted_content", "signature"].includes(key))
    .map(([key, item]) => [clean(key), /^(?:apiKey|api_key|authorization|headers|auth|password|credentials)$/i.test(key)
      ? "[REDACTED]" : safeValue(item, clean)]));
  return value;
}

/** One bounded private sidecar per request. No stdout, no model/Python state. */
export class LocalTrace {
  private readonly fd: number;
  private readonly clean: (text: string) => string;
  private readonly started = process.hrtime.bigint();
  private sequence = 0;
  private bytes = 0;
  private omitted = 0;
  private failed = false;
  private closed = false;
  private readonly requestId: string;
  private readonly limits: { bytes: number; eventBytes: number };

  constructor(path: string, requestId: string, environment: NodeJS.ProcessEnv,
    limits: { bytes: number; eventBytes: number } = TRACE_LIMITS) {
    this.requestId = requestId;
    this.limits = limits;
    this.clean = redactor({ ...environment, ...Object.fromEntries(Object.entries(environment)
      .filter(([key, value]) => /KEY|TOKEN|PASSWORD|SECRET|CREDENTIAL/i.test(key) && value && value.trim().length >= 4)
      .flatMap(([, value], index) => [value!, value!.trim(), JSON.stringify(value!).slice(1, -1), JSON.stringify(value!.trim()).slice(1, -1)]
        .map((variant, variantIndex) => [`TRACE_SECRET_${index}_${variantIndex}`, variant]))) });
    if (limits.bytes < 8192 || limits.eventBytes < 512) throw new Error("Invalid trace limits");
    // Exclusive create: never overwrite a historical trace or follow its symlink.
    try { this.fd = openSync(path, "wx", 0o600); }
    catch { throw new TracePersistenceError("Trace persistence failed: cannot create private sidecar"); }
    this.observe({ type: "trace_start", limits, boundaries: {
      runtime: "parsed upstream JSONL before driver capture; upstream original lengths unknown",
      nativePythonStderr: "not observed", display: "raw event only; not in tool text",
      context: "streamFn-context/pre-provider-conversion", payload: "provider-onPayload/post-conversion/pre-send; allowlisted fields only",
      transport: "HTTP serialization, delivery and server processing not observed",
      privateThinking: "thinking blocks and signatures omitted", lengths: "received/retained JS UTF-16 units before redaction; hashes after redaction only",
    } });
  }

  private write(type: string, data: unknown): void {
    const dataJson = JSON.stringify(data);
    const line = JSON.stringify({ schemaVersion: 1, requestId: this.clean(this.requestId), seq: ++this.sequence,
      monoNs: String(process.hrtime.bigint() - this.started), type,
      redactedSha256: createHash("sha256").update(dataJson).digest("hex"), data }) + "\n";
    const buffer = Buffer.from(line);
    let offset = 0;
    while (offset < buffer.length) {
      const written = writeSync(this.fd, buffer, offset);
      if (!written) throw new Error("Trace write made no progress");
      offset += written;
    }
    this.bytes += buffer.length;
  }

  private retain(data: Record<string, unknown>): void {
    const json = JSON.stringify(data);
    const size = Buffer.byteLength(json);
    if (this.bytes + size + 1024 > this.limits.bytes - 4096) { this.omitted++; return; }
    if (size > this.limits.eventBytes) {
      this.omitted++;
      this.write("trace_omission", { sourceType: data.type, agentId: data.agentId, callId: data.callId,
        toolCallId: data.toolCallId, cellId: data.cellId, reason: "event byte limit", redactedBytes: size,
        redactedSha256: createHash("sha256").update(json).digest("hex") });
    } else this.write(String(data.type), data);
  }

  readonly observe: ReplObserver = event => {
    if (this.failed || this.closed) return;
    try {
      const data = safeValue(event, this.clean) as Record<string, unknown>;
      const runtime = data.type === "runtime_event" ? data.event as Record<string, unknown> | undefined : undefined;
      const bundle = runtime?.event === "display" ? runtime.data as Record<string, unknown> | undefined : undefined;
      const mime = "application/vnd.harness.command-result+json";
      const command = bundle?.[mime] as Record<string, unknown> | undefined;
      if (typeof command?.output === "string" && command.output.length > 0 && Buffer.byteLength(JSON.stringify(data)) > this.limits.eventBytes) {
        // The vendor retains up to 2 MiB; JSON escaping can exceed the existing
        // 2 MiB trace event cap. Redact the WHOLE string first, so a credential
        // crossing a page boundary cannot leak. No trace/global limit changes.
        const output = command.output;
        for (let offset = 0; offset < output.length; offset += 65_536) {
          const end = Math.min(offset + 65_536, output.length);
          this.retain({ ...data, event: { ...runtime, data: { ...bundle, [mime]: {
            ...command, output: output.slice(offset, end), output_offset: offset,
            output_next: end < output.length ? end : null, output_redacted_chars: output.length,
            output_offset_unit: "UTF-16 after redaction",
          } } } });
        }
      } else this.retain(data);
    } catch { this.failed = true; }
  };

  finish(): TraceSummary {
    if (!this.closed) {
      try {
        if (!this.failed) this.write("trace_end", { complete: this.omitted === 0, omittedEvents: this.omitted,
          limitReached: this.omitted > 0, recordedBytesBeforeFooter: this.bytes });
      } catch { this.failed = true; }
      finally {
        this.closed = true;
        try { closeSync(this.fd); } catch { this.failed = true; }
      }
    }
    if (this.failed) throw new TracePersistenceError(TRACE_FAILURE_MESSAGE);
    return { status: this.omitted ? "incomplete" : "complete", omittedEvents: this.omitted, error: null };
  }
}

/** Only inspect the fixed-size footer; missing footer (kill/crash/write error) is never complete. */
export async function inspectTrace(path: string, requestId?: string, loggerFailed = false): Promise<TraceSummary> {
  // A footer is necessary but cannot attest that the subsequent close succeeded.
  if (loggerFailed) return { status: "error", omittedEvents: 0, error: TRACE_FAILURE_MESSAGE };
  let file;
  try {
    file = await open(path, "r");
    const stat = await file.stat();
    const tail = Buffer.alloc(Math.min(stat.size, 4096));
    await file.read(tail, 0, tail.length, Math.max(0, stat.size - tail.length));
    const footer = JSON.parse(tail.toString("utf8").trimEnd().split("\n").at(-1)!);
    if (footer.schemaVersion !== 1 || footer.type !== "trace_end" || requestId !== undefined && footer.requestId !== requestId
      || typeof footer.data.complete !== "boolean"
      || !Number.isSafeInteger(footer.data.omittedEvents) || footer.data.omittedEvents < 0
      || footer.data.complete !== (footer.data.omittedEvents === 0)) throw new Error("Missing footer");
    return { status: footer.data.complete ? "complete" : "incomplete", omittedEvents: footer.data.omittedEvents, error: null };
  } catch { return { status: "error", omittedEvents: 0, error: "Trace missing, unreadable or without a valid completion footer" }; }
  finally { await file?.close(); }
}

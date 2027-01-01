import { spawn, type ChildProcessByStdio } from "node:child_process";
import { once } from "node:events";
import type { Readable, Writable } from "node:stream";
import { getDefaultEnvironment } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ReadBuffer, serializeMessage } from "@modelcontextprotocol/sdk/shared/stdio.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";

// The SDK owns framing, validation and protocol. Own the POSIX group because the
// SDK's standard launcher terminates only its direct child, not helper processes.
// `output` keeps only the end of what the program says about itself, to explain a failed start.
export function localTransport(command: string, args: string[], cwd: string, env: Record<string, string>): Transport & { output(): string } {
  let child: ChildProcessByStdio<Writable, Readable, Readable> | undefined, said = "", cut = false;
  const buffer = new ReadBuffer({ maxBufferSize: 16 * 1024 * 1024 });
  let closed = false;
  // Kill before yielding: exit of the leader must not leave a live helper behind.
  const kill = () => {
    const pid = child?.pid;
    if (pid && pid > 1) try { process.kill(-pid, "SIGKILL"); } catch { child?.kill("SIGKILL"); }
  };
  const transport: Transport & { output(): string } = {
    // Une valeur privée coupée en deux ne serait plus reconnue : repartir au mot suivant.
    output: () => cut ? said.replace(/^\S*/, "") : said,
    async start() {
      if (child || closed || process.platform === "win32") throw new Error("Unavailable launcher.");
      const proc = child = spawn(command, args, { cwd, detached: true, shell: false,
        stdio: ["pipe", "pipe", "pipe"], env: { ...getDefaultEnvironment(), ...env } });
      const stop = () => { void transport.close(); };
      // The last words of a failed program arrive just after its exit. Its helpers stop at once.
      proc.once("exit", () => { kill(); setTimeout(stop, 100); }).once("error", stop);
      proc.stdin.on("error", stop);
      proc.stderr.on("error", () => {}).on("data", (chunk: Buffer) => { said += chunk.toString("utf8"); cut ||= said.length > 4096; said = said.slice(-4096); });
      proc.stdout.on("error", stop).on("end", stop).on("data", (chunk: Buffer) => {
        try {
          buffer.append(chunk);
          while (!closed) {
            const message = buffer.readMessage();
            if (!message) break;
            transport.onmessage?.(message);
          }
        } catch { stop(); }
      });
      await once(proc, "spawn");
    },
    async send(message) {
      if (!child || closed) throw new Error("Server stopped.");
      const input = child.stdin;
      await new Promise<void>((resolve, reject) => input.write(serializeMessage(message), error => error ? reject(error) : resolve()));
    },
    async close() {
      if (closed) return;
      closed = true;
      kill();
      child?.stdin.destroy(); child?.stdout.destroy(); child?.stderr.destroy(); buffer.clear();
      transport.onclose?.();
    },
  };
  return transport;
}

import { spawn, type ChildProcessByStdio } from "node:child_process";
import { once } from "node:events";
import type { Readable, Writable } from "node:stream";
import { getDefaultEnvironment } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ReadBuffer, serializeMessage } from "@modelcontextprotocol/sdk/shared/stdio.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";

// The SDK owns framing, validation and protocol. Own the POSIX group because the
// SDK's standard launcher terminates only its direct child, not helper processes.
export function localTransport(command: string, args: string[], cwd: string, env: Record<string, string>): Transport {
  let child: ChildProcessByStdio<Writable, Readable, null> | undefined;
  const buffer = new ReadBuffer({ maxBufferSize: 512 * 1024 });
  let closed = false;
  const transport: Transport = {
    async start() {
      if (child || closed || process.platform === "win32") throw new Error("Unavailable launcher.");
      const proc = child = spawn(command, args, { cwd, detached: true, shell: false,
        stdio: ["pipe", "pipe", "ignore"], env: { ...getDefaultEnvironment(), ...env } });
      const stop = () => { void transport.close(); };
      proc.once("exit", stop).once("error", stop);
      proc.stdin.on("error", stop);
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
      const pid = child?.pid;
      if (pid && pid > 1) {
        // Kill before yielding: exit of the leader must not leave a live helper behind.
        try { process.kill(-pid, "SIGKILL"); } catch { child?.kill("SIGKILL"); }
      }
      child?.stdin.destroy(); child?.stdout.destroy(); buffer.clear();
      transport.onclose?.();
    },
  };
  return transport;
}

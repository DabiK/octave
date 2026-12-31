import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocketServer } from "ws";
import type { SessionLog } from "../session-log.ts";
import { authorizeUpgrade } from "./authorize.ts";
import { publishEngine } from "./discovery.ts";
import type { EngineHub, EnginePeer } from "./hub.ts";

export async function startEngineServer(hub: EngineHub, log: SessionLog, options: { port?: number; allowedOrigins?: readonly string[] } = {}) {
  const token = randomBytes(32).toString("hex");
  log.addSecrets([token]);
  const server = createServer((_request, response) => { response.writeHead(404).end(); });
  // 12 MiB of files encode to 16 MiB, plus the message and JSON envelope.
  const wsOptions = { noServer: true, closeTimeout: 1000, maxPayload: 20 * 1024 * 1024 };
  const sockets = new WebSocketServer(wsOptions);
  let closing: Promise<void> | undefined;
  let path: string | undefined;
  const close = (reason: string): Promise<void> => closing ??= (async () => {
    const stopped = new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
    hub.close(reason);
    const disconnected = new Promise<void>(resolve => sockets.close(() => resolve()));
    try { if (path) rmSync(path, { force: true }); }
    finally { await Promise.all([stopped, disconnected]); }
  })();
  try {
    const listening = once(server, "listening");
    server.listen(options.port ?? 0, "127.0.0.1");
    await listening;
    const address = server.address() as AddressInfo;
    const port = address.port;
    const url = `ws://${address.address}:${port}/`;
    server.on("upgrade", (request, socket, head) => {
      const auth = authorizeUpgrade(request, { token, port, allowedOrigins: options.allowedOrigins });
      if (!auth.ok) {
        socket.on("error", () => socket.destroy());
        socket.end(`HTTP/1.1 ${auth.status} ${{ 400: "Bad Request", 401: "Unauthorized", 403: "Forbidden" }[auth.status]}\r\nConnection: close\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: ${Buffer.byteLength(auth.reason)}\r\n\r\n${auth.reason}`,
          () => socket.destroy());
        return;
      }
      sockets.handleUpgrade(request, socket, head, ws => {
        const peer: EnginePeer = {
          replayJsonl: auth.replayJsonl,
          send(json) { if (ws.readyState !== ws.OPEN) throw new Error("Connection closed."); ws.send(json); },
          close(code, reason) { ws.close(code, reason); },
          buffered: () => ws.bufferedAmount,
        };
        ws.on("close", () => hub.detach(peer));
        ws.on("error", () => { hub.detach(peer); ws.terminate(); });
        ws.on("message", (data, binary) => hub.handle(peer, binary ? "" : data.toString()));
        try { hub.attach(peer, auth.since); }
        catch { hub.detach(peer); ws.close(1011, "Could not replay the log."); }
      });
    });
    path = publishEngine(log.directory, { pid: process.pid, sessionId: log.identity.sessionId, url, token, startedAt: new Date().toISOString() });
    return { address, path, url, close };
  } catch (error) {
    await close("Engine startup interrupted.");
    throw error;
  }
}

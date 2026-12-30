// Côté app. La page ne reçoit que des capacités locales. Même le choix du programme distant est fixe.
import { spawn } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer } from "ws";
import { checkHost, sshEnvironment, sshProgram, unattendedSsh } from "../../src/move/ssh.ts";
import { allowed, engineId, opens, PAYLOAD, QUEUE, receive, record, send, sessionId, upgradeKey } from "./remote-wire.ts";
import type { Packet } from "./remote-wire.ts";

// Sans la sonde, une vieille version risquerait d'envoyer « move » au modèle. Pas d'agent ni de port transféré.
const COMMAND = `exec sh -c 'PATH="$PATH:$HOME/.local/bin:/usr/local/bin"; export PATH
[ "$(id -u)" -gt 0 ] || exit 98
octave --help 2>/dev/null | grep -q "octave move" || exit 97
exec octave move --receive bridge'`;
const LOST = "SSH connection lost. Check the remote session before trying again.";
const LIMIT = 64;
const wsOptions = { noServer: true, maxPayload: PAYLOAD, closeTimeout: 1000 };

function connect(host: string, env: NodeJS.ProcessEnv, forget: () => void) {
  const child = spawn(sshProgram(), ["-T", ...unattendedSsh,
    "-o", "ConnectTimeout=20", "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=3", checkHost(host), COMMAND],
    { env, windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
  const calls = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>(), channels = new Map<number, WebSocket>();
  let sequence = 0, closed = false;
  function close(): void {
    if (closed) return;
    closed = true;
    forget();
    child.stdin.destroy(); child.stdout.destroy(); child.kill();
    for (const call of calls.values()) call.reject(new Error(LOST));
    calls.clear();
    // Le client refait son handshake avec son dernier `since`. Ni commandes ni POST ne sont remis en file ici.
    for (const channel of channels.values()) channel.terminate();
    channels.clear();
  }
  function write(packet: Packet, source?: WebSocket): void {
    if (closed) return;
    try {
      if (!send(child.stdin, packet) && source && !source.isPaused) {
        source.pause();
        child.stdin.once("drain", () => source.resume());
      }
    } catch { close(); }
  }
  child.once("error", close).once("close", close);
  child.stdin.on("error", close);
  void receive(child.stdout, packet => {
    const { id } = packet;
    if (packet.type === "reply") {
      const call = calls.get(id);
      if (!call) return;
      calls.delete(id);
      if (typeof packet.error === "string") call.reject(new Error(packet.error.slice(0, 1024)));
      else call.resolve(packet.value);
      return;
    }
    const socket = channels.get(id);
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    if (packet.type === "close") socket.close();
    else if (packet.type === "data" && typeof packet.text === "string" && socket.bufferedAmount < QUEUE) socket.send(packet.text);
    else socket.terminate();
  }).then(close, close);
  return {
    close,
    async request(path: string, body: Record<string, unknown>, session: string) {
      if (calls.size >= LIMIT) throw new Error("Too many pending remote requests.");
      const id = ++sequence, timer = setTimeout(close, 120_000);
      try {
        return await new Promise<unknown>((resolve, reject) => {
          calls.set(id, { resolve, reject });
          write({ type: "call", id, path, body, session });
        });
      } finally { clearTimeout(timer); }
    },
    join(socket: WebSocket, session: string, since: number) {
      socket.on("error", () => socket.terminate());
      if (channels.size >= LIMIT || closed) return socket.terminate();
      const id = ++sequence;
      channels.set(id, socket);
      socket.on("message", (data, binary) => {
        if (binary) socket.terminate();
        else write({ type: "data", id, text: data.toString() }, socket);
      });
      socket.once("close", () => { if (channels.delete(id)) write({ type: "close", id }); });
      write({ type: "open", id, session, since });
    },
  };
}

interface Grant { host: string; env: NodeJS.ProcessEnv; token: string; session: string }
export class RemoteFleet {
  private readonly tunnels = new Map<string, ReturnType<typeof connect>>();
  private readonly grants = new Map<string, Grant>();
  private readonly server = new WebSocketServer(wsOptions);

  private tunnel(host: string, env: NodeJS.ProcessEnv) {
    let held = this.tunnels.get(host);
    if (!held) {
      held = connect(host, env, () => this.tunnels.delete(host));
      this.tunnels.set(host, held);
    }
    return held;
  }

  async request(host: string, environment: NodeJS.ProcessEnv, path: string, body: Record<string, unknown>, session = ""): Promise<unknown> {
    if (!allowed(path, body, session)) throw new Error("Invalid remote request.");
    const env = sshEnvironment(environment), tunnel = this.tunnel(host, env);
    const reply = await tunnel.request(path, body, session);
    if (!opens(path, body)) return reply;
    if (!record(reply) || !engineId(reply.engine) || !sessionId(reply.session) || (path === "/api/attach") !== (reply.session === "") ||
      path === "/api/start" && body.live !== undefined && reply.session !== body.live) throw new Error("Invalid remote session.");
    if (this.tunnels.get(host) !== tunnel) throw new Error(LOST);
    const url = `/remote/${randomBytes(16).toString("hex")}`, token = randomBytes(32).toString("hex");
    this.grants.set(url, { host, env, token, session: reply.session });
    if (this.grants.size > 256) this.grants.delete(this.grants.keys().next().value!);
    return { session: reply.session, engine: reply.engine, url, token };
  }

  /** Le serveur de la page a déjà contrôlé Host et Origin. L'adresse ne choisit ni l'hôte ni la session. */
  upgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void {
    const key = upgradeKey(request.url), grant = key && this.grants.get(key.path);
    socket.on("error", () => socket.destroy());
    if (!key || !grant || !timingSafeEqual(Buffer.from(grant.token), Buffer.from(key.token))) {
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n", () => socket.destroy());
      return;
    }
    this.server.handleUpgrade(request, socket, head, ws => {
      try { this.tunnel(grant.host, grant.env).join(ws, grant.session, key.since); }
      catch { ws.terminate(); }
    });
  }

  /** Redémarrage demandé : garder les autorisations du navigateur, pas le processus SSH. */
  disconnect(host: string): void { this.tunnels.get(host)?.close(); }

  close(host?: string): void {
    for (const [url, grant] of this.grants) if (host === undefined || grant.host === host) this.grants.delete(url);
    for (const [name, tunnel] of this.tunnels) if (host === undefined || name === host) tunnel.close();
  }
}

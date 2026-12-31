import { EventEmitter, once } from "node:events";
import { registerHooks } from "node:module";
import { after } from "node:test";

// Intercepte aussi le premier import : le manifeste ne doit même pas charger le SDK.
const sdk = "@whiskeysockets/baileys", loads: string[] = [], created = new EventEmitter();
const bot = "11111111111@s.whatsapp.net", dm = "22222222222@lid";
const self = { id: "11111111111:3@s.whatsapp.net", lid: "99999999999:3@lid" };
const accounts = new Map<string, typeof self>();
class Socket {
  ev = new EventEmitter();
  user = self;
  closed = false;
  revoked = false;
  sent: unknown[] = [];
  end() { this.closed = true; }
  async logout() { this.revoked = true; this.close(401); }
  async sendMessage(to: string, body: { text: string }) { this.sent.push({ to, body }); return {}; }
  open() { this.ev.emit("connection.update", { connection: "open" }); }
  close(statusCode: number) { this.ev.emit("connection.update", { connection: "close", lastDisconnect: { error: { output: { statusCode }, message: "PRIVATE" } } }); }
  push(messages: unknown[], type = "notify") { this.ev.emit("messages.upsert", { type, messages }); }
}
const fake = {
  async useMultiFileAuthState(directory: string) {
    const state = { creds: { me: accounts.get(directory) }, keys: {} };
    return { state, async saveCreds() { if (state.creds.me) accounts.set(directory, state.creds.me); } };
  },
  makeWASocket(options: { auth: { creds: { me?: typeof self } }; syncFullHistory: boolean; markOnlineOnConnect: boolean; shouldSyncHistoryMessage(): boolean }) {
    const socket = new Socket();
    socket.ev.on("creds.update", data => Object.assign(options.auth.creds, data));
    created.emit("socket", socket, options);
    return socket;
  }
};
Object.assign(globalThis, { octaveWhatsAppFake: fake });
const hooks = registerHooks({ resolve(name, context, next) {
  if (name !== sdk && name !== "qrcode") return next(name, context);
  loads.push(name);
  const source = name === sdk ? "export const { makeWASocket, useMultiFileAuthState } = globalThis.octaveWhatsAppFake; export default makeWASocket;"
    : 'export async function toDataURL(value) { return "data:image/png;base64," + value; } export default { toDataURL };';
  return { shortCircuit: true, url: `data:text/javascript,${encodeURIComponent(source)}` };
} });
after(() => { hooks.deregister(); Reflect.deleteProperty(globalThis, "octaveWhatsAppFake"); });

export { accounts, bot, dm, loads, self };
export function nextSocket() { return once(created, "socket", { signal: AbortSignal.timeout(5_000) }); }

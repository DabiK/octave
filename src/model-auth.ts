import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, writeFileSync, renameSync, unlinkSync, linkSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import lockfile from "proper-lockfile";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { CredentialStore, Credential, LoginOptions, AuthOperationOptions } from "@earendil-works/pi-ai";
import { AgentRunError } from "./agent-run.ts";

/** Harness-owned store, separate from Pi and Codex accounts. Tokens never enter session logs. */
export function modelAuthDirectory(): string { return process.env.HARNESS_AUTH_DIR?.trim() || join(homedir(), ".harness"); }

export async function createModelAuth(directory = modelAuthDirectory()):
Promise<{ credentials: CredentialStore; login: LoginOptions }> {
  try {
    const root = resolve(directory);
    mkdirSync(root, { recursive: true, mode: 0o700 });
    const dir = lstatSync(root);
    if (!dir.isDirectory() || dir.isSymbolicLink() || (process.platform !== "win32" &&
      ((dir.mode & 0o077) !== 0 || process.getuid && dir.uid !== process.getuid()))) throw new Error("private directory required");
    const checkFile = (path: string) => {
      try {
        const stat = lstatSync(path);
        if (!stat.isFile() || stat.isSymbolicLink() || (process.platform !== "win32" &&
          ((stat.mode & 0o077) !== 0 || process.getuid && stat.uid !== process.getuid()))) throw new Error("private file required");
        return true;
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; return false; }
    };
    const createPrivateFile = (path: string, value: string) => {
      if (checkFile(path)) return;
      const temporary = join(root, `init-${randomUUID()}.tmp`);
      try {
        writeFileSync(temporary, value, { flag: "wx", mode: 0o600 });
        try { linkSync(temporary, path); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
        checkFile(path);
      } finally { unlinkSync(temporary); }
    };
    const authPath = join(root, "auth.json");
    createPrivateFile(authPath, "{}");
    const read = (): Record<string, Credential> => {
      checkFile(authPath);
      const data: unknown = JSON.parse(readFileSync(authPath, "utf8"));
      if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("invalid auth store");
      for (const value of Object.values(data)) {
        if (!value || typeof value !== "object" || !("type" in value) ||
          (value.type !== "api_key" && value.type !== "oauth")) throw new Error("invalid credential");
      }
      return data as Record<string, Credential>;
    };
    const write = (data: Record<string, Credential>) => {
      const temporary = join(root, `auth-${randomUUID()}.tmp`);
      try {
        writeFileSync(temporary, JSON.stringify(data), { flag: "wx", mode: 0o600 });
        renameSync(temporary, authPath);
      } finally { try { unlinkSync(temporary); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; } }
    };
    async function locked<T>(operation: (check: () => void) => Promise<T>, options?: AuthOperationOptions): Promise<T> {
      let release: (() => Promise<void>) | undefined;
      let compromised: Error | undefined;
      const deadline = Date.now() + 30_000;
      while (!release) {
        options?.signal?.throwIfAborted();
        try { release = await lockfile.lock(authPath, { stale: 30_000, retries: 0, onCompromised: error => { compromised = error; } }); }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ELOCKED" || Date.now() >= deadline) throw error;
          await delay(100, undefined, { signal: options?.signal });
        }
      }
      try {
        options?.signal?.throwIfAborted();
        const check = () => { if (compromised) throw compromised; };
        const result = await operation(check);
        check();
        return result;
      } finally { await release(); }
    }
    const credentials: CredentialStore = {
      async read(provider, options) { options?.signal?.throwIfAborted(); return read()[provider]; },
      async list(options) { options?.signal?.throwIfAborted(); return Object.entries(read()).map(([providerId, value]) => ({ providerId, type: value.type })); },
      modify(provider, fn, options) { return locked(async check => {
        const data = read();
        const next = await fn(data[provider]);
        options?.signal?.throwIfAborted();
        check();
        if (next !== undefined) { data[provider] = next; write(data); }
        return data[provider];
      }, options); },
      delete(provider, options) { return locked(async () => { const data = read(); delete data[provider]; write(data); }, options); },
    };
    await credentials.list();
    return { credentials, login: { agentName: "Harness", getDeviceId() {
      const path = join(root, "device-id");
      try {
        createPrivateFile(path, randomUUID());
        const id = readFileSync(path, "utf8").trim();
        if (!/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(id)) throw new Error("invalid host ID");
        return id;
      } catch { throw new AgentRunError("Identifiant d'installation Harness illisible. Vérifiez HARNESS_AUTH_DIR (dossier 0700, fichiers 0600)."); }
    } } };
  } catch { throw new AgentRunError("Stockage de connexion Harness indisponible. Vérifiez HARNESS_AUTH_DIR (dossier 0700, fichiers 0600)."); }
}

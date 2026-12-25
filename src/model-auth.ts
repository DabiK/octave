import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync, renameSync, unlinkSync, linkSync } from "node:fs";
import type { Stats } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import lockfile from "proper-lockfile";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import type { CredentialStore, Credential, LoginOptions, AuthOperationOptions } from "@earendil-works/pi-ai";
import { AgentRunError } from "./agent-run.ts";

/** Harness-owned store, separate from Pi and Codex accounts. Tokens never enter session logs. */
export function modelAuthDirectory(): string { return process.env.HARNESS_AUTH_DIR?.trim() || join(homedir(), ".harness"); }

const storageError = () => new AgentRunError("Harness credential storage unavailable. Check HARNESS_AUTH_DIR permissions (directory 0700, files 0600).");
export class ModelAuthDirectoryError extends AgentRunError {}
function authRoot(directory: string): string {
  if (!isAbsolute(directory)) throw new ModelAuthDirectoryError("HARNESS_AUTH_DIR must be an absolute path.");
  return resolve(directory);
}
function checkDirectory(dir: Stats): void {
  if (!dir.isDirectory() || (process.platform !== "win32" &&
    ((dir.mode & 0o077) !== 0 || process.getuid && dir.uid !== process.getuid()))) {
    throw new ModelAuthDirectoryError("Harness credential storage unavailable.");
  }
}

/** Un lancement ponctuel avec une clé d'environnement peut se passer de créer le store. */
export function hasModelAuth(directory: string): boolean {
  const root = authRoot(directory);
  try {
    const dir = lstatSync(root, { throwIfNoEntry: false });
    if (dir?.isDirectory()) checkDirectory(dir);
    return existsSync(join(root, "auth.json"));
  } catch (error) { if (error instanceof ModelAuthDirectoryError) throw error; throw storageError(); }
}

const credentialMetadata = new Set(["type", "expires", "scopes", "clientId"]);
export async function createModelAuth(directory = modelAuthDirectory(), onSecrets?: (values: readonly string[]) => void, { oauthOnly = false } = {}):
Promise<{ credentials: CredentialStore; account(provider: string): string | undefined; login: LoginOptions; oauthOnly: boolean }> {
  const root = authRoot(directory);
  try {
    mkdirSync(root, { recursive: true, mode: 0o700 });
    checkDirectory(lstatSync(root));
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
    // Jetons et clés, imbriqués compris ; une chaîne courte (offre, région) n'est pas un secret et masquerait du texte ordinaire.
    const secretsOf = (value: unknown): string[] => typeof value === "string" ? (value.length >= 12 ? [value] : [])
      : value && typeof value === "object" ? Object.entries(value).flatMap(([name, item]) => credentialMetadata.has(name) ? [] : secretsOf(item)) : [];
    const report = (data: Record<string, Credential>) => {
      if (!onSecrets) return;
      const values = secretsOf(data);
      if (values.length) onSecrets(values);
    };
    const read = (): Record<string, Credential> => {
      try {
        checkFile(authPath);
        const data: unknown = JSON.parse(readFileSync(authPath, "utf8"));
        if (!data || typeof data !== "object" || Array.isArray(data)) throw storageError();
        for (const value of Object.values(data)) {
          if (!value || typeof value !== "object" || !("type" in value) ||
            (value.type !== "api_key" && value.type !== "oauth")) throw storageError();
        }
        const credentials = data as Record<string, Credential>;
        report(credentials);
        return credentials;
      } catch { throw storageError(); }
    };
    const write = (data: Record<string, Credential>) => {
      const temporary = join(root, `auth-${randomUUID()}.tmp`);
      try {
        writeFileSync(temporary, JSON.stringify(data), { flag: "wx", mode: 0o600 });
        renameSync(temporary, authPath);
        report(data);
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
    // Le mode ChatGPT ne présente jamais une clé stockée à Pi, même après /logout.
    const visible = (value?: Credential) => oauthOnly && value?.type !== "oauth" ? undefined : value;
    const credentials: CredentialStore = {
      async read(provider, options) { options?.signal?.throwIfAborted(); return visible(read()[provider]); },
      async list(options) { options?.signal?.throwIfAborted(); return Object.entries(read()).filter(([, value]) => visible(value)).map(([providerId, value]) => ({ providerId, type: value.type })); },
      modify(provider, fn, options) { return locked(async check => {
        const data = read();
        const next = await fn(visible(data[provider]));
        options?.signal?.throwIfAborted();
        check();
        if (next !== undefined) { data[provider] = next; write(data); }
        return visible(data[provider]);
      }, options); },
      delete(provider, options) { return locked(async () => { const data = read(); if (!visible(data[provider])) return; delete data[provider]; write(data); }, options); },
    };
    await credentials.list();
    /** Compte ou clé en place, relu sur disque : une autre session a pu le changer. Un jeton renouvelé garde le même compte.
     *  La connexion ChatGPT d'`openai` ne nomme pas le compte : le client émis à chaque connexion en tient lieu. */
    const account = (provider: string) => {
      try { const stored = visible(read()[provider]); return stored?.type === "oauth" ? String(stored.accountId ?? stored.clientId ?? "") : stored?.key; }
      catch { return undefined; }
    };
    return { credentials, account, oauthOnly, login: { agentName: "Harness", getDeviceId() {
      const path = join(root, "device-id");
      try {
        createPrivateFile(path, randomUUID());
        const id = readFileSync(path, "utf8").trim();
        if (!/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(id)) throw new Error("invalid host ID");
        return id;
      } catch { throw new AgentRunError("Could not read the Harness installation ID. Check HARNESS_AUTH_DIR permissions (directory 0700, files 0600)."); }
    } } };
  } catch (error) { if (error instanceof ModelAuthDirectoryError) throw error; throw storageError(); }
}

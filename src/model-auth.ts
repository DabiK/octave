import { createHash, randomUUID } from "node:crypto";
import { existsSync, lstatSync, readFileSync, writeFileSync, rmSync, unlinkSync } from "node:fs";
import { ensurePrivateDirectory, privateEntry, publishPrivate } from "./private-entry.ts";
import { setTimeout as delay } from "node:timers/promises";
import lockfile from "proper-lockfile";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import type { CredentialStore, Credential, LoginOptions, AuthOperationOptions } from "@earendil-works/pi-ai";
import { AgentRunError } from "./agent-run.ts";

/** Harness-owned store, separate from Pi and Codex accounts. Tokens never enter session logs. */
export function modelAuthDirectory(): string { return process.env.HARNESS_AUTH_DIR?.trim() || join(homedir(), ".harness"); }

const permissions = process.platform === "win32" ? "user-owned files and directories, private inheritable NTFS ACLs, no links" : "directory 0700, files 0600";
const storageError = () => new AgentRunError(`Harness credential storage unavailable. Check HARNESS_AUTH_DIR permissions (${permissions}).`);
export class ModelAuthDirectoryError extends AgentRunError {}
function authRoot(directory: string): string {
  if (!isAbsolute(directory)) throw new ModelAuthDirectoryError("HARNESS_AUTH_DIR must be an absolute path.");
  return resolve(directory);
}
function checkDirectory(root: string): void {
  try { privateEntry(root, true); }
  catch { throw new ModelAuthDirectoryError("Harness credential storage unavailable."); }
}

/** Un lancement ponctuel avec une clé d'environnement peut se passer de créer le store. */
export function hasModelAuth(directory: string): boolean {
  const root = authRoot(directory);
  try {
    const dir = lstatSync(root, { throwIfNoEntry: false });
    if (dir?.isDirectory() || dir?.isSymbolicLink()) checkDirectory(root);
    return existsSync(join(root, "auth.json"));
  } catch (error) { if (error instanceof ModelAuthDirectoryError) throw error; throw storageError(); }
}

function readCredentials(root: string): Record<string, Credential> {
  const authPath = join(root, "auth.json");
  try {
    checkDirectory(root);
    privateEntry(authPath, false);
    const data: unknown = JSON.parse(readFileSync(authPath, "utf8"));
    if (!data || typeof data !== "object" || Array.isArray(data)) throw storageError();
    for (const value of Object.values(data)) {
      if (!value || typeof value !== "object" || !("type" in value) ||
        (value.type !== "api_key" && value.type !== "oauth")) throw storageError();
    }
    return data as Record<string, Credential>;
  } catch { throw storageError(); }
}

/** Pi reçoit un nouveau client à chaque connexion ChatGPT directe et le garde au renouvellement.
 * Son empreinte locale lie une présélection à la connexion, sans publier d’identifiant dans les réglages. */
export function chatGPTConnection(directory: string): string | undefined {
  try {
    const stored = readCredentials(authRoot(directory)).openai;
    if (stored?.type === "oauth" && typeof stored.clientId === "string" && stored.clientId)
      return createHash("sha256").update(stored.clientId).digest("hex");
  } catch { /* Pas de présélection si le stockage est indisponible. */ }
}

/** Les deux connexions ChatGPT, seules visibles en mode ChatGPT. */
export const CHATGPT_LOGINS: readonly string[] = ["openai", "openai-codex"];
/** Champs publics des identifiants. Pi range avec la connexion Copilot les modèles du compte : les masquer effacerait leur nom partout. */
const credentialMetadata = new Set(["type", "expires", "scopes", "clientId", "availableModelIds", "availableClassifierModelIds", "enterpriseUrl"]);
export async function createModelAuth(directory = modelAuthDirectory(), onSecrets?: (values: readonly string[]) => void, { oauthOnly = false } = {}):
Promise<{ credentials: CredentialStore; account(provider: string): string | undefined; copilotModels(): readonly string[] | undefined; login: LoginOptions; oauthOnly: boolean }> {
  const root = authRoot(directory);
  try {
    if (lstatSync(root, { throwIfNoEntry: false })?.isDirectory()) checkDirectory(root);
    else ensurePrivateDirectory(root);
    const checkFile = (path: string) => privateEntry(path, false, true);
    const createPrivateFile = (path: string, value: string) => {
      if (checkFile(path)) return;
      const temporary = join(root, `init-${randomUUID()}.tmp`);
      try {
        writeFileSync(temporary, value, { flag: "wx", mode: 0o600 });
        try { publishPrivate(temporary, path, false); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
        checkFile(path);
      } finally { rmSync(temporary, { force: true }); }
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
      const credentials = readCredentials(root);
      report(credentials);
      return credentials;
    };
    const write = (data: Record<string, Credential>) => {
      const temporary = join(root, `auth-${randomUUID()}.tmp`);
      try {
        checkDirectory(root);
        privateEntry(authPath, false);
        writeFileSync(temporary, JSON.stringify(data), { flag: "wx", mode: 0o600 });
        publishPrivate(temporary, authPath, true);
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
    // Le mode ChatGPT ne présente jamais à Pi une clé stockée ni une autre connexion, même après /logout.
    const visible = (provider: string, value?: Credential) => oauthOnly && (value?.type !== "oauth" || !CHATGPT_LOGINS.includes(provider)) ? undefined : value;
    const credentials: CredentialStore = {
      async read(provider, options) { options?.signal?.throwIfAborted(); return visible(provider, read()[provider]); },
      async list(options) { options?.signal?.throwIfAborted(); return Object.entries(read()).filter(([providerId, value]) => visible(providerId, value)).map(([providerId, value]) => ({ providerId, type: value.type })); },
      modify(provider, fn, options) { return locked(async check => {
        const data = read();
        const next = await fn(visible(provider, data[provider]));
        options?.signal?.throwIfAborted();
        check();
        if (next !== undefined) { data[provider] = next; write(data); }
        return visible(provider, data[provider]);
      }, options); },
      delete(provider, options) { return locked(async () => { const data = read(); if (!visible(provider, data[provider])) return; delete data[provider]; write(data); }, options); },
    };
    await credentials.list();
    /** Compte ou clé en place, relu sur disque : une autre session a pu le changer. Un jeton renouvelé garde le même compte.
     *  La connexion ChatGPT d'`openai` ne nomme pas le compte : le client émis à chaque connexion en tient lieu.
     *  Celle de Copilot non plus : le jeton GitHub, qui ne change qu'à la connexion, en tient lieu. */
    const account = (provider: string) => {
      try { const stored = visible(provider, read()[provider]); return stored?.type === "oauth" ? String(stored.accountId ?? stored.clientId ?? (provider === "github-copilot" ? stored.refresh : "")) : stored?.key; }
      catch { return undefined; }
    };
    /** Relus sur disque, comme le compte. Sans connexion lisible, aucun modèle n'est ouvert. */
    const copilotModels = (): readonly string[] | undefined => {
      try {
        const stored = visible("github-copilot", read()["github-copilot"]), ids: unknown = stored?.type === "oauth" ? stored.availableModelIds : [];
        return Array.isArray(ids) ? ids.map(String) : undefined;
      } catch { return []; }
    };
    return { credentials, account, copilotModels, oauthOnly, login: { agentName: "Octave", getDeviceId() {
      const path = join(root, "device-id");
      try {
        checkDirectory(root);
        createPrivateFile(path, randomUUID());
        const id = readFileSync(path, "utf8").trim();
        if (!/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(id)) throw new Error("invalid host ID");
        return id;
      } catch { throw new AgentRunError(`Could not read the Harness installation ID. Check HARNESS_AUTH_DIR permissions (${permissions}).`); }
    } } };
  } catch (error) { if (error instanceof ModelAuthDirectoryError) throw error; throw storageError(); }
}

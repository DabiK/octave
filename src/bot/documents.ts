// Le canal Python apporte des octets, jamais un chemin à ouvrir par le service.
import { AgentRunError } from "../agent-run.ts";
import type { DocumentFile, FileSupport } from "../connectors/contract.ts";
import { maskCredentialPatterns } from "../secrets.ts";
import type { BotStore } from "./store.ts";

export const MAX_FILES = 5, TOTAL_BYTES = 5 * 1024 * 1024;
const TYPES: ReadonlyMap<string, string> = new Map(Object.entries({
  csv: "text/csv", txt: "text/plain", md: "text/markdown", json: "application/json", pdf: "application/pdf", zip: "application/zip",
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", mp3: "audio/mpeg", mp4: "video/mp4",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
}));
const unsafe = /[\p{Cc}\p{Cf}\p{Cs}<>:"/\\|?*]|^\.|[. ]$|^(?:id_(?:rsa|ed25519|dsa|ecdsa)|credentials|creds\.json|secrets?|bot\.db|events\.jsonl|auth\.json)(?:[.-]|$)|\.(?:env|key|pem|p12|pfx|kdbx)$/iu;
const credentials = /-----BEGIN [^\n]{0,64}PRIVATE KEY-----|\b\d{3,20}:[\w-]{30,100}/;

export function decodeFiles(input: unknown, caption: string, support: FileSupport, mask: (text: string) => string): DocumentFile[] {
  const check = (text: string) => {
    if (credentials.test(text) || maskCredentialPatterns(text) !== text || mask(text) !== text)
      throw new AgentRunError("Files and captions must not contain credentials or secrets.");
  };
  check(caption);
  if (!Array.isArray(input) || !input.length || input.length > MAX_FILES) throw new AgentRunError(`Provide 1 to ${MAX_FILES} files.`);
  let remaining = TOTAL_BYTES;
  return input.map(item => {
    const { name, data } = item ?? {};
    if (typeof name !== "string" || !name || name !== name.trim() || Buffer.byteLength(name) > 180 || unsafe.test(name))
      throw new AgentRunError("Use a safe file name without a path (up to 180 UTF-8 bytes). Do not send credentials.");
    const limit = Math.min(remaining, support.maxBytes);
    if (typeof data !== "string" || !data.length || data.length > 4 * Math.ceil(limit / 3))
      throw new AgentRunError(`Send non-empty files, up to ${support.maxBytes} bytes each and ${TOTAL_BYTES} bytes in total.`);
    const bytes = Buffer.from(data, "base64");
    if (!bytes.length || bytes.length > limit || bytes.toString("base64") !== data) throw new AgentRunError("Invalid file data or size.");
    remaining -= bytes.length;
    check(name);
    check(bytes.toString("utf8"));
    const mime = name.includes(".") && TYPES.get(name.split(".").at(-1)!.toLowerCase()) || "application/octet-stream";
    return { name, mime, size: bytes.length, bytes };
  });
}

/** Même transaction que le message. Limiter aussi les petits fichiers quand la ligne reste hors connexion. */
export function queueFiles(store: BotStore, id: string, files: DocumentFile[]): void {
  const queued = store.get<{ n: number; bytes: number }>("SELECT count(*) AS n, total(length(bytes)) AS bytes FROM outbound_files")!;
  if (queued.n + files.length > 50 || files.reduce((n, file) => n + file.size, queued.bytes) > 4 * TOTAL_BYTES)
    throw new AgentRunError("Too many files are waiting. Check the connection and wait for delivery.");
  files.forEach(({ bytes }, position) => store.insert("outbound_files", { message: id, position, bytes }));
}

export type FileInfo = Omit<DocumentFile, "bytes">;
export const metadata = (files: string): FileInfo[] => JSON.parse(files);

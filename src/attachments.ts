import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MAX_ATTACHMENTS, MAX_ATTACHMENT_BYTES, type Attachment } from "../gui/attachments.ts";

export type { Attachment };

export function validAttachments(value: unknown): value is Attachment[] {
  if (!Array.isArray(value) || !value.length || value.length > MAX_ATTACHMENTS) return false;
  let remaining = MAX_ATTACHMENT_BYTES;
  for (const file of value) {
    if (!file || typeof file.name !== "string" || !file.name.trim() || file.name === "." || file.name === ".."
      || /[\/\\\x00-\x1f\x7f]/.test(file.name) || Buffer.byteLength(file.name) > 240 || typeof file.data !== "string") return false;
    if (file.data.length > 4 * Math.ceil(remaining / 3)) return false;
    const bytes = Buffer.from(file.data, "base64");
    if (bytes.length > remaining || bytes.toString("base64") !== file.data) return false;
    remaining -= bytes.length;
  }
  return true;
}

/** The directory is random and can change across resume; deduplicate by the original request. */
export function bundleId(text: string, files: Attachment[]): string {
  return createHash("sha256").update(JSON.stringify([text, ...files.map(file => [file.name, file.data])])).digest("hex");
}

/** A new private directory per request. Never overwrite an existing file, including duplicate basenames. */
export function saveAttachments(root: string, text: string, files: Attachment[]) {
  const directory = mkdtempSync(join(root, "attachments-"));
  const discard = () => rmSync(directory, { recursive: true, force: true });
  try {
    const names = files.map(({ name, data }, index) => {
      const filename = `${index + 1}-${name}`;
      writeFileSync(join(directory, filename), data, { flag: "wx", mode: 0o600, encoding: "base64", flush: true });
      return filename;
    });
    const summary = [text, `Attached files: ${JSON.stringify(names)}`].filter(Boolean).join("\n\n");
    const prompt = `${summary}\nAttachment directory: ${JSON.stringify(directory)}`;
    return { prompt, display: [text, `Attached files: ${files.map(file => file.name).join(", ")}`].filter(Boolean).join("\n\n"), discard };
  } catch (error) { discard(); throw error; }
}

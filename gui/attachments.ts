/** Raw base64 (no data URL prefix). Limits apply to the entire message before encoding. */
export interface Attachment { name: string; data: string }
export const MAX_ATTACHMENTS = 8;
export const MAX_ATTACHMENT_BYTES = 12 * 1024 * 1024;

export interface PreparedAttachment extends Attachment { digest: string }

/** Fingerprint before enabling Send so an immediate replay can confirm even an offline retry. */
export async function prepareAttachment(name: string, data: string): Promise<PreparedAttachment> {
  const bytes = new TextEncoder().encode(JSON.stringify([name, data]));
  const result = await crypto.subtle.digest("SHA-256", bytes);
  const digest = Array.from(new Uint8Array(result), byte => byte.toString(16).padStart(2, "0")).join("");
  return { name, data, digest };
}

import type { Attachment } from "./attachments.ts";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import type { ImageContent, TranscriptContext } from "@earendil-works/pi-ai";

// Même frontière que dans agent-resources : éviter les augmentations globales de messages de la CLI Pi.
interface PiImages {
  resizeImage(bytes: Uint8Array, mime: string, options: { maxWidth: number; maxHeight: number; maxBytes: number }):
    Promise<{ data: string; mimeType: string; width: number; height: number; originalWidth: number; originalHeight: number } | null>;
}

async function prepareImage(bytes: Buffer) {
  const mime = bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a" ? "image/png"
    : bytes.subarray(0, 3).toString("hex") === "ffd8ff" ? "image/jpeg" : undefined;
  if (!mime) throw new Error("Unrecognized image format. Provide a PNG or JPEG.");
  const { resizeImage }: PiImages = await import(import.meta.resolve("@earendil-works/pi-coding-agent"));
  return resizeImage(bytes, mime, { maxWidth: 2000, maxHeight: 2000, maxBytes: 2 * 1024 * 1024 });
}

/** Les pixels ne vivent que jusqu'au prochain appel de cet agent. Le transcript garde le reçu texte. */
export class ReplImages {
  private pending: { cell: string; image: ImageContent; tool?: string }[] = [];
  private user: ImageContent[] = [];
  enabled = false;

  async prepareUser(files: Attachment[]) {
    for (const file of files) {
      if (this.user.length === 4) break;
      try {
        const image = await prepareImage(Buffer.from(file.data, "base64"));
        if (image) this.user.push({ type: "image", data: image.data, mimeType: image.mimeType });
      } catch { /* Not a supported image: the original remains available to Python. */ }
    }
  }

  clearUser() { this.user = []; }
  get waiting() { return this.pending.some(entry => entry.tool !== undefined); }

  private count(cell: string) {
    return this.pending.filter(entry => entry.cell === cell || entry.tool !== undefined).length;
  }

  async add(path: unknown, cell: string, signal: AbortSignal) {
    if (!this.enabled) throw new Error("This model does not support images.");
    if (typeof path !== "string" || !path) throw new Error("Image path required.");
    if (this.count(cell) >= 4) throw new Error("Up to four images per model call.");
    const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      const info = await file.stat();
      if (!info.isFile() || info.size > 12 * 1024 * 1024) throw new Error("Image file must be 12 MiB or smaller.");
      const bytes = Buffer.alloc(info.size);
      let offset = 0;
      while (offset < bytes.length) {
        signal.throwIfAborted();
        const { bytesRead } = await file.read(bytes, offset, bytes.length - offset);
        if (!bytesRead) throw new Error("Image changed during reading.");
        offset += bytesRead;
      }
      const image = await prepareImage(bytes);
      signal.throwIfAborted();
      if (!image) throw new Error("Image unreadable or too large.");
      if (this.count(cell) >= 4) throw new Error("Up to four images per model call.");
      this.pending.push({ cell, image: { type: "image", data: image.data, mimeType: image.mimeType } });
      return { width: image.width, height: image.height, originalWidth: image.originalWidth, originalHeight: image.originalHeight };
    } finally { await file.close(); }
  }

  bind(cell: string, tool: string) {
    for (const entry of this.pending) if (entry.cell === cell) entry.tool = tool;
  }

  transfer(from: string, to: string) {
    let remaining = 4 - this.count(to);
    for (const entry of this.pending) if (entry.cell === from && !entry.tool && remaining-- > 0) entry.cell = to;
  }

  discard(cell: string) { this.pending = this.pending.filter(entry => entry.cell !== cell || entry.tool); }

  clear(boundOnly = false) { this.pending = boundOnly ? this.pending.filter(entry => !entry.tool) : []; }

  /** Même lot éphémère pour la requête et son éventuelle reprise après réduction. */
  take(): ((context: TranscriptContext) => TranscriptContext) | undefined {
    if (this.user.length) {
      const images = this.user;
      this.clearUser();
      return context => {
        const last = context.messages.at(-1);
        if (last?.role !== "user") return context;
        const blocks = typeof last.content === "string" ? [{ type: "text" as const, text: last.content }] : last.content;
        return { ...context, messages: [...context.messages.slice(0, -1), { ...last, content: [...blocks, ...images] }] };
      };
    }
    if (!this.waiting) return;
    const pending = this.pending.filter(entry => entry.tool);
    this.clear(true);
    return context => this.attach(context, pending);
  }

  private attach(context: TranscriptContext, pending: typeof this.pending): TranscriptContext {
    // Un identifiant peut être réutilisé dans un ancien tour.
    const messages = [...context.messages];
    for (let i = messages.length - 1; i >= 0; i--) {
      const msg = messages[i]!;
      if (msg.role === "assistant") break;
      if (msg.role !== "toolResult") continue;
      const images = pending.filter(p => p.tool === msg.toolCallId).map(p => p.image);
      if (images.length) messages[i] = { ...msg, content: [...msg.content, ...images] };
    }
    return { ...context, messages };
  }
}

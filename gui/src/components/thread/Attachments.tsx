import { useRef, useState } from "preact/hooks";
import { MAX_ATTACHMENTS, MAX_ATTACHMENT_BYTES, prepareAttachment } from "../../../attachments.ts";
import { parseSlash } from "../../lib/commands.ts";
import type { DraftAttachment } from "../../protocol/launcher.ts";
import { Close, File as FileIcon, Paperclip } from "../content/icons.tsx";

function readFile(file: File): Promise<DraftAttachment> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = reader.onabort = () => reject();
    reader.onload = () => {
      const url = String(reader.result);
      resolve(prepareAttachment(file.name, url.slice(url.lastIndexOf(",") + 1))
        .then(fileData => ({ ...fileData, type: file.type, size: file.size })));
    };
    reader.readAsDataURL(file);
  });
}

// Un changement de moteur démonte le compositeur. Ne garder les pièces que dans cet onglet, par session.
const drafts = new Map<string, DraftAttachment[]>();

export function useAttachments(disabled: boolean, session?: string) {
  const [files, setFiles] = useState<DraftAttachment[]>(() => session && drafts.get(session) || []);
  const [dragging, setDragging] = useState(false);
  const replace = (next: DraftAttachment[]) => {
    if (session) {
      if (next.length) drafts.set(session, next);
      else drafts.delete(session);
    }
    setFiles(next);
    setError(undefined);
  };
  const [reading, setReading] = useState(false);
  const [error, setError] = useState<string>();
  const locked = reading || disabled;
  const add = async (batch: File[]) => {
    if (!batch.length) return;
    if (locked) { setError("Please wait before attaching more files."); return; }
    if (files.length + batch.length > MAX_ATTACHMENTS) { setError(`Attach up to ${MAX_ATTACHMENTS} files per message.`); return; }
    if ([...files, ...batch].reduce((sum, file) => sum + file.size, 0) > MAX_ATTACHMENT_BYTES) {
      setError(`Attachments cannot exceed ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MiB in total.`);
      return;
    }
    setError(undefined);
    setReading(true);
    try { replace([...files, ...await Promise.all(batch.map(readFile))]); }
    catch { setError("Could not read the selected files. Please try again."); }
    finally { setReading(false); }
  };
  return {
    files, reading, locked, error, add, replace, dragging,
    dropZone: {
      onDragOver(event: DragEvent) {
        if (!event.dataTransfer?.types.includes("Files")) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = locked ? "none" : "copy";
        setDragging(!locked);
      },
      onDragLeave(event: DragEvent) {
        if (!(event.currentTarget as Element).contains(event.relatedTarget as Node | null)) setDragging(false);
      },
      onDrop(event: DragEvent) {
        setDragging(false);
        if (!event.dataTransfer?.types.includes("Files")) return;
        event.preventDefault();
        void add(Array.from(event.dataTransfer.files));
      },
    },
    paste(event: ClipboardEvent) {
      const batch = event.clipboardData?.files;
      if (!batch?.length) return;
      event.preventDefault();
      void add(Array.from(batch));
    },
    canSend(text: string, steering = false) {
      if (locked) return false;
      if (files.length && parseSlash(text)) { setError("Attachments cannot be sent with slash commands."); return false; }
      if (files.length && steering) { setError("Wait for the turn to end or remove the attachments to steer."); return false; }
      setError(undefined);
      return true;
    },
  };
}

type Props = { selection: ReturnType<typeof useAttachments> };

export function AttachButton({ selection }: Props) {
  const input = useRef<HTMLInputElement>(null);
  return <>
    <input ref={input} type="file" multiple hidden onChange={event => {
      void selection.add(Array.from(event.currentTarget.files ?? []));
      event.currentTarget.value = "";
    }} />
    <button type="button" class="icon-btn" aria-label="Attach files" title="Attach files, drop them here or paste an image"
      disabled={selection.locked} onClick={() => input.current?.click()}><Paperclip /></button>
  </>;
}

export function AttachmentList({ selection }: Props) {
  const { files, reading, locked, error, replace } = selection;
  return <>
    {error && <div class="notice bad-text" role="alert">{error}</div>}
    {reading && <div class="notice muted" role="status">Reading files…</div>}
    {files.length > 0 && <ul class="attachments" aria-label="Attachments">
      {files.map((file, index) => (
        <li key={index} title={file.name}>
          {/^image\/(png|jpeg|gif|webp|avif|bmp)$/.test(file.type)
            ? <img alt={`Preview of ${file.name}`} src={`data:${file.type};base64,${file.data}`} /> : <FileIcon />}
          <span class="ellipsis">{file.name}</span>
          <button type="button" class="icon-btn" disabled={locked} aria-label={`Remove ${file.name}`}
            onClick={() => replace(files.filter((_, i) => i !== index))}><Close /></button>
        </li>
      ))}
    </ul>}
  </>;
}

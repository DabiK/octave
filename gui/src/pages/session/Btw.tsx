import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { EngineClient } from "../../protocol/client.ts";
import type { AppState } from "../../store/state.ts";
import { useRequest } from "../../hooks/use-request.ts";
import { Markdown } from "../../components/content/Markdown.tsx";
import { Send } from "../../components/content/icons.tsx";
import "./btw.css";

export function Btw({ chat, client, live, visible, closeError, onEnd }: {
  chat: NonNullable<AppState["btw"]>; client: EngineClient; live: boolean; visible: boolean; closeError?: string; onEnd(): void;
}) {
  const request = useRequest(client);
  const [draft, setDraft] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const thread = useRef<HTMLDivElement>(null);
  useEffect(() => { if (visible) input.current?.focus(); }, [visible]);
  useLayoutEffect(() => {
    const log = thread.current;
    if (log) log.scrollTop = log.scrollHeight;
  }, [chat.items.length, chat.busy, visible]);
  const ready = live && !request.busy && !!draft.trim();
  const pending = useRef<{ text: string; noteId: string; reply: boolean } | undefined>(undefined);
  const forward = async (reply: boolean) => {
    if (!ready) return;
    const text = draft.trim();
    // En cas d'accusé perdu, un nouvel essai du même brouillon garde son identifiant.
    if (pending.current?.text !== text || pending.current.reply !== reply) pending.current = { text, reply, noteId: crypto.randomUUID() };
    if (await request.run({ type: "btw_forward", chat: chat.id, ...pending.current })) {
      pending.current = undefined;
      setDraft(current => current === draft ? "" : current);
      input.current?.focus();
    }
  };
  const send = async () => {
    if (!ready || chat.busy) return;
    if (await request.run({ type: "btw_send", chat: chat.id, text: draft.trim() })) {
      setDraft(current => current === draft ? "" : current);
      input.current?.focus();
    }
  };
  return (
    <section class="btw" aria-label="Ephemeral chat">
      <div class="btw-info sub">
        <span>Ephemeral · Only messages you forward appear in the main thread.</span>
        <button class="chip" aria-label="End side chat" title="End side chat and erase messages" onClick={onEnd}>End chat</button>
      </div>
      <div class="btw-thread" ref={thread} role="log" aria-label="Side chat">
        {!chat.items.length && <div class="sub">Ask a question about the main conversation.</div>}
        {chat.items.map(({ role, text, status }, index) => (
          <div key={index} class={`btw-${role}`}>
            {role === "assistant" ? <Markdown text={text} /> : role === "queued"
              ? <><strong role="status">{status === "overflow" ? "Not delivered · Context full. Resend a shorter message." : status === "delivered" ? "Delivered to main" : "Queued for main"}</strong><div>{text}</div></>
              : role === "error" ? <span role="alert" class="bad-text">{text}</span> : text}
          </div>
        ))}
        {chat.busy && <span class="sub" role="status">Thinking…</span>}
      </div>
      {(closeError || request.error) && <div class="notice bad-text" role="alert">{closeError || request.error}</div>}
      <div class="composer">
        <textarea aria-label="Side message" ref={input} rows={2} value={draft} placeholder="Ask a side question"
          onInput={event => setDraft(event.currentTarget.value)}
          onKeyDown={event => {
            if (event.key === "Enter" && !event.shiftKey && !event.isComposing) { event.preventDefault(); void send(); }
          }} />
        <div class="composer-bar">
          <span class="sub grow">{live ? "Enter asks BTW" : "Offline"}</span>
          <button class="chip" title="Forward a note without waking the main agent" disabled={!ready} onClick={() => forward(false)}>Send to main</button>
          <button class="chip" title="Request a reply in the main chat, even when idle" disabled={!ready} onClick={() => forward(true)}>Ask main</button>
          <button class="round primary" aria-label="Send side message" disabled={!ready || chat.busy} onClick={send}><Send /></button>
        </div>
      </div>
    </section>
  );
}

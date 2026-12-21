import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { EngineClient } from "../../protocol/client.ts";
import type { AppState } from "../../store/state.ts";
import { useRequest } from "../../hooks/use-request.ts";
import { Markdown } from "../../components/content/Markdown.tsx";
import { Send } from "../../components/content/icons.tsx";
import "./btw.css";

export function Btw({ chat, client, live, closeError }: {
  chat: NonNullable<AppState["btw"]>; client: EngineClient; live: boolean; closeError?: string;
}) {
  const request = useRequest(client);
  const [draft, setDraft] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const thread = useRef<HTMLDivElement>(null);
  useEffect(() => { input.current?.focus(); }, []);
  useLayoutEffect(() => {
    const log = thread.current;
    if (log) log.scrollTop = log.scrollHeight;
  }, [chat.items.length, chat.busy]);
  const ready = live && !request.busy && !chat.busy && !!draft.trim();
  const send = async () => {
    if (!ready) return;
    if (await request.run({ type: "btw_send", chat: chat.id, text: draft.trim() })) {
      setDraft(current => current === draft ? "" : current);
      input.current?.focus();
    }
  };
  return (
    <section class="btw" aria-label="Ephemeral chat">
      <div class="btw-info sub">Ephemeral · Close to erase. Ask to pass a note to the main agent.</div>
      <div class="btw-thread" ref={thread} role="log" aria-label="Side chat">
        {!chat.items.length && <div class="sub">Ask a question about the main conversation.</div>}
        {chat.items.map(({ role, text }, index) => (
          <div key={index} class={`btw-${role}`}>
            {role === "assistant" ? <Markdown text={text} /> : role === "queued"
              ? <><strong>Queued for the main agent’s next call</strong><div>{text}</div></>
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
          <span class="sub grow-wide">{live ? "Only this chat sees your question" : "Offline"}</span>
          <button class="round primary" aria-label="Send side message" disabled={!ready} onClick={send}><Send /></button>
        </div>
      </div>
    </section>
  );
}

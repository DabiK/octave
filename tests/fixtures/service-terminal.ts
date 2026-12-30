// `octave` dans un terminal simulé : le vrai client, le vrai service, sans écran ni clavier.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import type { TestContext } from "node:test";
import { runChat } from "../../bin/chat.ts";
import type { ChatOptions } from "../../bin/chat.ts";
import { runEngineTui } from "../../src/engine/tui-client.ts";
import { release, until } from "./service.ts";
import type { Box } from "./service.ts";
import { Screen } from "./terminal.ts";

/** `octave` dans un terminal simulé, relié au vrai service. */
export function terminal(t: TestContext, box: Box, extra: Partial<ChatOptions> = {}) {
  const screen = new Screen(), signals = new EventEmitter(), said: string[] = [], questions: string[] = [];
  let attached = 0;
  const done = runChat({ home: box.root, cwd: box.project, environment: box.environment, flags: [], directory: box.directory, entry: join(box.root, "service.mjs"), release: release(box, "v1"),
    say: line => said.push(line), async ask(question) { questions.push(question); return false; },
    tui: (engine, options) => { attached++; return runEngineTui(engine, { ...options, terminalAdapter: screen, input: new PassThrough(), signals }); }, ...extra });
  done.catch(() => { /* Rendu à l'essai qui l'attend. */ });
  t.after(async () => { signals.emit("SIGTERM"); await done.catch(() => {}); });
  let from = 0;
  /** Attend que le moteur ait répondu à cet écran, qui dit « connecting » jusque-là : avant, il refuse de changer de session. */
  const connected = () => until(() => { const text = screen.output.slice(from); return / ready +\S/.test(text.slice(text.lastIndexOf("connecting to engine") + 1)); }, "session connectée", 15_000);
  return { screen, signals, said, questions, done, attached: () => attached, connected,
    /** Attend l'accueil d'une session neuve, connectée. */
    async welcome() { await this.see(/\/sessions to open another session/); await connected(); },
    /** Attend un texte écrit depuis le dernier geste. */
    async see(pattern: RegExp) {
      try { await until(() => pattern.test(screen.output.slice(from)), "écran", 15_000); }
      catch { assert.fail(`${pattern} absent de l'écran : ${screen.output.slice(from).replace(/\s+/g, " ").slice(-1500)}`); }
    },
    shown: () => screen.output.slice(from),
    press(...keys: string[]) { from = screen.output.length; for (const key of keys) screen.input!(key); },
    type(line: string) { from = screen.output.length; screen.type(line); } };
}

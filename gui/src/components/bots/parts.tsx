// Petites pièces communes aux vues d'un bot.
import type { ComponentChildren } from "preact";
import { useEffect, useLayoutEffect, useRef } from "preact/hooks";
import type { BotAct } from "../../hooks/use-bots.ts";
import { day, daysAway, inline, time } from "../../lib/when.ts";
import type { BotSettings, BotSummary } from "../../protocol/bots.ts";

/** Ce que fait le bot, en deux ou trois mots. */
export function botSays(bot: BotSummary, now: number, zone?: string): string {
  switch (bot.state) {
    case "stopped": return "Stopped";
    case "starting": return "Starting";
    case "error": return "Not running";
    case "working": return "Working";
    case "idle": return !bot.nextAt ? "Idle" : daysAway(bot.nextAt, now, zone) === 0 ? `Wakes at ${time(bot.nextAt, zone)}` : `Wakes ${inline(day(bot.nextAt, now, zone))}`;
  }
}

/** Le titre d'une vue : le chiffre qui compte, puis ce qu'il en reste à faire. */
export function Say({ first, second, children }: { first: ComponentChildren; second?: ComponentChildren; children?: ComponentChildren }) {
  return <div class="bot-say"><h2>{first}{second && <> <span>{second}</span></>}</h2>{children}</div>;
}

export const Heading = ({ title, children }: { title: string; children?: ComponentChildren }) => <div class="bot-h2"><h3>{title}</h3>{children}</div>;

/** Un réglage : son nom et ce qu'il change, puis de quoi le changer. */
export const Row = ({ name, sub, tall, children }: { name: string; sub?: ComponentChildren; tall?: boolean; children: ComponentChildren }) =>
  <div class={`row ${tall ? "tall" : ""}`}><div><span class="provider-name">{name}</span>{sub && <span class="sub">{sub}</span>}</div><div>{children}</div></div>;

const RULES = [["ask", "Ask me first"], ["allow", "Send freely"]] as const;
export const SendingRule = ({ value, onChange }: { value: BotSettings["outbox"]; onChange(value: BotSettings["outbox"]): void }) =>
  <div class="seg" role="group" aria-label="Sending rule">{RULES.map(([rule, label]) =>
    <button type="button" key={rule} class="nav-control" aria-pressed={value === rule} onClick={() => onChange(rule)}>{label}</button>)}</div>;

/** Refus du service, près du geste qui l'a provoqué. */
export const Refusal = ({ act, name }: { act: BotAct; name?: string }) =>
  act.error && (name === undefined || act.error.name === name) ? <p class="bot-refusal bad-text" role="alert">{act.error.text}</p> : null;

/** `disabled` se dit sans désactiver l'élément : il garderait mal le focus pendant une écriture. */
export function Switch({ on, label, disabled, onChange }: { on: boolean; label: string; disabled?: boolean; onChange(on: boolean): void }) {
  return <button type="button" class="switch" role="switch" aria-checked={on} aria-label={label} aria-disabled={disabled || undefined} onClick={() => { if (!disabled) onChange(!on); }} />;
}

/** Met le curseur dans un formulaire qu'on vient d'ouvrir, à la fin de son texte. Retrouvé en passant d'une vue à l'autre, il laisse le focus à l'onglet. */
export function arrive(field: HTMLInputElement | HTMLTextAreaElement | HTMLButtonElement | null | undefined): void {
  if (!field || document.activeElement?.closest(".panel-tabs")) return;
  field.focus();
  if ("setSelectionRange" in field && field.type !== "url") field.setSelectionRange(field.value.length, field.value.length);
}

/** Un formulaire ou un encart se ferme sous le focus : il va à ce qui le remplace, pas au début de la page. `open` : combien sont ouverts. */
export function useRegain(open: number, target: () => HTMLElement | null | undefined): void {
  const before = useRef(open);
  useEffect(() => { if (open < before.current && document.activeElement === document.body) target()?.focus({ preventScroll: true }); before.current = open; }, [open]);
}

/** Champs figés pendant l'enregistrement : ce qui serait tapé après l'envoi serait perdu. Un refus rend le focus où il était. */
export function Fields({ busy, children }: { busy: boolean; children: ComponentChildren }) {
  const root = useRef<HTMLFieldSetElement>(null), from = useRef<HTMLElement | undefined>(undefined);
  if (busy && !from.current && root.current?.contains(document.activeElement)) from.current = document.activeElement as HTMLElement;
  useLayoutEffect(() => {
    if (busy) return;
    if (document.activeElement === document.body) from.current?.focus({ preventScroll: true });
    from.current = undefined;
  }, [busy]);
  return <fieldset class="fields" ref={root} disabled={busy}>{children}</fieldset>;
}

/** Question posée dans la page avant un geste qui ne s'annule pas, ou qui en défait plusieurs. */
export function Confirm({ text, yes, no = "Keep it", busy, onYes, onNo }: { text: string; yes: string; no?: string; busy?: boolean; onYes(): void; onNo(): void }) {
  return (
    <div class="confirm" role="group" aria-label={yes}>
      <span>{text}</span>
      <button type="button" class="btn danger" disabled={busy} onClick={onYes}>{yes}</button>
      <button type="button" class="btn" disabled={busy} onClick={onNo}>{no}</button>
    </div>
  );
}

/** Pendant la première lecture d'une vue, et quand elle échoue. */
export function Pending({ error, onRetry }: { error?: string; onRetry(): void }) {
  return error ? <div class="bot-blank" role="alert"><p class="bad-text">{error}</p><button type="button" class="btn" onClick={onRetry}>Try again</button></div>
    : <div class="bot-blank" role="status"><p>Reading…</p></div>;
}

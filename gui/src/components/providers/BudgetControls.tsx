import { useState } from "preact/hooks";
import type { BudgetChoice, ContextBudget } from "../../protocol/frames.ts";

const tokens = (value: number) => `${value.toLocaleString("en-US")} tokens`;
type Save = (choice: BudgetChoice) => Promise<boolean>;
type Option = [value: number | string, label: string];

/** Un choix personnalisé n'est envoyé qu'après validation ; le moteur reste la source des valeurs en vigueur. */
function Choice({ id, label, value = 0, options, threshold, disabled, save }: {
  id: string; label: string; value?: number | string; options: Option[]; threshold?: boolean; disabled: boolean; save: Save;
}) {
  const [custom, setCustom] = useState<string>(), [draft, setDraft] = useState("");
  const percent = custom === "percent", min = percent ? 1 : 10_000, max = percent ? 100 : 10_000_000;
  const amount = Number(draft), valid = /^\d+$/.test(draft) && amount >= min && amount <= max;
  const apply = async (next: string) => {
    const ok = await save(threshold ? { compactTarget: next.endsWith("%") ? next : Number(next) }
      : { windowChoice: next === "max" ? "max" : Number(next) });
    if (ok) setCustom(undefined);
  };
  // Le choix enregistré reste visible même s'il dépasse les limites du nouveau modèle.
  const saved = !options.some(([option]) => option === value);
  return (
    <>
      <div class="budget-line">
        <label for={id}>{label}</label>
        <select class="chip select" id={id} disabled={disabled} value={custom ?? String(value)} onChange={event => {
          const next = event.currentTarget.value;
          if (next === "percent" || next === "tokens") {
            setCustom(next);
            setDraft("");
          } else void apply(next);
        }}>
          {options.map(([key, name]) => <option key={key} value={String(key)}>{name}</option>)}
          {saved && <option value={String(value)}>{typeof value === "number" ? tokens(value) : value === "max" ? "Maximum (unavailable)" : value}</option>}
          {threshold && <option value="percent">Custom percentage…</option>}
          <option value="tokens">Custom tokens…</option>
        </select>
      </div>
      {custom && (
        <form class="budget-line" onSubmit={event => {
          event.preventDefault();
          if (valid && !disabled) void apply(`${amount}${percent ? "%" : ""}`);
        }}>
          <input class="field" inputMode="numeric" aria-label={`${label} in ${custom}`} aria-describedby={`${id}-range`} aria-invalid={draft !== "" && !valid}
            value={draft} onInput={event => setDraft(event.currentTarget.value)} disabled={disabled} />
          <button class="btn" type="submit" disabled={!valid || disabled}>Apply</button>
          <button class="link" type="button" onClick={() => setCustom(undefined)}>Cancel</button>
          <span id={`${id}-range`} class={`sub ctx-wide ${draft && !valid ? "bad-text" : ""}`}>{percent ? "Whole percentage, 1–100." : "Whole tokens, 10,000–10,000,000."}</span>
        </form>
      )}
    </>
  );
}

export function BudgetControls({ budget, future, disabled, save }: { budget: ContextBudget; future?: boolean; disabled: boolean; save: Save }) {
  const { model, source, window, defaultWindow, maxWindow, windowChoice, compactTarget, compactAt, automatic, net, limit } = budget;
  const id = future ? "default" : "session";
  const reason = budget.windowReason ?? (maxWindow === undefined ? "No extended capacity is confirmed for this access. The model default is the upper limit." : undefined);
  const sizes: Option[] = [[0, "Model default"]];
  if (maxWindow !== undefined) {
    if (defaultWindow < 500_000 && maxWindow >= 500_000) sizes.push([500_000, tokens(500_000)]);
    sizes.push(["max", "Maximum"]);
  }
  const thresholds: Option[] = [[0, `Automatic · ${net}%`], ["50%", "50%"], ["70%", "70%"], ["90%", "90%"]];
  return (
    <div class="budget" role="group" aria-label="Context budget">
      <div class="sub">{model}{source && ` · ${source}`}</div>
      <div class="sub warn-text">Larger contexts can increase cost, quota usage and latency. Choices also apply when the model changes.</div>
      <Choice id={`${id}-window`} label="Context window" value={windowChoice} options={sizes} disabled={disabled} save={save} />
      <div class="sub" role="status">In use: {tokens(window)} · Default: {tokens(defaultWindow)} · Maximum: {maxWindow === undefined ? "unknown" : tokens(maxWindow)}</div>
      {reason && <div class="sub warn-text">{reason}</div>}
      {budget.enabled ? (
        <>
          <Choice id={`${id}-compact`} label="Auto-compact at" value={compactTarget} options={thresholds} threshold disabled={disabled} save={save} />
          <div class="sub" role="status">Threshold: {compactAt === undefined ? "unavailable" : tokens(compactAt)}{automatic !== undefined && ` · Automatic: ${tokens(automatic)}`} · Safe limit: {tokens(limit)}</div>
          {budget.compactReason && <div class="sub warn-text">{budget.compactReason}</div>}
        </>
      ) : <div class="sub">Compaction is off. There is no automatic threshold to set.</div>}
    </div>
  );
}

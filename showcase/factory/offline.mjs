// Réponses scénarisées pour éprouver l'orchestration sans accès au réseau.
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";

const repairs = {
  quicksort: ["x < pivot", "x <= pivot"],
  mergesort: ["len(arr) == 0", "len(arr) <= 1"],
  max_sublist_sum: ["= max_ending_here + x", "= max(0, max_ending_here + x)"],
  find_first_in_sorted: ["while lo <= hi:", "while lo < hi:"],
  invoice: [
    '    discounted = cents * (90 if member else 100) // 100\n    return f"Total : {discounted + discounted * 20 // 100} centimes"',
    '    return f"Total : {invoice(cents, member)} centimes"',
  ],
};

export function scripted({ role, name }) {
  const [before, after] = repairs[name];
  const code = [
    "from pathlib import Path", "p = Path('target.py')", "source = p.read_text()",
    role === "implement" ? `p.write_text(source.replace(${JSON.stringify(before)}, ${JSON.stringify(after)}))
artifact = dict()` : `compile(source, 'target.py', 'exec')
artifact = dict(approved=${JSON.stringify(after)} in source, reason="Comparaison au motif témoin")`,
    "await task.finish(dict(status='done', artifact=artifact, checks=[], remaining=[]))",
  ].join("\n");
  return model => {
    const events = createAssistantMessageEventStream();
    const message = { role: "assistant", api: model.api, provider: model.provider, model: model.id, timestamp: Date.now(),
      content: [{ type: "toolCall", name: "python_repl", id: role, arguments: { code } }], stopReason: "toolUse",
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
    events.push({ type: "done", reason: "toolUse", message });
    events.end();
    return events;
  };
}

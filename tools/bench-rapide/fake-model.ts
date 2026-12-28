// Faux modèle pour essayer les trois outils de bout en bout sans quota : un appel d'outil qui crée un commit, puis un texte.
import { offeredTools, type Send } from "./relay.ts";

const COMMAND = "cd /app && git checkout -q -b bench-smoke && echo smoke > BENCH_SMOKE.txt && git add BENCH_SMOKE.txt && git -c user.name=bench -c user.email=bench@example.invalid commit -qm smoke && git log --oneline -1";
export interface Shape { keys: string[]; tools: string[]; instructions: number; input: number; effort: unknown }

interface Tool { type: string; name?: string; namespace?: string; parameters?: any; tools?: Tool[] }

/** `shapes` garde la forme des requêtes (noms de champs et d'outils, tailles), jamais leur contenu. */
export function fakeModel(shapes: Shape[]): Send {
  let id = 0;
  return async payload => {
    const input = Array.isArray(payload.input) ? payload.input as { type?: string }[] : [];
    // Codex range ses outils dans des espaces de noms, que l'appel doit reprendre.
    const tools = (offeredTools(payload) as Tool[]).flatMap(tool => tool.type === "namespace" ? (tool.tools ?? []).map(item => ({ ...item, namespace: tool.name })) : [tool]);
    shapes.push({ keys: Object.keys(payload).sort(), tools: tools.map(tool => `${tool.type}:${tool.namespace ? tool.namespace + "." : ""}${tool.name ?? ""}`), instructions: String(payload.instructions ?? "").length,
      input: JSON.stringify(input).length, effort: payload.reasoning });
    const names = new Set(tools.map(tool => tool.name));
    const answered = input.some(item => /_call_output$/.test(item.type ?? ""));
    const call = names.has("python_repl") ? python(tools.find(tool => tool.name === "python_repl"))
      : names.has("exec_command") ? { name: "exec_command", arguments: { cmd: COMMAND } }
      : names.has("shell") ? { name: "shell", arguments: { command: COMMAND, description: "smoke" } }
      : names.has("bash") ? { name: "bash", arguments: { command: COMMAND, description: "smoke" } } : undefined;
    const script = tools.find(tool => tool.type === "custom" && tool.name === "exec" && tool.namespace === "functions");
    if (script && !answered) return stream({ id: `ctc_${++id}`, type: "custom_tool_call", status: "completed", call_id: `call_${id}`, namespace: "functions", name: "exec",
      input: `const r = await tools.exec_command({ cmd: ${JSON.stringify(COMMAND)} });\ntext(JSON.stringify(r));` }, payload.model);
    const namespace = tools.find(tool => tool.name === call?.name)?.namespace;
    const item = call && !answered
      ? { id: `fc_${++id}`, type: "function_call", status: "completed", call_id: `call_${id}`, name: call.name, ...(namespace ? { namespace } : {}), arguments: JSON.stringify(call.arguments) }
      : { id: `msg_${++id}`, type: "message", status: "completed", role: "assistant", content: [{ type: "output_text", text: "Done.", annotations: [] }] };
    return stream(item, payload.model);
  };
}

function python(tool: { parameters?: any } | undefined) {
  const field = Object.keys(tool?.parameters?.properties ?? {}).find(name => /code|source/.test(name)) ?? "code";
  return { name: "python_repl", arguments: { [field]: `import subprocess\nprint(subprocess.run(${JSON.stringify(COMMAND)}, shell=True, capture_output=True, text=True))` } };
}

function stream(item: Record<string, unknown> & { id: string; type: string }, model: unknown): Response {
  const response = { id: `resp_${item.id}`, object: "response", model, status: "completed", output: [item],
    usage: { input_tokens: 1000, input_tokens_details: { cached_tokens: 0 }, output_tokens: 10, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 1010 } };
  const field = item.type === "custom_tool_call" ? "input" : "arguments", args = String(item[field] ?? "");
  const open = item.type === "message" ? { ...item, status: "in_progress", content: [] } : { ...item, status: "in_progress", [field]: "" };
  const events: Record<string, unknown>[] = [{ type: "response.created", response: { ...response, status: "in_progress", output: [], usage: null } },
    { type: "response.output_item.added", output_index: 0, item: open }];
  if (item.type === "message") events.push({ type: "response.content_part.added", item_id: item.id, output_index: 0, content_index: 0, part: { type: "output_text", text: "", annotations: [] } },
    { type: "response.output_text.delta", item_id: item.id, output_index: 0, content_index: 0, delta: "Done." },
    { type: "response.output_text.done", item_id: item.id, output_index: 0, content_index: 0, text: "Done." });
  else events.push({ type: `response.${item.type === "custom_tool_call" ? "custom_tool_call_input" : "function_call_arguments"}.delta`, item_id: item.id, output_index: 0, delta: args },
    { type: `response.${item.type === "custom_tool_call" ? "custom_tool_call_input" : "function_call_arguments"}.done`, item_id: item.id, output_index: 0, [field]: args });
  events.push({ type: "response.output_item.done", output_index: 0, item }, { type: "response.completed", response });
  return new Response(events.map((event, index) => `event: ${event.type}\ndata: ${JSON.stringify({ ...event, sequence_number: index })}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } });
}

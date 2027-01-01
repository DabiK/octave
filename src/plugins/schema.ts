import { addSecretVariants, maskCredentialPatterns } from "../secrets.ts";
import { AgentRunError } from "../agent-run.ts";
import type { PluginField, PluginTool } from "./types.ts";

const maxTools = 256, maxFields = 64, maxChoices = 64, maxText = 100_000;
const reserved = new Set(`False None True and as assert async await break class continue def del elif else except
  finally for from global if import in is lambda nonlocal not or pass raise return try while with yield
  match case type self cls tools list then mro`.split(/\s+/));
const pythonTypes: Record<string, string> = { string: "str", integer: "int", number: "float", boolean: "bool", array: "list", object: "dict", any: "object" };

const wrong = (reason: string): never => { throw new AgentRunError(reason); };
function check(ok: unknown): asserts ok {
  if (!ok) throw new Error("Invalid or unsupported plugin schema or arguments.");
}

/** Underscores separate name segments but are word characters for credential regexes. */
const harmless = (name: string) => [...name].every((_, i) => i > 0 && name[i - 1] !== "_" || maskCredentialPatterns(name.slice(i)) === name.slice(i));

function identifier(value: unknown): string {
  check(typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(value) && harmless(value));
  return value;
}

/** Independent of server ordering. Never assign a different suffix to resolve a collision. */
export function alias(original: string): string {
  const name = identifier(original).replace(/[.-]/g, "_");
  check(name !== "prototype" && name !== "constructor");
  return reserved.has(name) || Object.hasOwn(Object.prototype, name) || /^\d/.test(name) ? `mcp_${name}` : name;
}

/** Published tool and parameter names follow fewer rules than a plugin ID. Keep the result a public Python name. */
function pythonName(original: unknown): string {
  check(typeof original === "string" && original.length <= 128 && /^[!-~]+$/.test(original) && !["__proto__", "prototype", "constructor"].includes(original));
  const name = original.replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  check(name && harmless(original));
  return reserved.has(name) || Object.hasOwn(Object.prototype, name) || /^\d/.test(name) ? `mcp_${name}` : name;
}

/** Les versions précédentes gardaient chaque `_` du nom publié. */
export const renamed = (previous: string) => previous.replace(/_+/g, "_").replace(/^_|_$/g, "");

const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

/** Server prose is shown to people and to the model: one bounded line, without hidden characters or credentials. */
export function prose(value: unknown, limit: number): string {
  if (typeof value !== "string") return "";
  const text = maskCredentialPatterns(value.slice(0, limit * 4).replace(/[\p{Cf}\p{Cs}]/gu, "").replace(/[\p{Cc}\s]+/gu, " ").trim());
  return text.length <= limit ? text : `${text.slice(0, limit - 1).trimEnd()}…`;
}

// Find the one Python type that describes a parameter. The server keeps validating the details.
function typeOf(schema: Record<string, unknown>): string {
  const names = (Array.isArray(schema.type) ? schema.type : [schema.type]).filter(type => type !== "null");
  if (names.length === 1 && typeof names[0] === "string" && Object.hasOwn(pythonTypes, names[0])) return names[0];
  if (names.length === 1 && names[0] === undefined) {
    const options = [schema.anyOf, schema.oneOf].find(Array.isArray)?.filter(object).map(typeOf).filter(type => type !== "null");
    if (options?.length && new Set(options).size === 1) return options[0]!;
    if (object(schema.properties)) return "object";
    if (Array.isArray(schema.enum) && schema.enum.every(choice => typeof choice === "string")) return "string";
  }
  return names.length ? "any" : "null";
}

function fieldsFor(input: unknown): PluginField[] {
  check(object(input) && (input.type === undefined || input.type === "object"));
  const properties = input.properties ?? {}, required = input.required ?? [];
  check(object(properties) && Object.keys(properties).length <= maxFields && Array.isArray(required));
  check(required.every(key => typeof key === "string" && Object.hasOwn(properties, key)));
  const names = new Set<string>();
  return Object.entries(properties).map(([original, value]) => {
    const name = pythonName(original), schema = object(value) ? value : {}, type = typeOf(schema);
    check(!names.has(name));
    names.add(name);
    const result: PluginField = { name, original, type: type === "null" ? "any" : type, required: required.includes(original) };
    const choices = schema.enum, description = prose(schema.description, 300);
    // Too many choices or unusual ones: the server refuses a wrong value itself.
    if (type === "string" && Array.isArray(choices) && choices.length && choices.length <= maxChoices && new Set(choices).size === choices.length &&
        choices.every(choice => typeof choice === "string" && choice.length <= 200 && prose(choice, 200) === choice && harmless(choice))) result.choices = choices as string[];
    if (description) result.description = description;
    return result;
  });
}

/** Without an explicit promise from the server, a tool may change something. */
function writes(value: unknown): boolean {
  return !(object(value) && value.readOnlyHint === true && value.destructiveHint !== true);
}

export interface Conversion { tools: PluginTool[]; /** Published names of tools Octave cannot call. The others still work. */ skipped: string[] }

/** One incompatible tool never hides the others. Hints classify tools, they never grant permission to call one. */
export function convertTools(tools: unknown, secrets: readonly string[], allowedTools?: string[]): Conversion {
  check(Array.isArray(tools));
  if (tools.length > maxTools) wrong(`This server publishes ${tools.length} functions. Octave can use up to ${maxTools}. Limit them in its own settings, if it offers that.`);
  const allowed = allowedTools && new Set(allowedTools), variants = addSecretVariants([], secrets);
  const converted: PluginTool[] = [], skipped: string[] = [];
  for (const tool of tools) {
    const original = object(tool) ? tool.name : undefined;
    if (allowed && !(typeof original === "string" && allowed.has(original))) continue;
    try {
      check(object(tool));
      const name = pythonName(original), fields = fieldsFor(tool.inputSchema);
      const params = [...fields].sort((a, b) => Number(b.required) - Number(a.required))
        .map(field => `${field.name}: ${pythonTypes[field.type]}${field.required ? "" : " = ..."}`);
      const row: PluginTool = {
        name, original: original as string, fields, description: prose(tool.description, 1000) || `Call the ${name} tool.`,
        signature: params.length ? `(*, ${params.join(", ")})` : "()",
        example: fields.some(field => field.name === "query" && field.type === "string") ? "Paris" : "",
        ...(writes(tool.annotations) ? { writes: true as const } : {}),
      };
      // Check the projection too: normalization can itself produce a known secret.
      const text = JSON.stringify(row);
      check(text.length <= 65_536 && !variants.some(secret => text.includes(secret)));
      converted.push(row);
    } catch {
      const label = prose(original, 64);
      skipped.push(label && harmless(label) && !variants.some(secret => label.includes(secret)) ? label : "unnamed");
    }
  }
  // Two source names for one Python name: neither is guessed.
  const unique = converted.filter(tool => converted.filter(other => other.name === tool.name).length === 1);
  return { tools: unique, skipped: [...skipped, ...converted.filter(tool => !unique.includes(tool)).map(tool => tool.original)] };
}

// Only plain JSON, as the kernel sends it. Never inherited fields or getters.
function json(value: unknown, depth = 0): boolean {
  if (value === null || typeof value === "boolean" || typeof value === "string") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (depth > 20) return false;
  if (Array.isArray(value)) return value.every(item => json(item, depth + 1));
  const prototype = typeof value === "object" ? Object.getPrototypeOf(value) : undefined;
  return (prototype === null || prototype === Object.prototype) && Object.values(Object.getOwnPropertyDescriptors(value as object))
    .every(property => "value" in property && json(property.value, depth + 1));
}


/** Named arguments of the approved conversion, without coercion or defaults. The message tells the caller what to fix. */
export function argumentsFor(tool: PluginTool, args: unknown): Record<string, unknown> {
  if (!object(args) || !json(args)) return wrong("Pass plain keyword arguments.");
  const known = tool.fields.map(field => field.name), extra = Object.keys(args).filter(name => !known.includes(name));
  if (extra.length) return wrong(`Unknown argument${extra.length > 1 ? "s" : ""} ${extra.slice(0, 5).map(name => prose(name, 64)).join(", ")}. Expected ${known.join(", ") || "none"}.`);
  const result: Record<string, unknown> = {};
  for (const field of tool.fields) {
    if (!Object.hasOwn(args, field.name)) {
      if (field.required) return wrong(`Missing argument ${field.name}.`);
      continue;
    }
    const value = args[field.name];
    const ok = field.type === "string" ? typeof value === "string" : field.type === "boolean" ? typeof value === "boolean"
      : field.type === "integer" ? Number.isSafeInteger(value) : field.type === "number" ? typeof value === "number"
      : field.type === "array" ? Array.isArray(value) : field.type === "object" ? object(value) : true;
    if (!ok) return wrong(`${field.name} must be ${pythonTypes[field.type]}.`);
    if (field.choices && !field.choices.includes(value as string)) return wrong(`${field.name} must be one of ${field.choices.join(", ")}.`);
    result[field.original] = value;
  }
  const text = JSON.stringify(result);
  if (text.length > maxText) return wrong("The arguments are too large.");
  if (maskCredentialPatterns(text) !== text) return wrong("Do not include credentials in arguments.");
  return result;
}

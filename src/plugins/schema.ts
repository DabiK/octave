import { addSecretVariants, maskCredentialPatterns } from "../secrets.ts";
import type { PluginField, PluginTool } from "./types.ts";

const maxTools = 32, maxFields = 16, maxChoices = 16;
const reserved = new Set(`False None True and as assert async await break class continue def del elif else except
  finally for from global if import in is lambda nonlocal not or pass raise return try while with yield
  match case type self cls tools list then mro`.split(/\s+/));
const dialects = new Set([
  "https://json-schema.org/draft/2020-12/schema",
  "https://json-schema.org/draft/2019-09/schema",
  "http://json-schema.org/draft-07/schema#",
]);
const pythonTypes: Record<string, string> = { string: "str", integer: "int", number: "float", boolean: "bool" };

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error("Invalid or unsupported plugin schema or arguments.");
}

// Only JSON records, never inherited fields, getters or arbitrary schema keywords.
function record(value: unknown, keys?: string[]): Record<string, unknown> {
  check(value !== null && typeof value === "object" && !Array.isArray(value));
  const prototype = Object.getPrototypeOf(value);
  check(prototype === null || prototype === Object.prototype);
  const own = Reflect.ownKeys(value);
  check(own.length <= (keys?.length ?? maxFields));
  for (const key of own) {
    check(typeof key === "string" && (!keys || keys.includes(key)));
    const property = Object.getOwnPropertyDescriptor(value, key);
    check(property?.enumerable && "value" in property);
  }
  return value as Record<string, unknown>;
}

function list(value: unknown, limit: number): unknown[] {
  check(Array.isArray(value) && value.length <= limit && Reflect.ownKeys(value).length === value.length + 1);
  for (let i = 0; i < value.length; i++) {
    const property = Object.getOwnPropertyDescriptor(value, i);
    check(property?.enumerable && "value" in property);
  }
  return value;
}

function identifier(value: unknown): string {
  check(typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(value));
  // Underscores separate name segments but are word characters for credential regexes.
  for (let i = 0; i < value.length; i++) {
    if (i === 0 || value[i - 1] === "_") check(maskCredentialPatterns(value.slice(i)) === value.slice(i));
  }
  return value;
}

/** Independent of server ordering. Never assign a different suffix to resolve a collision. */
export function alias(original: string): string {
  const name = identifier(original).replace(/[.-]/g, "_");
  check(name !== "prototype" && name !== "constructor");
  return reserved.has(name) || Object.hasOwn(Object.prototype, name) || /^\d/.test(name) ? `mcp_${name}` : name;
}

function described(value: unknown, keys: string[]): Record<string, unknown> {
  const data = record(value, [...keys, "title", "description"]);
  for (const key of ["title", "description"]) {
    const text = data[key];
    if (Object.hasOwn(data, key)) check(typeof text === "string" && text.length <= 2048);
  }
  return data;
}

// Parse a small, flat subset instead of compiling a schema supplied by a server.
function fieldsFor(input: unknown): PluginField[] {
  const schema = described(input, ["$schema", "type", "properties", "required", "additionalProperties"]);
  check(schema.type === "object" && (!("additionalProperties" in schema) || schema.additionalProperties === false));
  if ("$schema" in schema) check(typeof schema.$schema === "string" && dialects.has(schema.$schema));
  const properties = record("properties" in schema ? schema.properties : {});
  const required = list("required" in schema ? schema.required : [], maxFields);
  check(required.every(key => typeof key === "string" && Object.hasOwn(properties, key)) && new Set(required).size === required.length);
  const names = new Set<string>();
  return Object.entries(properties).map(([original, value]) => {
    const name = alias(original);
    check(!names.has(name));
    names.add(name);
    const field = described(value, ["type", "enum"]), type = field.type;
    check(typeof type === "string" && Object.hasOwn(pythonTypes, type));
    const result: PluginField = { name, original, type, required: required.includes(original) };
    if ("enum" in field) {
      check(type === "string");
      const choices = list(field.enum, maxChoices).map(identifier);
      check(choices.length && new Set(choices).size === choices.length);
      result.choices = choices;
    }
    return result;
  });
}

function readOnly(value: unknown): boolean {
  if (value === undefined) return false;
  const hints = record(value, ["title", "readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"]);
  for (const [key, hint] of Object.entries(hints)) {
    check(key === "title" ? typeof hint === "string" && hint.length <= 2048 : typeof hint === "boolean");
  }
  return hints.readOnlyHint === true && hints.destructiveHint !== true;
}

/** Hints only narrow the candidates for review. They never grant permission to call a tool. */
export function convertTools(tools: unknown, secrets: readonly string[], allowedTools?: string[]): PluginTool[] {
  const allowed = allowedTools === undefined ? undefined : new Set(list(allowedTools, maxTools).map(identifier));
  const variants = addSecretVariants([], secrets);
  const names = new Set<string>(), result: PluginTool[] = [];
  let size = 0;
  for (const entry of list(tools, maxTools)) {
    const tool = described(entry, ["name", "annotations", "inputSchema"]);
    const original = identifier(tool.name), name = alias(original);
    check(!names.has(name));
    names.add(name);
    const fields = fieldsFor(tool.inputSchema);
    if (!readOnly(tool.annotations) || (allowed && !allowed.has(original))) continue;
    const params = fields.map(field => `${field.name}: ${pythonTypes[field.type]}${field.required ? "" : " = ..."}`);
    const converted: PluginTool = {
      name, original, fields, description: `Call the ${name} tool.`,
      signature: params.length ? `(*, ${params.join(", ")})` : "()",
      example: fields.some(field => field.name === "query") ? "Paris" : "",
    };
    // Check the projection too: normalization can itself produce a known secret.
    const text = JSON.stringify(converted);
    size += text.length;
    check(size <= 65_536 && !variants.some(secret => text.includes(secret)) && maskCredentialPatterns(text) === text);
    result.push(converted);
  }
  return result;
}

/** Accept only named arguments from the current, approved conversion, without coercion or defaults. */
export function argumentsFor(tool: PluginTool, args: unknown): Record<string, unknown> {
  const input = record(args, tool.fields.map(field => field.name));
  const result: Record<string, unknown> = {};
  for (const field of tool.fields) {
    if (!Object.hasOwn(input, field.name)) {
      check(!field.required);
      continue;
    }
    const value = input[field.name];
    switch (field.type) {
      case "string":
        check(typeof value === "string" && value.length <= 500 && value.trim() && !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(value));
        check(maskCredentialPatterns(value) === value && (!field.choices || field.choices.includes(value)));
        break;
      case "boolean": check(typeof value === "boolean"); break;
      case "integer": check(Number.isSafeInteger(value)); break;
      case "number": check(typeof value === "number" && Math.abs(value) <= Number.MAX_SAFE_INTEGER); break;
      default: check(false);
    }
    result[field.original] = value;
  }
  return result;
}

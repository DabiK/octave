/** Projection commune des remises pour le journal et leur lecture en direct. */
const omittedKeys = /^(?:thinking|reasoning|redacted_thinking|thinkingSignature|thoughtSignature|reasoning_content|encrypted_content|signature)$/i;
const secretKeys = /^(?:apiKey|api_key|authorization|headers|auth|password|credentials|token|secret)$/i;
export function publicValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.filter(item => !(item && typeof item === "object" && omittedKeys.test(String(item.type)))).map(publicValue);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !omittedKeys.test(key)).map(([key, item]) => [key, secretKeys.test(key) ? "[REDACTED]" : publicValue(item)]));
  return value;
}

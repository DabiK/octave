/** Formes possibles dans les arguments d'outil et les messages sérialisés. */
function secretVariants(value: string): string[] {
  if (!value) return [];
  const variants = [value, JSON.stringify(value).slice(1, -1)];
  try { variants.push(encodeURIComponent(value)); } catch { /* JSON échappe déjà les moitiés de paires UTF-16 isolées. */ }
  return variants;
}

export function maskSecrets(text: string, variants: readonly string[], replacement: string): string {
  for (const variant of variants) text = text.split(variant).join(replacement);
  return text;
}

/** Formes usuelles d'identifiants, masquées même quand leur valeur n'est pas connue. */
export function maskCredentialPatterns(text: string): string {
  return text.replace(/\bBearer\s+[^\s"'\\]+/gi, "Bearer [REDACTED]")
    .replace(/\b(?:xox[baprs]-|xapp-|GOCSPX-|ya29\.|1\/\/)[a-zA-Z0-9._-]{12,}/g, "[REDACTED]")
    .replace(/\b[MN][\w-]{22,28}\.[\w-]{6}\.[\w-]{24,}/g, "[REDACTED]")
    .replace(/\bsk-[A-Za-z0-9_-]{12,}/g, "[REDACTED]")
    .replace(/((?:api[_-]?key|auth[_-]?token|refresh[_-]?token|client[_-]?secret|password|authorization)["']?\s*[:=]\s*["']?)[^\s"',}]+/gi, "$1[REDACTED]");
}

export function addSecretVariants(current: readonly string[], values: Iterable<string>): string[] {
  const variants = new Set(current);
  for (const value of values) for (const variant of secretVariants(value)) variants.add(variant);
  return [...variants].sort((a, b) => b.length - a.length);
}

export function environmentSecrets(environment: Record<string, string | undefined>): string[] {
  // `TOKENIZERS_PARALLELISM=false` est un réglage : masquer chaque « false » abîmerait le journal et ce que lit un modèle.
  return Object.entries(environment).flatMap(([name, value]) => /KEY|TOKEN|PASSWORD|SECRET|CREDENTIAL/i.test(name) && value && value.length >= 4 && !/^\s*(true|false)\s*$/i.test(value)
    ? [value, ...(value.trim().length >= 4 ? [value.trim()] : [])] : []);
}

import type { ModelAccess } from "../models.ts";
import { QUOTA_FRESHNESS_MS, type ProviderUsage, type QuotaWindow } from "../provider-usage.ts";
import type { RoutingConfig } from "./config.ts";

export const DEFAULT_QUOTA_RESERVE = 5;

function applies(window: QuotaWindow, provider: string, model: string) {
  if (window.model !== undefined) return window.model === model;
  // A separately named header family is not evidence about another model's allowance.
  const family = window.id.split(":")[0];
  return (
    family === model ||
    family === provider ||
    (family === "codex" && (provider === "openai" || provider === "openai-codex")) ||
    (family === "go" && provider === "opencode-go")
  );
}

/** A shared subscription and a model-specific window may both restrict the same call. */
export function remainingPercent(usage: ProviderUsage, selector: string, now = Date.now()) {
  const slash = selector.indexOf("/");
  const provider = selector.slice(0, slash),
    model = selector.slice(slash + 1);
  let remaining: number | undefined;
  for (const entry of usage.providers) {
    if (entry.id !== provider) continue;
    for (const source of [entry.quota, entry.limits]) {
      if (!source) continue;
      for (const window of source.windows) {
        if (window.unit !== "percent") continue;
        const at = Date.parse(window.observedAt ?? source.at);
        if (!Number.isFinite(at) || at > now || now - at > QUOTA_FRESHNESS_MS) continue;
        if (
          source === entry.quota ? window.model !== undefined && window.model !== model : !applies(window, provider, model)
        )
          continue;
        if (window.resetsAt !== undefined && !(Date.parse(window.resetsAt) > now)) continue;
        const used = window.exhausted ? 100 : window.usedPercent;
        if (used === undefined || !Number.isFinite(used) || used < 0) continue;
        remaining = Math.min(remaining ?? 100, Math.max(0, 100 - used));
      }
    }
  }
  return remaining;
}

export async function quotaGuard(access: ModelAccess, config: RoutingConfig, includeGo: boolean) {
  // The only active lookup is the existing cached Go endpoint. Never send the mission or catalog.
  let usage: ProviderUsage = { providers: [] };
  try {
    if (includeGo && access.readProviderUsage) usage = await access.readProviderUsage();
  } catch {
    /* Missing telemetry does not mean the account is empty. */
  }
  function refreshHeaders() {
    let current: ProviderUsage | undefined;
    try {
      current = access.providerUsage?.();
    } catch {
      return;
    }
    if (!current) return;
    const byProvider = new Map(usage.providers.map((p) => [p.id, p]));
    for (const entry of current.providers) {
      const previous = byProvider.get(entry.id);
      byProvider.set(entry.id, {
        id: entry.id,
        models: [],
        quota: entry.quota ?? previous?.quota,
        limits: entry.limits ?? previous?.limits,
      });
    }
    usage = { providers: [...byProvider.values()] };
  }
  refreshHeaders();
  function status(selector: string) {
    const remaining = remainingPercent(usage, selector);
    if (remaining === undefined) return "unknown";
    const reserve = config.quotaReservePercent ?? DEFAULT_QUOTA_RESERVE;
    return remaining <= reserve ? "reserved" : "available";
  }
  return { status, refreshHeaders };
}

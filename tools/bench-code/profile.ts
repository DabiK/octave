import { sha256 } from "../bench/inputs.ts";

export type CodeProfile = "legacy" | "native";
export function parseCodeProfile(value: string): CodeProfile {
  if (value !== "legacy" && value !== "native") throw new Error("Invalid --profile; expected legacy or native");
  return value;
}
/** Local policy only: other clients keep their native budgets in both profiles. */
export function profilePolicy(profile: CodeProfile) {
  return { name: parseCodeProfile(profile), localOutput: profile === "legacy" ? 4096 : "catalogue-native",
    localMaxModelCallsPerAgent: profile === "legacy" ? 32 : null, requestedEffort: "max",
    deadlineOwner: "external-campaign-watchdog", externalCliBudgets: "native" } as const;
}
export function profileSha256(profile: CodeProfile): string { return sha256(JSON.stringify(profilePolicy(profile))); }
export function profileSessionOptions(profile: CodeProfile): { maxModelCalls?: number } {
  return profile === "legacy" ? { maxModelCalls: 32 } : {};
}

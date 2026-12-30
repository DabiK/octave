import { AgentRunError } from "./agent-run.ts";
import type { KernelLauncher } from "./ports/kernel.ts";

/** Profils des enfants : local, ou une micro-VM Gondolin en accès complet que seul `authorize=` restreint. */
export type SandboxProfile = "local" | "gondolin";
export function isSandboxProfile(value: unknown): value is SandboxProfile {
  return value === "local" || value === "gondolin";
}
/** `gondolin-rw`, ancien profil en écriture, se lit comme `gondolin`, qui donne désormais l’accès complet. */
export function sandboxProfile(value: unknown): SandboxProfile | undefined {
  const name = value === "gondolin-rw" ? "gondolin" : value;
  return isSandboxProfile(name) ? name : undefined;
}

/** Profil d'un moteur au démarrage : la variable, sinon la préférence, sinon local. Une variable vide vaut absente. */
export function sandboxAtStartup(override?: string, preferred?: SandboxProfile): { session: SandboxProfile; override?: SandboxProfile } {
  if (!override) return { session: preferred ?? "local" };
  const profile = sandboxProfile(override);
  if (!profile) throw new AgentRunError("OCTAVE_CHILD_SANDBOX must be local or gondolin.");
  return { session: profile, override: profile };
}

export function requireSupportedSandbox(profile: SandboxProfile) {
  if (profile === "gondolin" && process.platform === "win32") throw new AgentRunError(
    "Gondolin is unavailable on Windows. No local fallback. To explicitly use unisolated workers, set OCTAVE_CHILD_SANDBOX=local and restart Octave.");
}

/** Composition de la CLI et du diagnostic : le moteur ne connaît ni le SDK ni ses profils. */
export async function childSandbox(profile: string | undefined): Promise<KernelLauncher | undefined> {
  const { session } = sandboxAtStartup(profile);
  requireSupportedSandbox(session);
  if (session === "local") return undefined;
  const { gondolinKernel } = await import("./infra/gondolin-kernel.ts");
  // Accès complet au dossier de l’enfant et au réseau : seul le filtre `authorize=` du principal restreint.
  return { ...gondolinKernel({ authorize: () => true }), delegation: "same-workspace" };
}

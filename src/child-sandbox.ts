import { AgentRunError } from "./agent-run.ts";
import type { KernelLaunch, KernelLauncher } from "./ports/kernel.ts";

export type SandboxProfile = "local" | "gondolin" | "gondolin-rw";
export function isSandboxProfile(value: unknown): value is SandboxProfile {
  return value === "local" || value === "gondolin" || value === "gondolin-rw";
}

/** Profil d'un moteur au démarrage : la variable, sinon la préférence, sinon local. Une variable vide vaut absente. */
export function sandboxAtStartup(override?: string, preferred?: SandboxProfile): { session: SandboxProfile; override?: SandboxProfile } {
  if (!override) return { session: preferred ?? "local" };
  if (!isSandboxProfile(override)) throw new AgentRunError("OCTAVE_CHILD_SANDBOX : local, gondolin ou gondolin-rw attendu.");
  return { session: override, override };
}

/** Composition de la CLI et du diagnostic : le moteur ne connaît ni le SDK ni ses profils. */
export async function childSandbox(profile: string | undefined): Promise<KernelLauncher | undefined> {
  if (sandboxAtStartup(profile).session === "local") return undefined;
  const { gondolinKernel } = await import("./infra/gondolin-kernel.ts");
  function launcher(launch: KernelLaunch) {
    return gondolinKernel({
      readonly: profile === "gondolin" && !launch.isolatedRoot,
      authorize: (_agent, action) => action.type === "filesystem",
    });
  }
  return {
    sandbox: profile,
    start: launch => launcher(launch).start(launch),
    startAuthorized: (launch, authorize) => launcher(launch).startAuthorized(launch, authorize),
  };
}

import { AgentRunError } from "./agent-run.ts";
import type { KernelLaunch, KernelLauncher } from "./ports/kernel.ts";

/** Composition de la CLI uniquement : le moteur ne connaît ni le SDK ni ses profils. */
export async function childSandbox(profile: string | undefined): Promise<KernelLauncher | undefined> {
  if (!profile || profile === "local") return undefined;
  if (profile !== "gondolin" && profile !== "gondolin-rw") {
    throw new AgentRunError("OCTAVE_CHILD_SANDBOX : local, gondolin ou gondolin-rw attendu.");
  }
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

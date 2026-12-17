import { AgentRunError } from "./agent-run.ts";
import type { KernelLauncher } from "./ports/kernel.ts";

/** Composition de la CLI uniquement : le moteur ne connaît ni le SDK ni ses profils. */
export async function childSandbox(profile: string | undefined): Promise<KernelLauncher | undefined> {
  if (!profile || profile === "local") return undefined;
  if (profile !== "gondolin" && profile !== "gondolin-rw") {
    throw new AgentRunError("OCTAVE_CHILD_SANDBOX : local, gondolin ou gondolin-rw attendu.");
  }
  const { gondolinKernel } = await import("./infra/gondolin-kernel.ts");
  return {
    start(launch) {
      return gondolinKernel({
        readonly: profile === "gondolin" && !launch.isolatedRoot,
        authorize: (_agent, action) => action.type === "filesystem",
      }).start(launch);
    },
  };
}

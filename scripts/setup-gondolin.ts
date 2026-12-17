import { spawn } from "node:child_process";
import { createGondolinSetup } from "../src/infra/gondolin-setup.ts";

// Même préparation que Réglages → Sandbox des sous-agents ; dans un terminal, la sortie de uv et de gondolin reste visible.
const controller = new AbortController();
process.once("SIGINT", () => controller.abort());
const run = (file: string, args: string[], { cwd, signal }: { cwd: string; signal: AbortSignal }) => new Promise<void>((resolve, reject) => {
  const child = spawn(file, args, { cwd, signal, stdio: "inherit" });
  child.once("error", reject);
  child.once("close", code => code === 0 ? resolve() : reject(new Error(`${file} a échoué (code ${code}).`)));
});
try {
  await createGondolinSetup({ run }).prepare(controller.signal, console.log);
  console.log("Préparation terminée.");
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}

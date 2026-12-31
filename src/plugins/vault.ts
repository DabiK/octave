import { spawn } from "node:child_process";
import { join } from "node:path";
import { projectPython } from "../infra/platform.ts";

export interface PluginVault {
  read(account: string): Promise<Buffer | undefined>;
  save(account: string, key: Buffer): Promise<boolean>;
  remove(account: string): Promise<boolean>;
}

const localKernelRoot = join(import.meta.dirname, "../..");
const helper = join(localKernelRoot, "python/plugin_vault.py");
const service = "org.octave.plugins.v1";

type Run = (file: string, args: string[], input?: Buffer) => Promise<Buffer | undefined>;

// No shell, inherited plugin environment, diagnostics or temporary files. Even a
// locked keyring or a descendant holding stdout open must not stall the service.
const runProcess: Run = (file, args, input) => new Promise(resolve => {
  const { HOME, DBUS_SESSION_BUS_ADDRESS, XDG_RUNTIME_DIR } = process.env;
  const child = spawn(file, args, {
    cwd: localKernelRoot,
    env: process.platform === "linux" ? { HOME, DBUS_SESSION_BUS_ADDRESS, XDG_RUNTIME_DIR } : { HOME },
    stdio: ["pipe", "pipe", "ignore"],
  });
  let done = false;
  let output = Buffer.alloc(0);
  const timer = setTimeout(fail, 5_000);
  function fail() {
    if (done) return;
    done = true;
    clearTimeout(timer);
    resolve(undefined);
    child.stdin.destroy();
    child.stdout.destroy();
    child.kill("SIGKILL");
  }
  child.on("error", fail);
  child.stdin.on("error", fail);
  child.stdout.on("error", fail);
  child.stdout.on("data", (chunk: Buffer) => {
    if (output.length + chunk.length > 65) return fail();
    output = Buffer.concat([output, chunk]);
  });
  child.once("close", code => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    resolve(code === 0 ? output : undefined);
  });
  child.stdin.end(input);
});

/** The process boundary is injectable so tests never need a desktop session. */
export function createPluginVault(platform: NodeJS.Platform, run: Run): PluginVault {
  async function request(op: "read" | "save" | "remove", account: string, key?: Buffer) {
    if (typeof account !== "string" || !/^[0-9a-f]{64}$/.test(account)) return;
    try {
      if (platform === "darwin") {
        return await run(projectPython(localKernelRoot), ["-I", "-S", "-B", helper, op, account], key);
      }
      if (platform === "linux") {
        // secret-tool reads text to EOF on a pipe. Never put the key in an attribute.
        const args = op === "save" ? ["store", "--label=Octave Plugins"] : [op === "read" ? "lookup" : "clear"];
        args.push("service", service, "account", account);
        const output = await run("/usr/bin/secret-tool", args, key && Buffer.from(key.toString("hex")));
        if (op !== "read" || !output) return output;
        const text = output.toString("utf8");
        if (/^[0-9a-f]{64}\n?$/.test(text)) return Buffer.from(text, "hex");
      }
    } catch {
      // Never propagate subprocess diagnostics to callers or logs.
      return undefined;
    }
  }

  return {
    async read(account) {
      const key = await request("read", account);
      return key?.length === 32 ? key : undefined;
    },
    async save(account, key) {
      if (!Buffer.isBuffer(key) || key.length !== 32) return false;
      return (await request("save", account, Buffer.from(key)))?.length === 0;
    },
    async remove(account) {
      return (await request("remove", account))?.length === 0;
    },
  };
}

export const systemVault: PluginVault = createPluginVault(process.platform, runProcess);

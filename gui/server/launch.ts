// `npm run gui` : sert l'interface sur 127.0.0.1, lance le moteur détaché avec cette origine autorisée, puis ouvre la page.
// Le moteur garde tous ses contrôles (Host, Origin, jeton) : la page s'y connecte directement, sans relais.
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { startGuiServer } from "./static.ts";
import type { EngineAccess } from "./static.ts";

const usage = `Usage : npm run gui -- [--port N] [--no-open] [options du moteur]
  --port N    Port local de l’interface (défaut : un port libre)
  --no-open   Afficher le lien au lieu d’ouvrir le navigateur
  Options transmises au moteur : --resume [id], --compaction on|off, --subagents on|off, --max-depth 1|2`;

export function parseGuiArgs(args: string[]): { port?: number; open: boolean; engine: string[] } {
  const engine: string[] = [];
  let port: number | undefined, open = true;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (arg === "--no-open") open = false;
    else if (arg === "--port") {
      const value = args[++index];
      if (port !== undefined || !value || !/^\d+$/.test(value) || Number(value) > 65535) throw new Error(usage);
      port = Number(value);
    } else if (arg === "--serve" || arg === "--allow-origin" || arg === "--chat" || arg === "--attach") throw new Error(usage);
    else engine.push(arg);
  }
  return { port, open, engine };
}

/** Lit l'adresse et le jeton publiés par le moteur. Le fichier est privé (0600) et n'est lu que par le même utilisateur. */
export function readEngineAccess(path: string): EngineAccess {
  const info = JSON.parse(readFileSync(path, "utf8")) as Partial<EngineAccess> | null;
  if (typeof info?.url !== "string" || !/^ws:\/\/127\.0\.0\.1:\d{1,5}\/$/.test(info.url) || typeof info.token !== "string" || !/^[0-9a-f]{64}$/.test(info.token))
    throw new Error("Fichier engine.json invalide.");
  return { url: info.url, token: info.token };
}

function openBrowser(url: string): Promise<boolean> {
  const [command, args] = process.platform === "darwin" ? ["open", [url]]
    : process.platform === "win32" ? ["cmd", ["/c", "start", "", url]] : ["xdg-open", [url]];
  return new Promise(done => {
    try {
      const child = spawn(command as string, args as string[], { stdio: "ignore", detached: true });
      child.once("error", () => done(false));
      child.once("spawn", () => { child.unref(); done(true); });
    } catch { done(false); }
  });
}

async function main(): Promise<number> {
  const options = parseGuiArgs(process.argv.slice(2));
  const dist = fileURLToPath(new URL("../dist/", import.meta.url));
  if (!existsSync(`${dist}index.html`)) throw new Error("Interface non construite. Lancez npm run gui (ou npm run gui:build).");
  let access: EngineAccess | undefined, engine: ChildProcess | undefined, stopping = false;
  const server = await startGuiServer({ root: dist, port: options.port, engine: () => access });
  const say = (text: string) => process.stdout.write(`${text}\n`);
  const offer = async () => {
    const link = server.mintLink();
    if (options.open && await openBrowser(link)) say(`Interface ouverte dans le navigateur · ${server.origins[0]}/`);
    else say(`Ouvrez ce lien (valable une fois, dix minutes) :\n${link}`);
  };
  try {
    engine = spawn(process.execPath, ["--env-file-if-exists=.env.local", fileURLToPath(new URL("../../src/cli.ts", import.meta.url)),
      "--serve", ...server.origins.flatMap(origin => ["--allow-origin", origin]), ...options.engine], { stdio: ["ignore", "pipe", "inherit"] });
    const child = engine;
    const stop = (signal: NodeJS.Signals) => { stopping = true; if (child.exitCode === null && child.signalCode === null) child.kill(signal); };
    process.on("SIGINT", () => stop("SIGINT"));
    process.on("SIGTERM", () => stop("SIGTERM"));
    process.on("SIGHUP", () => stop("SIGTERM"));
    const exited = new Promise<number>(done => {
      child.once("error", () => done(1));
      child.once("exit", (code, signal) => done(code ?? (signal === "SIGINT" ? 130 : 143)));
    });
    const lines = createInterface({ input: child.stdout! });
    lines.on("line", line => {
      say(line);
      const path = /^Fichier de connexion : (.+)$/.exec(line)?.[1];
      if (!path || access) return;
      try { access = readEngineAccess(path); } catch { say("Fichier de connexion du moteur illisible."); stop("SIGTERM"); return; }
      void offer();
      if (process.stdin.isTTY) {
        say("Entrée : nouveau lien pour un autre onglet · Ctrl+C : arrêter le moteur et l’interface.");
        createInterface({ input: process.stdin }).on("line", () => { if (!stopping) void offer(); });
      }
    });
    const code = await exited;
    return stopping && (code === 130 || code === 143) ? 0 : code;
  } finally {
    if (engine && engine.exitCode === null && engine.signalCode === null) engine.kill("SIGTERM");
    await server.close();
    process.stdin.pause();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try { process.exitCode = await main(); }
  catch (error) {
    process.stderr.write(`[erreur] ${error instanceof Error ? error.message : "Lancement de l’interface impossible."}\n`);
    process.exitCode = 1;
  }
}

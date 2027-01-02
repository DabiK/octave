// Démarrage du service à l'ouverture de session de macOS : un LaunchAgent, posé seulement par `octave service enable`.
// Il lance la commande courte `octave service start`, qui détache le service puis finit. launchd ne tient donc jamais le service
// lui-même : le désactiver, ou recharger l'agent, ne peut pas arrêter un tour en cours.
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const LABEL = "local.octave.service";

/** Où poser l'agent et comment parler à launchd : toujours donnés par l'appelant, jamais devinés, pour qu'un essai n'atteigne pas la vraie session. */
export interface LoginAgents { directory: string; uid: number; launchctl(args: string[]): { status: number | null; stderr: string } }
/** Ce que l'agent lance. `log` reçoit les erreurs d'un démarrage que personne ne regarde. */
export interface AgentCommand { program: string[]; environment: Record<string, string>; log: string }

const escape = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
export const agentPath = (agents: LoginAgents) => join(agents.directory, `${LABEL}.plist`);

export function agentPlist({ program, environment, log }: AgentCommand): string {
  const variables = Object.entries(environment);
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${program.map(arg => `    <string>${escape(arg)}</string>`).join("\n")}
  </array>
${variables.length ? `  <key>EnvironmentVariables</key>
  <dict>
${variables.map(([name, value]) => `    <key>${escape(name)}</key>\n    <string>${escape(value)}</string>`).join("\n")}
  </dict>
` : ""}  <key>RunAtLoad</key>
  <true/>
  <key>AbandonProcessGroup</key>
  <true/>
  <key>ProcessType</key>
  <string>Interactive</string>
  <key>StandardErrorPath</key>
  <string>${escape(log)}</string>
</dict>
</plist>
`;
}

/** `other` : un agent est posé, mais pour un autre dépôt, un autre Node ou d'autres réglages. */
export function agentState(agents: LoginAgents, command: AgentCommand): "on" | "other" | "off" {
  try { return readFileSync(agentPath(agents), "utf8") === agentPlist(command) ? "on" : "other"; } catch { return "off"; }
}

/** Pose l'agent et le charge. Relancée, elle remplace l'agent précédent. */
export function enableAgent(agents: LoginAgents, command: AgentCommand): void {
  const path = agentPath(agents), pending = `${path}.${randomUUID()}.tmp`;
  mkdirSync(agents.directory, { recursive: true });
  try { writeFileSync(pending, agentPlist(command), { flag: "wx", mode: 0o600 }); renameSync(pending, path); }
  finally { rmSync(pending, { force: true }); }
  // Un agent déjà chargé garde son ancienne définition : il est déchargé d'abord. Absent, launchctl le refuse sans conséquence.
  agents.launchctl(["bootout", `gui/${agents.uid}/${LABEL}`]);
  const { status, stderr } = agents.launchctl(["bootstrap", `gui/${agents.uid}`, path]);
  if (status === 0) return;
  rmSync(path, { force: true });
  throw new Error(`macOS refused the login item: ${stderr.trim() || `launchctl code ${status}`}`);
}

/**
 * Un agent déjà posé pour ce dépôt suit son Node, qui a changé de dossier. Le fichier seulement : launchd le relira à la prochaine
 * ouverture de session, et le recharger maintenant lancerait le service.
 */
export function moveAgentNode(agents: LoginAgents, { program: [node, script] }: AgentCommand): void {
  const path = agentPath(agents);
  let text;
  try { text = readFileSync(path, "utf8"); } catch { return; }
  const moved = text.replace(/(<key>ProgramArguments<\/key>\s*<array>\s*<string>)[^<]*(<\/string>\s*<string>)([^<]*)/, (whole, before, between, entry) =>
    entry === escape(script!) ? `${before}${escape(node!)}${between}${entry}` : whole);
  if (moved === text) return;
  const pending = `${path}.${randomUUID()}.tmp`;
  try { writeFileSync(pending, moved, { flag: "wx", mode: 0o600 }); renameSync(pending, path); } finally { rmSync(pending, { force: true }); }
}

/** Décharge et retire l'agent. Le service en cours n'est pas touché. `false` s'il n'y avait rien à retirer. */
export function disableAgent(agents: LoginAgents): boolean {
  const path = agentPath(agents);
  let present = true;
  try { readFileSync(path); } catch { present = false; }
  const unloaded = agents.launchctl(["bootout", `gui/${agents.uid}/${LABEL}`]).status === 0;
  rmSync(path, { force: true });
  return present || unloaded;
}

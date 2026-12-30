// Ce qu'il reste à faire sur un serveur avant d'y déplacer une session : lu par SSH, sans rien y changer, puis dit étape par étape.
import type { ServerCheck, SetupStep } from "../../gui/server-contract.ts";
import { AgentRunError } from "../agent-run.ts";
import { shellQuote } from "../../bin/update.ts";
import { PROTOCOL } from "./receive.ts";
import type { Hello, HelloRequest } from "./receive.ts";
import { ConnectionRefused, Remote } from "./ssh.ts";
import type { RemoteOptions } from "./ssh.ts";

const MARK = "octave-check:";
/** Des lignes `octave-check:nom=valeur`. Ce qu'un .bashrc imprime autour ne gêne pas. */
const PROBE = `PATH="$PATH:$HOME/.local/bin:/usr/local/bin"; export PATH
say() { printf '${MARK}%s=%s\\n' "$1" "$2"; }
me=$(id -un); say user "$me"; say uid "$(id -u)"; say kernel "$(uname -s)"
[ -r /etc/os-release ] && say system "$(. /etc/os-release; printf %s "$PRETTY_NAME")"
[ -d /run/systemd/system ] && say systemd yes
command -v apt-get >/dev/null 2>&1 && say apt yes
for name in git node uv; do command -v "$name" >/dev/null 2>&1 && say "$name" "$("$name" --version 2>/dev/null | head -n 1)"; done
if command -v octave >/dev/null 2>&1; then say octave yes; octave --help 2>/dev/null | grep -q "octave move" && say moves yes; fi
[ -e "/var/lib/systemd/linger/$me" ] && say linger yes
[ -e "$HOME/.config/systemd/user/default.target.wants/octave.service" ] && say boot yes
if [ "$(id -u)" = 0 ] && home=$(getent passwd octave 2>/dev/null | cut -d: -f6) && [ -n "$home" ]; then say account yes; [ -x "$home/.local/bin/octave" ] && say account-octave yes; fi
exit 0
`;

export interface ServerFacts {
  user: string; root: boolean; system: string; systemd: boolean; apt: boolean;
  /** Versions trouvées, telles que chaque programme les dit. */ tools: Partial<Record<"git" | "node" | "uv", string>>;
  octave: boolean; /** Assez récent pour connaître `octave move`. */ moves: boolean;
  linger: boolean; boot: boolean;
  /** Compte `octave` du serveur, vu depuis root. */ account: boolean; accountOctave: boolean;
  /** Réponse de l'Octave du serveur, ou pourquoi il n'a pas répondu. */ hello?: Pick<Hello, "protocol" | "model">; problem?: string;
}

export function readFacts(text: string): ServerFacts {
  const found = new Map(text.split("\n").filter(line => line.startsWith(MARK)).map(line => {
    const at = line.indexOf("="), name = line.slice(MARK.length, at);
    return [name, line.slice(at + 1).trim().slice(0, 200)] as const;
  }));
  const yes = (name: string) => found.get(name) === "yes";
  const tools = Object.fromEntries((["git", "node", "uv"] as const).flatMap(name => found.get(name) ? [[name, found.get(name)!]] : []));
  return { user: found.get("user") ?? "", root: found.get("uid") === "0", system: found.get("system") || found.get("kernel") || "",
    systemd: yes("systemd"), apt: yes("apt"), tools, octave: yes("octave"), moves: yes("moves"), linger: yes("linger"), boot: yes("boot"), account: yes("account"), accountOctave: yes("account-octave") };
}

const REPOSITORY = "https://github.com/DabiK/octave.git", NODE = 24;
const INSTALL = `git clone ${REPOSITORY} ~/octave && ~/octave/scripts/install.sh --skip-desktop --skip-chromium --skip-gondolin`;
/** Le même serveur, avec un autre compte. Un raccourci de ~/.ssh/config garde son adresse et sa clé. */
export const withUser = (host: string, user: string) => `${user}@${host.slice(host.lastIndexOf("@") + 1)}`;
/** Un compte à lui, avec les clés SSH de root, dont les programmes tournent sans connexion ouverte. */
const ACCOUNT = "useradd --create-home --shell /bin/bash octave && install -d -m 700 -o octave -g octave ~octave/.ssh && install -m 600 -o octave -g octave ~/.ssh/authorized_keys ~octave/.ssh/authorized_keys && loginctl enable-linger octave";

const words = (items: string[]) => items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;

/** Les étapes d'une installation, dans l'ordre de docs/serveur.md. `model` : celui qu'une session y chercherait. `admin` : accès root connu au même serveur. */
export function setupSteps(host: string, facts: ServerFacts, model: string, admin?: string): SetupStep[] {
  const { root, user, tools, octave, hello } = facts, steps: SetupStep[] = [];
  const sudo = root || admin ? "" : "sudo ", elsewhere = admin && !root ? { on: admin } : {}, asAdmin = root ? "" : admin ? ` Run this as ${admin}.` : " Run this from an administrator account.";
  steps.push({ id: "connect", state: "done", detail: `Signed in as ${user}. ${facts.system}.` });

  const other = withUser(host, "octave");
  if (!root) steps.push({ id: "account", state: "done", detail: `Agents will act with all the rights of ${user}.` });
  else if (facts.account) steps.push({ id: "account", state: octave ? "optional" : "todo", use: other,
    detail: `${host} signs in as root. This server already has an octave account${facts.accountOctave ? ", with Octave installed" : ""}.` });
  else steps.push({ id: "account", state: octave ? "optional" : "todo", command: ACCOUNT,
    detail: "Agents act with all the rights of the account that runs them. Give Octave its own, without administrator rights. It will accept the same SSH keys as root. Then check again." });

  // La commande octave installée connaît le chemin de son Node.js : ce que voit une connexion SSH ne compte plus.
  const old = tools.node !== undefined && Number(/\d+/.exec(tools.node)?.[0]) < NODE;
  const missing = octave ? [] : [...(tools.git ? [] : ["Git"]), ...(tools.node && !old ? [] : [`Node.js ${NODE} or later`]), ...(tools.uv ? [] : ["uv"])];
  if (!missing.length) steps.push({ id: "tools", state: "done", detail: octave ? "In place: Octave is already installed." : `Git, Node.js ${tools.node} and uv are in place.` });
  else {
    const needsNode = !tools.node || old, needsAdmin = needsNode || !tools.git;
    const commands = [...(tools.git ? [] : [`${sudo}apt-get install -y git`]),
      ...(needsNode ? [`curl -fsSL https://deb.nodesource.com/setup_${NODE}.x | ${sudo}bash -`, `${sudo}apt-get install -y nodejs`] : []),
      // uv s'installe pour tout le serveur depuis root, sinon pour ce compte.
      ...(tools.uv ? [] : [root || admin && needsAdmin ? "curl -LsSf https://astral.sh/uv/install.sh | env UV_INSTALL_DIR=/usr/local/bin sh" : "curl -LsSf https://astral.sh/uv/install.sh | sh"])];
    steps.push({ id: "tools", state: "todo", detail: `Missing: ${words(missing)}.${needsAdmin ? asAdmin : ""}`,
      ...(facts.apt || !needsAdmin ? { command: commands.join(" && "), ...(needsAdmin ? elsewhere : {}) } : {}), ...(needsNode ? { link: { label: "Other ways to install Node.js", url: "https://nodejs.org/en/download" } } : {}) });
  }

  const current = octave && facts.moves && hello?.protocol === PROTOCOL;
  // Une version plus récente là-bas : c'est cet ordinateur qui a du retard.
  if (current) steps.push({ id: "octave", state: "done", detail: "Installed, and able to receive sessions from this computer." });
  // Outils et compte s'installent depuis root ; Octave, depuis son compte.
  else if (!octave && root) steps.push({ id: "octave", state: "later", detail: `Continue as ${other}. To run Octave as root instead, install it yourself from its repository.` });
  else if (!octave) steps.push({ id: "octave", state: "todo", command: INSTALL, detail: "Not installed for this account. This leaves out the desktop window, the browser and the microVM, which a server does not need." });
  else if (hello && hello.protocol > PROTOCOL) steps.push({ id: "octave", state: "todo", command: "octave update", local: true, detail: "The server runs a newer Octave than this computer. Update this one." });
  else if (facts.problem && facts.moves) steps.push({ id: "octave", state: "todo", command: "octave doctor", detail: `Installed, but it did not answer: ${facts.problem}` });
  else steps.push({ id: "octave", state: "todo", command: "octave update", detail: "Installed, but too old to receive a session from this computer." });

  if (!octave) steps.push({ id: "boot", state: "later", detail: "Reopens your sessions when the server restarts." }, { id: "model", state: "later", detail: "Connects the server to your model provider." });
  else {
    steps.push(facts.boot ? { id: "boot", state: "done", detail: "Octave starts with the server and reopens its sessions." }
      : !facts.systemd ? { id: "boot", state: "optional", detail: "This server has no systemd. After a restart, open your sessions again with octave." }
      : facts.linger || root ? { id: "boot", state: "optional", command: "octave service enable", detail: "Reopens your sessions when the server restarts." }
      : { id: "boot", state: "optional", command: `${sudo}loginctl enable-linger ${shellQuote(user)}`, ...elsewhere,
        detail: `Reopens your sessions when the server restarts. First let the programs of ${user} run without an open connection.${asAdmin} Then check again.` });
    steps.push(hello?.model ? { id: "model", state: "done", detail: `${model} is connected.` }
      : { id: "model", state: hello ? "optional" : "later", command: "octave", detail: `${model} is not connected there. Open Octave on the server, then type /login. The sign-in page opens on this computer.` });
  }
  return steps;
}

/** Regarde un serveur. Une connexion refusée est une réponse : la première étape reste à faire. */
export async function checkServer(host: string, model: string, ssh: RemoteOptions, { signal, admin }: { signal?: AbortSignal; admin?: string } = {}): Promise<ServerCheck> {
  const remote = new Remote(host, signal, ssh);
  try {
    try { await remote.connect(); }
    catch (error) {
      if (!(error instanceof ConnectionRefused)) throw error;
      const later = { state: "later", detail: "" } as const;
      return { host, ready: false, steps: [{ id: "connect", state: "todo", detail: error.message, command: `ssh ${host}`, local: true },
        ...(["account", "tools", "octave", "boot", "model"] as const).map(id => ({ id, ...later }))] };
    }
    const facts = readFacts(await remote.read(PROBE));
    if (!facts.user) throw new AgentRunError(`${host} did not run the check. Octave needs a server where SSH opens a shell.`);
    if (facts.octave && facts.moves) {
      try { facts.hello = await remote.run<Hello>("hello", { name: "octave", model } satisfies HelloRequest); }
      catch (error) {
        signal?.throwIfAborted();
        facts.problem = error instanceof Error ? error.message : "unknown error";
      }
    }
    const steps = setupSteps(host, facts, model, admin);
    return { host, ready: steps.some(step => step.id === "octave" && step.state === "done"), ...(facts.root ? { root: true } : {}), steps };
  } finally { remote.close(); }
}

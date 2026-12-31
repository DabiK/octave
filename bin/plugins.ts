// Terminal de la personne, comme `octave bot`. Le REPL n'appelle jamais cette commande.
import { askBots, readService, serviceDirectory } from "../gui/server/service-client.ts";
import { SESSION_ID_PATTERN } from "../src/session-log.ts";

const usage = `Set HARNESS_AUTH_DIR and either OCTAVE_PLUGIN_SESSION (session UUID) or OCTAVE_PLUGIN_BOT (bot ID).
Grant access in Plugins first. Installation alone does not grant access.
  octave plugins list
  octave plugins ID tools
  octave plugins ID TOOL --help
  octave plugins ID TOOL [--parameter VALUE ...]`;

async function run(args: string[]) {
  const [plugin, tool, flag] = args;
  if (!plugin || plugin === "--help") return usage;
  const { HARNESS_AUTH_DIR: profile, OCTAVE_PLUGIN_BOT: bot, OCTAVE_PLUGIN_SESSION: session } = process.env;
  if (!profile || process.env.HARNESS_NETWORK_MODE !== undefined) throw new Error(usage);
  const target = session !== undefined && bot === undefined && SESSION_ID_PATTERN.test(session) ? { bot: "profile", session }
    : bot && session === undefined && /^b_[0-9a-f]{12}$/.test(bot) ? { bot } : undefined;
  if (!target) throw new Error(usage);
  const info = readService(serviceDirectory(profile));
  if (!info) throw new Error("No service in this profile.");
  if (plugin === "list" && args.length === 1) {
    const { plugins } = await askBots(info, { action: "plugins", ...target });
    return plugins.filter(p => p.enabled && !p.blocked).map(p => p.id);
  }
  if (tool === "tools" && args.length === 2) return (await askBots(info, { action: "plugin-tools", ...target, plugin })).tools;
  if (tool) {
    const found = (await askBots(info, { action: "plugin-tools", ...target, plugin })).tools.find(t => t.name === tool);
    if (!found?.revision) throw new Error("Tool unavailable.");
    if (flag === "--help" && args.length === 3) {
      const flags = found.fields.map(f => {
        const text = `--${f.name} ${f.choices?.join("|") ?? f.type}`;
        return f.required ? text : `[${text}]`;
      });
      return `${found.description}\nplugins.${plugin}.${found.name}${found.signature}\noctave plugins ${plugin} ${found.name} ${flags.join(" ")}`;
    }
    const input: Record<string, unknown> = Object.create(null);
    for (let i = 2; i < args.length; i += 2) {
      const field = found.fields.find(f => `--${f.name}` === args[i]), value = args[i + 1];
      if (!field || value === undefined || field.name in input) throw new Error(usage);
      input[field.name] = field.type === "string" ? value : JSON.parse(value);
    }
    return (await askBots(info, { action: "plugin-call", ...target, plugin, tool, revision: found.revision, args: input })).result;
  }
  throw new Error(usage);
}

try {
  const result = await run(process.argv.slice(2));
  console.log(typeof result === "string" ? result : JSON.stringify(result));
} catch (error) {
  console.error(error instanceof Error && error.message === usage ? usage : "Plugin command failed. Check the profile, access and arguments.");
  process.exitCode = 1;
}

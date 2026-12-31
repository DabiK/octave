// Terminal de la personne, comme `octave bot`. Le REPL n'appelle jamais cette commande.
import { askBots, readService, serviceDirectory } from "../gui/server/service-client.ts";

const usage = `Experimental plugins. Set HARNESS_AUTH_DIR and OCTAVE_PLUGIN_BOT (bot ID). Enable access in Plugins.
  octave plugins list
  octave plugins ID tools
  octave plugins ID TOOL --help
  octave plugins ID TOOL [--parameter VALUE ...]`;

async function run(args: string[]) {
  const [plugin, tool, flag] = args;
  if (!plugin || plugin === "--help") return usage;
  const { HARNESS_AUTH_DIR: profile, OCTAVE_PLUGIN_BOT: bot } = process.env;
  if (!profile || !bot || process.env.HARNESS_NETWORK_MODE) throw new Error(usage);
  const info = readService(serviceDirectory(profile));
  if (!info) throw new Error("No service in this profile.");
  if (plugin === "list" && args.length === 1) {
    const { plugins } = await askBots(info, { action: "plugins", bot });
    return plugins.filter(p => p.enabled && !p.blocked).map(p => p.id);
  }
  if (tool === "tools" && args.length === 2) return (await askBots(info, { action: "plugin-tools", bot, plugin })).tools;
  if (tool) {
    const found = (await askBots(info, { action: "plugin-tools", bot, plugin })).tools.find(t => t.name === tool);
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
    return (await askBots(info, { action: "plugin-call", bot, plugin, tool, revision: found.revision, args: input })).result;
  }
  throw new Error(usage);
}

try {
  const result = await run(process.argv.slice(2));
  console.log(typeof result === "string" ? result : JSON.stringify(result));
} catch (error) {
  console.error(error instanceof Error && error.message === usage ? usage : "Plugin command failed. Check the bot, access and arguments.");
  process.exitCode = 1;
}

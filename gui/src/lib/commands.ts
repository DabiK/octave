/** Commandes de la zone de saisie : la page les exécute au lieu de les envoyer à l'agent. */
export interface SlashCommand {
  name: string;
  /** Argument facultatif, montré dans la liste : « [consigne] ». */
  argument?: string;
  description: string;
}

export const SLASH_COMMANDS: readonly SlashCommand[] = [
  { name: "compact", argument: "[consigne]", description: "Résumer le contexte du principal ; la consigne dit ce qu’il faut garder" },
  { name: "context", description: "Voir ce que le principal envoie au modèle" },
  { name: "help", description: "Lister les commandes" },
];

/**
 * Commande écrite dans la saisie : une barre oblique, un nom en minuscules, puis un espace ou rien.
 * « /Users/moi » ou « /usr/bin » n'en sont pas : ces textes partent comme des messages.
 */
export function parseSlash(text: string): { name: string; args: string } | undefined {
  const match = /^\/([a-z]+)(?:\s+([\s\S]*))?$/.exec(text.trim());
  return match ? { name: match[1]!, args: (match[2] ?? "").trim() } : undefined;
}

export const findCommand = (name: string) => SLASH_COMMANDS.find(command => command.name === name);

/** Commandes proposées pendant la saisie de leur nom ; aucune une fois le nom complet ou suivi d'un espace. */
export function suggestCommands(text: string): readonly SlashCommand[] {
  const match = /^\/([a-z]*)$/.exec(text);
  if (!match || findCommand(match[1]!)) return [];
  return SLASH_COMMANDS.filter(command => command.name.startsWith(match[1]!));
}

/** Texte de la saisie une fois la commande choisie : un espace suit le nom d'une commande qui attend un argument. */
export const completeCommand = (command: SlashCommand) => `/${command.name}${command.argument ? " " : ""}`;

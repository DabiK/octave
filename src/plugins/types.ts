/** Métadonnées éditoriales locales, jamais la description brute du serveur. */
export interface Plugin {
  revision?: string;
  granted?: string[];
  publicPreset?: boolean;
  /** Identité de l’accord Gmail, sur la fiche de gestion locale seulement. */
  account?: string;
  id: string;
  label: string;
  source: string;
  access: string;
  enabled: boolean;
  blocked?: string;
  mcp?: PluginReview;
}
export interface PluginReview {
  revision: string;
  transport: string;
  command?: string;
  args: string[];
  cwd?: string;
  url?: string;
  /** Noms seuls. Ressaisir les valeurs lors d'une édition. */
  keys: string[];
  sources: string[];
  inputs: string[];
  timeoutMs: number;
  allowedTools?: string[];
  /** Après revue de la cible, une deuxième décision donne accès aux outils cochés. */
  tools?: PluginTool[];
  selected?: string[];
  missing?: string[];
  reviewRequired?: boolean;
  manualRestart?: boolean;
}
export interface PluginField {
  name: string;
  original: string;
  type: string;
  required: boolean;
  choices?: string[];
}
export interface PluginTool {
  /** Jeton non secret de la génération autorisée, requis à l’appel. */
  revision?: string;
  name: string;
  original: string;
  description: string;
  signature: string;
  example: string;
  fields: PluginField[];
}
export interface PluginResult {
  source: string;
  untrusted: true;
  warning: string;
  ids?: string[];
  notes?: string[];
  text?: string[];
}

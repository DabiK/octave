/** Métadonnées éditoriales locales, jamais la description brute du serveur. */
export interface Plugin {
  revision?: string;
  /** Sessions et bots autorisés ; `all` : toutes les sessions de cet ordinateur. */
  granted?: string[];
  /** Réservé aux sessions que la personne choisit. */ limited?: boolean;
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
  /** Nom donné dans la configuration. Le titre affiché peut être celui du catalogue. */ name?: string;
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
  /** Paquet et version réellement lancés, ou version annoncée par le serveur. */
  package?: string;
  version?: string;
  /** Outils publiés qu’Octave ne sait pas appeler. Les autres fonctionnent. */
  skipped?: string[];
  /** Pourquoi le dernier essai a échoué, ou ce qui a changé. */
  problem?: string;
  /** Fonctions capables de modifier quelque chose, jamais données à un bot. */
  withheld?: string[];
  /** Ce serveur attend un compte, ouvert sur la page de `host`, ou seulement une clé. `server` : il est sur un autre site que cette page. */
  signIn?: { host: string; key?: true; server?: string };
  /** Un compte ou une clé est enregistré. */
  signedIn?: true;
  reviewRequired?: boolean;
  /** Laissé allumé par la personne, mais pas connecté : Octave réessaie de lui-même. */ waiting?: boolean;
  manualRestart?: boolean;
}
export interface PluginField {
  name: string;
  original: string;
  /** string, integer, number, boolean, array, object ou any. */
  type: string;
  required: boolean;
  choices?: string[];
  /** Légende du serveur, bornée. Donnée externe. */
  description?: string;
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
  /** Le serveur n’a pas promis une simple lecture. Absent : lecture seule. */
  writes?: true;
}
export interface PluginImage { /** Type MIME, par exemple image/png. */ type: string; /** Contenu en base64. */ data: string }
export interface PluginResult {
  source: string;
  untrusted: true;
  warning: string;
  ids?: string[];
  notes?: string[];
  text?: string[];
  images?: PluginImage[];
  /** Une partie du résultat n’est pas dans `text`. */
  truncated?: true;
}

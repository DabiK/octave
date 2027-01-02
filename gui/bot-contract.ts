/**
 * Contrat entre la page et le service pour les bots persistants. Des types seulement : ni la page ni le service n'y mettent de logique.
 * Toutes les demandes partent en `POST /api/bots` avec `{ launcher, ...BotRequest }`, comme les autres demandes au lanceur.
 * Un refus arrive avec un statut 4xx et une phrase lisible en texte brut. Les dates sont en ISO 8601, les textes déjà masqués.
 */

/** `stopped` : la personne l'a arrêté. `error` : il n'a pas pu démarrer, `problem` dit pourquoi. */
export type BotState = "stopped" | "starting" | "idle" | "working" | "error";

export interface BotSummary {
  id: string;
  name: string;
  state: BotState;
  problem?: string;
  /** Ses données ne se lisent plus : il ne peut qu'être rouvert ou supprimé. */
  unreadable?: boolean;
  model: string;
  /** Session de sa conversation, à ouvrir avec `open`. Absente avant le premier démarrage. */
  sessionId?: string;
  unread: number;
  /** Ce qui attend une décision de la personne : envois, souvenirs proposés pour l'essentiel, objectifs proposés ou à confirmer. */
  waiting: number;
  /** Sessions d'Octave que ce bot a lancées, pour le dire dans la liste des sessions. */
  started: string[];
  /** Prochain réveil, tous types confondus. */
  nextAt?: string;
}

// ---------------------------------------------------------------- Réglages

export interface BotSettings {
  name: string;
  /** Identité et règles, écrites par la personne seule. Markdown, 8 000 caractères au plus. */
  soul: string;
  /** Dossier où il travaille. Vide : son propre dossier. Changer de dossier ouvre une nouvelle conversation. */
  folder: string;
  /** `fournisseur/modèle`. Vide : le modèle par défaut d'Octave. */
  model: string;
  effort: string;
  /** Fuseau de ses horaires, par exemple `Europe/Paris`. */
  timezone: string;
  /** Souvenirs rappelés à l'ouverture d'un tour. Zéro coupe le rappel. */
  recall: number;
  consolidation: {
    /** Vide : le modèle du bot. */
    model: string;
    /** `HH:MM`, heure du passage de nuit. La semaine et le mois passent à la même heure. */
    time: string;
    nightly: boolean;
    weekly: boolean;
    monthly: boolean;
  };
  notifications: {
    /** Afficher une notification du système en plus de la liste. */
    desktop: boolean;
    /** Types coupés : ils restent dans la liste, déjà lus. */
    muted: NotificationKind[];
    /** `HH:MM`. Pendant ce temps, aucune notification du système. Dans un changement, `null` les retire : JSON perd un champ `undefined`. */
    quiet?: { from: string; to: string } | null;
  };
  /** `ask` : tout envoi vers l'extérieur attend un accord. `allow` : il part seul. */
  outbox: "ask" | "allow";
  /** Sessions que le bot peut garder au travail en même temps, 8 au plus. Zéro : il n'en lance pas. */
  sessions: number;
}

/** Seulement ce qui change, jusque dans un groupe : renvoyer le reste écraserait ce qu'un autre écran vient d'y régler. */
export type BotSettingsChange = Partial<Omit<BotSettings, "consolidation" | "notifications">> & { consolidation?: Partial<BotSettings["consolidation"]>; notifications?: Partial<BotSettings["notifications"]> };

// ---------------------------------------------------------------- Mémoire

/** Posée par l'hôte, jamais par le modèle : `owner` écrit ou validé par la personne, `agent` noté dans un de ses tours, `external` noté dans un tour ouvert par un événement extérieur. */
export type Trust = "owner" | "agent" | "external";
export type FactKind = "preference" | "decision" | "fact" | "lesson" | "person";
/** `superseded` : une valeur plus récente l'a remplacé. `archived` : peu utile, sorti des recherches. `forgotten` : retiré, annulable. */
export type FactStatus = "active" | "superseded" | "archived" | "forgotten";

export interface BotFact {
  id: string;
  text: string;
  /** Chemin court, comme `octave/service`. */
  subject: string;
  kind: FactKind;
  trust: Trust;
  status: FactStatus;
  /** `yes` : toujours chargé. `proposed` : le bot le propose, la personne décide. */
  essential: "no" | "proposed" | "yes";
  createdAt: string;
  validFrom: string;
  validTo?: string;
  supersededBy?: string;
  /** Faits qu'une fusion a réunis. */
  mergedFrom?: string[];
  /** D'où il vient. `label` se lit tel quel : « Conversation », « Hook GitHub », « Nightly pass ». */
  source: { label: string; at: string; session?: string; turn?: string };
  reads: number;
  lastReadAt?: string;
}

export interface MemoryView {
  facts: BotFact[];
  total: number;
  /** Tous les sujets, avec leur nombre de faits actifs. */
  subjects: { subject: string; facts: number }[];
  /** Place prise par l'essentiel, en jetons estimés, et sa limite. */
  essential: { tokens: number; limit: number };
}

/** Vue d'un sujet, régénérée à partir de ses faits. */
export interface BotPage { subject: string; body: string; generatedAt: string; facts: BotFact[] }

export type PassKind = "night" | "week" | "month";
export type PassOperation =
  | { op: "add"; fact: string; text: string }
  | { op: "merge"; fact: string; text: string; from: { id: string; text: string }[] }
  | { op: "replace"; fact: string; text: string; before: string }
  | { op: "retire"; fact: string; text: string; reason: string }
  | { op: "promote" | "demote"; fact: string; text: string }
  | { op: "page"; subject: string };

/** Un passage de consolidation, annulable d'un bloc tant qu'un passage plus récent n'a pas suivi. */
export interface BotPass {
  id: string;
  kind: PassKind;
  status: "running" | "done" | "nothing" | "failed" | "undone";
  startedAt: string;
  finishedAt?: string;
  /** Une phrase, ou la raison d'un échec. */
  summary: string;
  operations: PassOperation[];
  /** Propositions du modèle écartées par les vérifications, avec la règle en cause. */
  rejected: { op: string; reason: string }[];
  cost?: number;
  undoable: boolean;
}

// ---------------------------------------------------------------- Objectifs

/** `proposed` : le bot le propose. `claimed` : le bot dit avoir fini, la personne confirme. */
export type GoalStatus = "proposed" | "active" | "waiting" | "paused" | "claimed" | "done" | "dropped";
export type GoalReview = "daily" | "weekly" | "monthly";

/** Ce que la personne décide. L'agent peut le proposer, jamais le changer. */
export interface GoalDefinition { title: string; why: string; doneWhen: string; deadline?: string; limits?: string; review: GoalReview; /** Tours permis entre deux revues. */ budget: number }

export interface BotGoal extends GoalDefinition {
  id: string;
  status: GoalStatus;
  createdAt: string;
  /** Proposé, ou dit fini, pendant un tour qui a lu un texte venu de l'extérieur : à relire avant d'accepter. */
  fromOutside?: true;
  nextStep?: { text: string; at?: string };
  /** Prochaine étape ou attente écrite pendant un tour qui a lu un texte venu de l'extérieur. Modifier ou reprendre l'objectif la fait sienne. */
  stepFromOutside?: true;
  waitingFor?: string;
  nextReviewAt?: string;
  /** Tours utilisés depuis la dernière revue. */
  used: number;
  /** Revues de suite sans preuve nouvelle. À trois, le bot demande quoi faire. */
  stalled: number;
  /** Du plus récent au plus ancien, 100 au plus. */
  log: { at: string; kind: "evidence" | "step" | "review" | "status"; text: string; source?: string; fromOutside?: true }[];
}

// ---------------------------------------------------------------- Sessions lancées par le bot

/** Une session ordinaire à qui le bot a confié un travail. `asking` : elle attend une réponse. `stopped` : arrêtée par le bot ou la personne, ou coupée. */
export interface BotSession {
  id: string;
  title: string;
  folder: string;
  status: "starting" | "working" | "asking" | "done" | "failed" | "stopped";
  createdAt: string;
  changedAt: string;
  /** Session d'Octave à ouvrir. Absente tant qu'elle n'a pas démarré. */
  sessionId?: string;
  question?: string;
  /** Début de sa dernière réponse. */
  reply?: string;
  /** Pourquoi elle s'est arrêtée. */
  problem?: string;
  /** Le bot lui a écrit pendant un tour qui a lu un texte venu de l'extérieur. */
  fromOutside?: true;
}

// ---------------------------------------------------------------- Automatisations : crons et hooks

export type AutomationTrigger =
  | { type: "cron"; expression: string; timezone: string }
  | { type: "once"; at: string }
  /** Le service écoute sur `url`, en boucle locale. L'appelant envoie `Authorization: Bearer <secret>`. */
  | { type: "hook"; url: string };

export interface BotAutomation {
  id: string;
  name: string;
  /** Ce que le bot doit faire quand elle se déclenche. */
  instruction: string;
  trigger: AutomationTrigger;
  enabled: boolean;
  /** `agent` : le bot l'a créée lui-même. */
  createdBy: "owner" | "agent";
  /** Créée par le bot pendant un tour qui a lu un texte venu de l'extérieur. */
  fromOutside?: true;
  nextAt?: string;
  lastAt?: string;
  lastResult?: "delivered" | "failed";
}

/** `hook` ne porte pas d'adresse : le service la choisit. */
export type AutomationDraft = { id?: string; name: string; instruction: string; enabled: boolean;
  trigger: { type: "cron"; expression: string; timezone: string } | { type: "once"; at: string } | { type: "hook" } };

// ---------------------------------------------------------------- Entrées, sorties, notifications

export type NotificationKind = "message" | "approval" | "goal" | "memory" | "automation" | "error";
export interface BotNotification {
  id: string;
  at: string;
  kind: NotificationKind;
  title: string;
  text: string;
  read: boolean;
  /** Ce qu'elle ouvre dans la page. */
  target?: { view: "conversation" | "memory" | "passes" | "goals" | "automations" | "activity" | "connections"; id?: string };
}

/** `unknown` : coupé pendant l'envoi. Il ne repart jamais seul. */
export type OutboundStatus = "waiting" | "sending" | "sent" | "rejected" | "failed" | "unknown";
/** Une ligne du trafic du bot, de la plus récente à la plus ancienne. */
export type BotActivity =
  | { type: "in"; id: string; at: string; source: string; text: string; status: "waiting" | "working" | "answered" | "failed" }
  | { type: "out"; id: string; at: string; channel: string; text: string; status: OutboundStatus; error?: string; decidedAt?: string; /** Écrit pendant un tour qui a lu un texte venu de l'extérieur. */ fromOutside?: true };

/** Destination d'un envoi. `gui` existe toujours ; `webhook` envoie un POST JSON à une adresse choisie par la personne ; `link` est sa propre conversation dans une messagerie reliée. */
export interface BotChannel { id: string; type: "gui" | "webhook" | "link"; name: string; url?: string; enabled: boolean }

// ---------------------------------------------------------------- Messageries

/** Messagerie qu'Octave sait relier. Les écrans se font à partir d'ici : une nouvelle n'en demande pas d'autre. */
export interface BotConnector { /** Tracés dans un carré de 24 unités. Absent : la page montre l'initiale. */ logo?: { color: string; path: string }[]; primary?: true; mentions?: true; qr?: string; prefix?: string; type: string; label: string; steps: string[]; fields: { name: string; label: string; help: string; secret?: true }[] }
export interface BotLink {
  id: string;
  type: string;
  label: string;
  /** Compte du bot dans cette messagerie, par exemple `@nova_bot`. */
  account: string;
  /** La seule personne écoutée. Absente tant que le code n'a pas été reçu. */
  person?: string;
  /** Quand elle a été reliée : la même personne peut l'être de nouveau. */
  linkedAt?: string;
  /** Un code attend encore sa personne. */
  pairing?: true;
  disabled?: true;
  /** Les mentions du seul titulaire, en plus des messages privés. */
  mentions?: true;
  /** `offline` : `problem` dit pourquoi. Octave réessaie, sauf si les identifiants sont refusés. */
  state: "connecting" | "online" | "offline";
  problem?: string;
}
/** Montré une seule fois : le service n'en garde que l'empreinte. `url` ouvre la conversation et envoie le code. */
export interface BotInvite { code: string; until: string; url?: string }

// ---------------------------------------------------------------- Demandes

export interface BotDetail extends BotSummary {
  settings: BotSettings;
  goals: BotGoal[];
  /** De la plus récente à la plus ancienne. */
  sessions: BotSession[];
  automations: BotAutomation[];
  channels: BotChannel[];
  links: BotLink[];
  gmail?: {
    account: string; grants: string[]; filter: string; disabled?: true; problem?: string; lastSync?: string;
    drafts: { id: string; to: string; subject: string; body: string }[];
  };
  passes: BotPass[];
  /** Souvenirs que le bot propose pour l'essentiel. */
  proposals: BotFact[];
  /** Tous les envois qui attendent un accord, du plus récent au plus ancien. */
  outbox: Extract<BotActivity, { type: "out" }>[];
}

import type { Plugin, PluginTool, PluginResult } from "../src/plugins/types.ts";

import type { MailRequest, MailReplies } from "./plugin-mail-contract.ts";
type PluginScope = { session: string; epoch: string; exchange: number };
export type BotRequest =
  | MailRequest
  | { action: "plugin-jira"; bot: "profile"; revision: string; operation: "connect" | "disconnect"; confirmed: true }
  | { action: "plugin-jira"; bot: "profile"; revision: string; operation: "poll" | "cancel"; attempt: string }
  | { action: "plugin-install"; bot: "profile"; plugin: string; remove?: boolean }
  | { action: "plugin-grant"; bot: "profile"; plugin: string; /** `all` : toutes les sessions de cet ordinateur, même après un redémarrage. */ session: string; enabled: boolean; revision: string }
  | { action: "plugin-signin"; bot: "profile"; plugin: string } & ({ operation: "start"; revision: string; consent: true; /** La page de connexion montrée à la personne. */ host: string } | { operation: "key"; revision: string; key: string } | { operation: "poll"; attempt: string } | { operation: "cancel"; attempt: string })
  | { action: "plugin-connect"; bot: "profile"; plugin: string; revision: string; consent: true; bindings?: Record<string, string>; /** Absent : les lectures seulement. */ tools?: string[]; /** `all`, une session, ou personne. */ session?: string }
  | { action: "plugins"; bot: string; active?: boolean; scope?: PluginScope; session?: string }
  | { action: "plugin-unlock"; bot: string; phrase?: string; /** Supprimer les réglages illisibles. */ reset?: true }
  | { action: "plugin-import"; bot: string; json: string; phrase?: string; replace?: string; revision?: string }
  | { action: "plugin-remove"; confirmed: true; bot: string; plugin: string; revision: string }
  | { action: "plugin-inspect"; bot: string; plugin: string; revision: string; bindings: Record<string, string>; consent: true }
  | { action: "plugin-toggle"; bot: string; plugin: string; enabled: boolean; revision?: string; tools?: string[] }
  | { action: "plugin-tools"; revision?: string; scope?: PluginScope; session?: string; bot: string; plugin: string }
  | { action: "plugin-call"; revision: string; scope?: PluginScope; session?: string; bot: string; plugin: string; tool: string; args: Record<string, unknown> }
  | { action: "list" }
  /** Répond dès que `revision` change, ou après 25 secondes sans changement. `wait: false` répond tout de suite : un onglet masqué ne garde pas une connexion. */
  | { action: "watch"; revision: number; wait?: false }
  | { action: "create"; settings: Partial<BotSettings> & { name: string } }
  | { action: "get" | "start" | "stop" | "remove"; bot: string }
  /** Démarre le bot au besoin et rend le lien de sa conversation, à suivre comme celui de `/api/start`. */
  | { action: "open"; bot: string }
  | { action: "update"; bot: string; change: BotSettingsChange }
  | { action: "memory"; bot: string; query?: string; subject?: string; status?: FactStatus; kind?: FactKind; /** Seulement l'essentiel. */ essential?: true; offset?: number }
  /** L'histoire d'un fait, quel que soit son état. */
  | { action: "trace"; bot: string; id: string }
  | { action: "page"; bot: string; subject: string }
  /** Avec `id`, l'ancien fait est remplacé et garde sa valeur. Un fait écrit ici a la confiance `owner`. */
  | { action: "remember"; bot: string; id?: string; text: string; subject: string; kind: FactKind; essential?: boolean }
  /**
   * `accept` et `decline` répondent à une proposition pour l'essentiel. `promote` y met un fait que personne n'a proposé. Un fait
   * entré dans l'essentiel prend la confiance `owner` et la garde s'il en sort. `erase` est définitif.
   */
  | { action: "fact"; bot: string; id: string; do: "accept" | "decline" | "promote" | "demote" | "forget" | "restore" | "erase" }
  | { action: "consolidate"; bot: string; kind: PassKind }
  | { action: "undo"; bot: string; pass: string }
  | { action: "goal"; bot: string; id?: string; definition: GoalDefinition }
  /** `accept` : active un objectif proposé, ou confirme un objectif annoncé fini. `decline` : écarte l'un, relance l'autre. */
  | { action: "goal-status"; bot: string; id: string; do: "accept" | "decline" | "pause" | "resume" | "drop" }
  /** Arrête le travail d'une session lancée par le bot, qui l'apprend. La conversation reste. */
  | { action: "session-stop"; bot: string; id: string }
  | { action: "automation"; bot: string; draft: AutomationDraft }
  | { action: "automation-do"; bot: string; id: string; do: "run" | "enable" | "disable" | "remove" }
  /** Rend un nouveau secret, montré une seule fois. L'ancien cesse de marcher. */
  | { action: "automation-secret"; bot: string; id: string }
  | { action: "channel"; bot: string; id?: string; name: string; url: string; enabled: boolean }
  | { action: "channel-remove"; bot: string; id: string }
  | { action: "connectors" }
  /** Vérifie les identifiants auprès de la messagerie, les garde, puis attend la personne avec un code. */
  | { action: "link"; bot: string; type: string; credentials: Record<string, string>; mentions?: boolean }
  | { action: "integration"; bot: string; id: string; do: "enable" | "disable" | "test" | "ping" | "mentions-on" | "mentions-off" | "remove" }
  | { action: "authorize"; bot: string; type: string; clientId?: string; clientSecret?: string; grants?: string[]; filter?: string }
  | { action: "authorization"; bot: string; id: string; cancel?: boolean }
  | { action: "draft"; bot: string; id: string; approve: boolean }
  /** Nouveau code, pour relier une autre personne ou après un code expiré. L'ancienne reste reliée jusque-là. */
  | { action: "link-invite" | "link-remove"; bot: string; id: string }
  /** `before` : identifiant de la dernière ligne reçue, ici et pour les notifications. */
  | { action: "activity"; bot: string; before?: string }
  | { action: "decide"; bot: string; id: string; approve: boolean }
  | { action: "notifications"; bot?: string; before?: string }
  /** Sans `ids`, toutes celles du bot, ou de tous les bots. */
  | { action: "read"; bot?: string; ids?: string[] };

interface BotReplies extends MailReplies {
  "plugin-jira": { attempt?: string; launch?: string; done?: true };
  "plugin-install": Record<string, never>;
  "plugin-grant": Record<string, never>;
  "plugin-connect": { plugin: Plugin };
  "plugin-signin": { attempt?: string; /** Lien local à ouvrir dans le navigateur de cet ordinateur. */ launch?: string; done?: true };
  plugins: { plugins: Plugin[]; /** Octave a son app Google : Gmail, Drive et Calendar se connectent d'un clic. */ google?: true; installed?: string[]; sessions?: { id: string; name: string }[]; storage?: "new" | "damaged" | "locked" | "saved"; /** Faux : aucune phrase ne peut rouvrir ces réglages. */ recoverable?: boolean; cleanup?: boolean };
  "plugin-unlock": { plugins: Plugin[] };
  "plugin-import": { plugins: Plugin[] };
  "plugin-remove": { plugins: Plugin[] };
  "plugin-inspect": { plugins: Plugin[] };
  "plugin-toggle": { plugins: Plugin[] };
  "plugin-tools": { tools: PluginTool[] };
  "plugin-call": { result: PluginResult };
  list: { revision: number; bots: BotSummary[] };
  watch: { revision: number; bots: BotSummary[]; /** Notifications arrivées depuis `revision`, pour l'affichage du système. */ fresh: (BotNotification & { bot: string; desktop: boolean })[] };
  create: { bot: BotDetail };
  get: { bot: BotDetail };
  start: { bot: BotDetail };
  stop: { bot: BotDetail };
  remove: Record<string, never>;
  /** `engine` : comme `/api/start`, pour ouvrir la conversation sans recharger la page. */
  open: { engine: string; link: string };
  update: { bot: BotDetail };
  memory: MemoryView;
  page: BotPage;
  /** `before` : les valeurs remplacées, de la plus récente à la plus ancienne. `merged` : les faits réunis ou retirés comme doublons de celui-ci. */
  trace: { fact: BotFact; before: BotFact[]; merged: BotFact[] };
  remember: { fact: BotFact };
  fact: { fact?: BotFact };
  consolidate: { pass: BotPass };
  undo: { pass: BotPass };
  goal: { goal: BotGoal };
  "goal-status": { goal: BotGoal };
  "session-stop": { session: BotSession };
  /** `secret` : à la création d'un hook seulement, montré une seule fois. */
  automation: { automation: BotAutomation; secret?: string };
  "automation-do": { automation?: BotAutomation };
  "automation-secret": { secret: string };
  channel: { channel: BotChannel };
  "channel-remove": Record<string, never>;
  connectors: { connectors: BotConnector[] };
  /** `invite` absent : la personne était déjà reliée à ce compte. */
  link: { link: BotLink; invite?: BotInvite };
  "link-invite": { invite: BotInvite };
  "link-remove": Record<string, never>;
  integration: { message: string };
  draft: Record<string, never>;
  authorize: { id: string };
  /** Le lien OAuth et le QR ne figurent jamais sur la fiche du bot. */
  authorization: { url?: string; qr?: string; done?: true; link?: BotLink; invite?: BotInvite };
  activity: { items: BotActivity[]; more: boolean };
  decide: { item: BotActivity };
  notifications: { items: (BotNotification & { bot: string })[]; more: boolean };
  read: Record<string, never>;
}

export type BotReply<A extends BotRequest["action"]> = BotReplies[A];

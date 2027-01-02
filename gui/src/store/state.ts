// État de l'interface, réduit des trames du moteur. Les vues ne lisent que lui.
import type { BtwStatus, BtwItem, Frame, Activity, AuthStep, Branch, ContextBreakdown, ContextGauge, Coordination, PluginProposal, ProviderUsage, PythonValue, Settings, TaskResult, VariablesSnapshot } from "../protocol/frames.ts";

export type AgentStatus = "running" | "done" | "error" | "cancelled";
export interface AgentInfo {
  id: string;
  name: string;
  parentId: string | null;
  kind: "main" | "spawn" | "fork";
  model: string;
  depth: number;
  status: AgentStatus;
  objective: string;
  cells: number;
  /** Statut de la remise structurée (`done`, `partial`, `blocked`), quand il y en a une. */
  resultStatus?: string;
  artifact?: unknown;
  resultUnavailable?: boolean;
  /** Fin de la demande, qui peut précéder la fermeture d’un worker conservé. */
  endedAt?: string;
  checks?: string[];
  remaining?: string[];
  durationMs?: number;
  /** Nouvel essai en attente d'un appel au modèle revenu en erreur passagère. */
  retry?: ModelRetry;
  /** Raison de l'échec telle que le journal la donne : une catégorie, jamais le message du fournisseur. */
  error?: string;
}
/** Un worker conservé peut avoir rendu son résultat tout en gardant son Python ouvert. */
export function working(agent: AgentInfo): boolean {
  return agent.status === "running" && !agent.endedAt;
}

export interface ModelRetry { attempt: number; maxRetries: number; delayMs: number; category: string; status?: number }

export type CellStatus = "running" | "ok" | "error" | "wait_interrupted" | "interrupted";
/** Image qu'une cellule a jointe pour le modèle, réduite par le moteur. */
export interface CellImage { id: number; name: string; src: string }

export interface Cell {
  key: string;
  /** Rang parmi les cellules écrites par les agents ; 0 pour une cellule de l'hôte. */
  number: number;
  agentId: string;
  turnId: string | null;
  /** Cellule de l'hôte, sans appel d'outil de l'agent. */
  host: boolean;
  toolCallId?: string;
  cellId?: string;
  label: string;
  code?: string;
  codeTruncated: boolean;
  status: CellStatus;
  background?: boolean;
  executionAt?: string;
  startedAt: string;
  endedAt?: string;
  /** Sortie vue en direct seulement : le journal ne garde aucune sortie Python. */
  output: "unseen" | "observed" | "omitted";
  outputs: Record<string, string>;
  outputTruncated: boolean;
  omittedBytes?: number;
  /** Compteurs du journal par canal, en unités UTF-16 reçues. */
  received: Record<string, number>;
  /** Gardées en mémoire par le moteur : absentes d'une session passée. */
  images?: CellImage[];
}

export type QuestionState = "open" | "answered" | "expired" | "lost";
/** POC des widgets. `lost` : connu par le journal ou d'avant une coupure, sans contenu ; le moteur renvoie les ouverts. */
export interface WidgetInfo { id: string; agentId: string; cellId: string | null; title: string; html: string; data: unknown; version: number; pinned: boolean;
  /** Dernier épinglage annoncé par le moteur, qui ignore celui choisi dans la page (`pinned`). */
  enginePinned?: boolean;
  phase: "open" | "closed" | "lost" }
export interface AgentUpdate { kind: "notification"; key: string; text: string }
/** Horaire, objectif ou source externe qui a lancé un tour. */
export interface WakeEvent { id: string; source: string }
export type ThreadItem =
  | { kind: "user"; key: string; turnId: string | null; text: string; truncated: boolean; steer: boolean }
  | { kind: "assistant"; key: string; turnId: string | null; text: string; truncated: boolean; task?: TaskResult }
  | { kind: "cell"; key: string; cell: string }
  | { kind: "delegation"; key: string; agentId: string }
  | { kind: "agent-result"; key: string; agent: AgentInfo }
  | { kind: "handoff"; key: string; agentId: string }
  | { kind: "question"; key: string; id: string; text: string; options: string[]; plugin?: PluginProposal; state: QuestionState }
  | AgentUpdate
  | { kind: "widget"; key: string; id: string }
  /** Tour lancé par des widgets que l'agent a choisis pour le réveiller : ni texte ni message de la personne. */
  | { kind: "wake"; origin?: "btw"; key: string; turnId: string | null; widgets: { id: string; events: number }[]; events?: WakeEvent[] }
  | { kind: "failure"; key: string; turnId: string; reason: string }
  | { kind: "interrupted"; key: string; turnId: string | null; lost?: boolean }
  | { kind: "btw"; key: string; noteId: string; text: string; status: BtwStatus }
  /** `quiet` : simple information, rangée avec le travail qui l'entoure. */
  | { kind: "note"; key: string; text: string; quiet?: boolean }
  /**
   * Réflexion lisible d'un message de l'agent, reçue en direct seulement : le journal ne la garde pas.
   * `title` : nom que le modèle y donne à son étape. `partial` : figée par une coupure avant la fin de son message, son texte peut être tronqué.
   */
  | { kind: "thinking"; key: string; text: string; title?: string; live: boolean; partial?: boolean }
  /**
   * Compaction du principal : `trigger` dit qui l'a voulue (`user`, `agent`, `net`, `overflow`) ; `instructions`, qu'une consigne
   * l'a guidée ; `refused`, le motif d'un refus.
   */
  | { kind: "compaction"; key: string; trigger: string; before?: ContextGauge; after?: ContextGauge; instructions?: boolean; refused?: string };

export interface AppState {
  session: { id: string; save?: string; model: string; activity: Activity; cwd: string; effort: string; contextPercent?: number;
    /** Dernière jauge du contexte du principal lue dans le journal : jetons utilisés, fenêtre, origine de la mesure. */
    gauge?: ContextGauge;
    /** Session reprise par celle-ci : la page relit son fil au-dessus du sien. */
    resumedFrom?: string } | undefined;
  /** Vrai entre `hello` et `live` : les événements relus racontent le passé et ne changent pas l'activité. */
  replaying: boolean;
  lastSeq: number;
  /** Par agent, numéro du journal à la fin du dernier message dont la page connaît l'étape : un titre relu jusque-là est un doublon. */
  named: Record<string, number>;
  /** Journal sequence of the last message received from the user by the main agent. */
  lastUserMessageSeq?: number;
  title: string;
  agents: Record<string, AgentInfo>;
  agentOrder: string[];
  /** Fin reçue en direct, pour le dernier état de la capsule. */
  lastSettledAgent?: string;
  thread: ThreadItem[];
  /** Le principal a répondu et son modèle n'a pas été rappelé : si le tour reste ouvert, il attend ses workers. */
  replied?: boolean;
  /** Dernière prise de parole en direct, déjà présente dans le fil. */
  latestUpdate?: AgentUpdate;
  /** Conversation de chaque sous-agent : consignes reçues, réponses, cellules et délégations, comme le fil du principal. */
  conversations: Record<string, ThreadItem[]>;
  cells: Record<string, Cell>;
  cellOrder: string[];
  /** Cellules en cours : les clore à la fin d'un tour ne relit pas toutes celles de la session. */
  running: Set<Cell>;
  /** Nombre de cellules écrites par les agents, hors cellules de l'hôte. */
  cellCount: number;
  /** Texte en cours d'écriture par agent, éphémère. */
  streaming: Record<string, string>;
  /**
   * Message en cours de chaque agent, pour sa réflexion : longueur de son fil au début du message (`at`) et,
   * dès que de la réflexion est arrivée, clé de sa section.
   */
  thinking: Record<string, { at: number; item?: Extract<ThreadItem, { kind: "thinking" }> }>;
  /** Tours dont le résultat est déjà affiché. */
  results: Record<string, true>;
  /** Trames qui ont fait lever le réducteur et ont été écartées. */
  dropped: number;
  /** Index internes : appel d'outil ou cellule du runtime → clé de cellule. */
  byTool: Record<string, string>;
  byCell: Record<string, string>;
  /** Échec affiché de chaque tour, que son résultat complète. */
  failures: Record<string, Extract<ThreadItem, { kind: "failure" }>>;
  /** Tours arrêtés à la demande : leur échec n'est pas affiché comme une panne. */
  /** Tours arrêtés à la demande, avec la raison d'échec retenue tant que la session y survit. */
  interrupted: Record<string, string>;
  /** Réglages publiés par le moteur ; absents avec un moteur qui ne les offre pas. */
  settings: Settings | undefined;
  preparation?: Extract<Frame, { type: "sandbox_progress" }>;
  testing?: Extract<Frame, { type: "sandbox_testing" }>;
  sandboxTest?: Extract<Frame, { type: "sandbox_result" }>;
  /** Connexion par navigateur en cours ou tout juste finie, par fournisseur. */
  auth: Record<string, AuthProgress>;
  /** Dernières variables lues, par agent. Jamais conservées hors de la page. */
  variables: Record<string, VariablesSnapshot>;
  /** Agents dont l'instantané affiché a été poussé pendant un tour, avec les noms nouveaux ou modifiés depuis le précédent. */
  liveVariables: Record<string, { changed: string[] }>;
  /** Dernier détail de variable lu, avec l'agent qui le porte. */
  variable: { agentId: string; value: PythonValue } | undefined;
  /** Dernière vue de coordination lue dans le moteur. */
  coordination: Coordination | undefined;
  /** Dernière répartition du contexte du principal lue dans le moteur : des compteurs seulement. */
  context: ContextBreakdown | undefined;
  /** Dernière analytique des fournisseurs lue dans le moteur : limites vues et consommation par modèle. */
  providerUsage: ProviderUsage | undefined;
  /** Branches isolées ouvertes, et le dernier diff lu. */
  btw?: { id: string; busy: boolean; items: BtwItem[] };
  branches: Branch[] | undefined;
  diff: { agentId: string; patch: string; truncated: boolean } | undefined;
  /** Réorientations acceptées par le moteur que le journal n'a pas encore publiées : l'agent les lira à sa prochaine décision. */
  pendingSteers: { key: string; text: string }[];
  /** Réorientations qu'un tour a fini sans lire : la zone de saisie les reprend. */
  returnedSteers: string[];
  /** Widgets de la session, par identifiant. Leur contenu ne vit que dans la page. */
  widgets: Record<string, WidgetInfo>;
  /** Textes qu'un widget propose à la zone de saisie : la personne les envoie elle-même. */
  drafts: string[];
  nextKey: number;
}

/** Dernière étape d'une connexion par navigateur ; le lien et le code restent affichables pendant une demande de saisie. */
export interface AuthProgress { state: AuthStep["state"]; url?: string; code?: string; message?: string; reason?: string; options?: { id: string; label: string }[] }

export function initialState(): AppState {
  return { session: undefined, replaying: false, lastSeq: 0, named: {}, title: "", agents: {}, agentOrder: [], thread: [], conversations: {}, cells: {}, cellOrder: [], running: new Set(), cellCount: 0,
    streaming: {}, thinking: {}, results: {}, dropped: 0, byTool: {}, byCell: {}, failures: {}, interrupted: {}, settings: undefined, auth: {}, variables: {}, liveVariables: {}, variable: undefined, coordination: undefined, context: undefined, providerUsage: undefined, branches: undefined, diff: undefined, pendingSteers: [], returnedSteers: [], widgets: {}, drafts: [], nextKey: 0 };
}

export type QuestionItem = Extract<ThreadItem, { kind: "question" }>;

/** Le panneau suit les questions ouvertes dans l'ordre du fil, même quand d'autres messages arrivent. */
export function pendingQuestions(state: AppState, selected?: string) {
  // Entre hello et le renvoi des questions, garder les formulaires montés pour conserver les brouillons.
  const forms = state.thread.filter((item): item is QuestionItem => item.kind === "question" && (item.state === "open" || item.state === "lost"));
  const questions = forms.filter(item => item.state === "open");
  const index = Math.max(0, questions.findIndex(item => item.id === selected));
  return { forms, questions, index };
}

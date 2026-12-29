import { basename } from "node:path";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { PythonRuntime } from "./python-runtime.ts";
import type { ReplObserver } from "./repl-tool.ts";
import { limitResumeNames, writeResume } from "./session-resume.ts";
import type { ResumeBase, ResumeSaveOptions, ResumeSettings } from "./session-resume.ts";
import type { WidgetBoard } from "./widgets.ts";

type TraceEvent = Parameters<ReplObserver>[0];
/** `turn` et `checkpoint` suivent le modèle, `idle` et `closing` les widgets, `settings` republie sans recopier Python. */
type SaveKind = "turn" | "checkpoint" | "idle" | "closing" | "settings";

/** Ce que la sauvegarde lit de la session et lui rend. */
export interface ResumeHost {
  /** Un tour se prépare ou tourne. */
  readonly active: boolean;
  readonly stopped: boolean;
  /** Demande du tour, à relier au point publié. */
  readonly requestKey: string | undefined;
  settings(): ResumeSettings;
  /** Transcript à reprendre, compaction appliquée. */
  messages(): AgentMessage[];
  copyPython(directory: string, timeoutMs: number): Promise<void>;
  published(generation: string): void;
  trace(event: TraceEvent): void;
}

export interface ResumeSaverOptions extends ResumeSaveOptions {
  /** Attente après un changement de widget, attente maximale depuis le premier, espacement entre deux copies au repos. */
  widgetDelayMs?: number;
  widgetMaxWaitMs?: number;
  widgetSpacingMs?: number;
}

/** Python travaille ou une tâche le retient : la copie n'a pas échoué, elle attend qu'il se libère. */
const HELD = /already running|held by a background task/;
/** Celle qui a attendu Python jusqu'à son délai ; l'autre est refusée sans attendre. */
const WAITED = /held by a background task/;

/**
 * Décide quand publier un point de reprise ; `session-resume.ts` en écrit les fichiers. Les sauvegardes passent une par une.
 * Au repos, un widget changé ou un point publié sans Python, alors occupé, en déclenche une. Elle cède à Python occupé et
 * reste silencieuse si elle échoue.
 */
export class ResumeSaver {
  /** Tours enregistrés, ceux d'avant la reprise compris. */
  turns: number;
  last?: { state: "complete" | "partial" | "failed"; turns: number; generation?: string };
  private readonly options: ResumeSaverOptions;
  private readonly host: ResumeHost;
  private readonly runtime: PythonRuntime;
  private readonly widgets?: WidgetBoard;
  private readonly base?: ResumeBase;
  private version?: Pick<ResumeBase, "transcript" | "versionDirectory" | "snapshot">;
  private saving?: Promise<void>;
  private turn?: Promise<void>;
  /** À appeler quand le tour ne touche plus au transcript : la fermeture l'attend avant sa propre copie. */
  endTurn: () => void = () => {};
  /** Après une reprise, Python n'est pas recopié avant le premier tour. */
  private awaitingFirstTurn: boolean;

  /** Python a changé depuis la dernière copie : un widget, ou un point publié sans lui. */
  private unsaved = false;
  /** Premier et dernier changement que la copie en cours ou à venir doit reprendre. */
  private changes?: { first: number; last: number };
  private timer?: ReturnType<typeof setTimeout>;
  private nextIdleAt = 0;
  /** Une copie a échoué : inutile de recommencer avant le prochain changement ou la fermeture. */
  private paused = false;
  /** Session arrêtée, une copie a déjà attendu Python autant que permis : la fermeture ne recommence pas. */
  private waited = false;

  constructor(options: ResumeSaverOptions, host: ResumeHost, runtime: PythonRuntime, widgets?: WidgetBoard, base?: ResumeBase) {
    this.options = options;
    this.host = host;
    this.runtime = runtime;
    this.widgets = widgets;
    this.base = base;
    this.version = base;
    this.turns = base?.transcript.turns ?? 0;
    this.awaitingFirstTurn = base !== undefined;
    widgets?.watch(() => this.widgetChanged());
  }

  /** Sauvegarde en cours ou dernière terminée, absente tant qu'aucune n'a été demandée. */
  get pending(): Promise<void> | undefined { return this.saving; }

  beginTurn(): void {
    this.cancelTimer();
    this.awaitingFirstTurn = false;
    this.turn = new Promise(resolve => { this.endTurn = resolve; });
  }

  async checkpoint(): Promise<void> { await this.save("checkpoint"); }

  saveTurn(): Promise<void> { return this.enqueue(() => this.save("turn")); }

  /** Après un changement de modèle, d'effort ou d'advisor. Une demande interrompue, ou un reçu illisible, ne tient qu'au point d'origine : le premier tour enregistrera le réglage. */
  settingsChanged(): void {
    if (this.turns > 0 && !(this.awaitingFirstTurn && (this.base?.pending || this.base?.unreadableReceipt))) void this.enqueue(() => this.save("settings"));
  }

  /** Arme la prochaine sauvegarde au repos, s'il reste quelque chose à copier. */
  schedule(): void {
    if (!this.unsaved || this.paused || this.awaitingFirstTurn || this.host.stopped || this.host.active || !this.runtime.usable) return;
    const { widgetDelayMs: delay = 3000, widgetMaxWaitMs: maxWait = 30_000 } = this.options;
    const now = Date.now(), { first, last } = this.changes ?? { first: now, last: now };
    this.cancelTimer();
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.saveQuietly("idle");
    }, Math.max(0, Math.min(last + delay, first + maxWait) - now, this.nextIdleAt - now));
  }

  /**
   * Avant la fermeture de Python, session déjà arrêtée. Au plus deux copies : la seconde reprend ce qu'un gestionnaire a
   * changé pendant la première. Une copie de fermeture qui vient d'échouer, sans changement depuis, n'est pas retentée.
   * Python n'est attendu qu'une fois.
   */
  async close(): Promise<void> {
    this.cancelTimer();
    await this.turn;
    await this.saving;
    for (let copies = 0; copies < 2 && this.unsaved && !this.waited && !(copies > 0 && this.paused) && this.runtime.usable; copies++) {
      await this.saveQuietly("closing");
    }
  }

  private enqueue(save: () => Promise<unknown>): Promise<void> {
    return this.saving = (this.saving ?? Promise.resolve()).then(async () => { await save(); });
  }

  private cancelTimer(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  private widgetChanged(): void {
    const now = Date.now();
    this.paused = false;
    this.unsaved = true;
    this.changes = { first: this.changes?.first ?? now, last: now };
    this.schedule();
  }

  private saveQuietly(kind: "idle" | "closing"): Promise<void> {
    return this.enqueue(async () => {
      if (!this.unsaved || this.awaitingFirstTurn || this.host.active || !this.runtime.usable) return;
      if (kind === "idle") {
        if (this.host.stopped || this.paused) return;
        // Minuteur armé pendant une copie plus longue que l'espacement : il attend son tour.
        if (Date.now() < this.nextIdleAt) { this.schedule(); return; }
      }
      // Un gestionnaire ou une cellule travaille : même issue qu'une copie refusée, sans toucher au disque. La fermeture ne lui cède pas :
      // sa copie passe dès que Python est libre, au prochain await d'un gestionnaire async ou après un gestionnaire synchrone.
      const outcome = kind === "idle" && (this.widgets?.handlerBusy || this.runtime.hasBackground) ? "busy" : await this.save(kind);
      const now = Date.now();
      // Un refus immédiat n'est pas une copie tentée : il repart d'une fenêtre neuve, sans espacement.
      if (outcome === "busy") this.changes = { first: now, last: now };
      else this.nextIdleAt = now + (this.options.widgetSpacingMs ?? 30_000);
      if (outcome === "saved") this.paused = false;
      this.schedule();
    });
  }

  private async save(kind: SaveKind): Promise<"saved" | "busy" | "failed"> {
    const started = performance.now(), events: TraceEvent[] = [], { host, runtime, widgets } = this;
    const checkpoint = kind === "checkpoint", quiet = kind === "idle" || kind === "closing";
    const reuse = kind === "settings" ? this.version : undefined;
    if (kind === "settings" && !reuse) return "failed";
    let outcome: "saved" | "busy" | "failed" = "saved";
    // Marque des widgets avant la copie, à rendre si le point n'est pas publié.
    let dirty: boolean | undefined, captured = false;
    try {
      const messages = reuse?.transcript.messages ?? host.messages();
      const requestKey = host.requestKey ?? this.version?.transcript.requestKey;
      const result = await writeResume(this.options.directory, { ...host.settings(),
        // Le transcript repris tel quel peut dater d'avant l'avis de reprise.
        ...(reuse ? { place: reuse.transcript.place } : {}), ...(requestKey ? { requestKey } : {}), ...(checkpoint ? { checkpoint: true } : {}),
        turns: reuse?.transcript.turns ?? this.turns + Number(checkpoint), messages },
      reuse ? { reuse } : { history: runtime.captureHistory(), ...(quiet ? { requireSnapshot: true } : {}), snapshot: async directory => {
        if (!runtime.usable) throw new Error("Python is unavailable.");
        // Un gestionnaire travaille : même issue qu'une exécution en cours, sans événement.
        if (runtime.hasBackgroundCode || (kind === "idle" && widgets?.handlerBusy)) throw new Error("A Python cell is already running. Run cells sequentially.");
        dirty = this.unsaved;
        // Une copie de fin de tour ou un point de reprise pendant un gestionnaire laisse la marque : ce qu'il changera dans
        // Python après la copie part avec la sauvegarde suivante, au plus tard à la fermeture.
        this.unsaved = !quiet && widgets?.handlerBusy === true;
        this.changes = undefined;
        const release = kind === "idle" ? widgets?.holdDeliveries() : undefined;
        try {
          await host.copyPython(directory, this.options.timeoutMs ?? 30_000);
          // Sans tableau actif, les widgets d'une reprise sont réécrits tels quels.
          const saved = widgets ? widgets.saved() : this.base?.widgets;
          captured = true;
          return saved;
        } catch (error) {
          this.unsaved ||= dirty;
          this.waited = host.stopped && WAITED.test(String(error));
          throw error;
        } finally { release?.(); }
      } });
      this.version = result;
      const generation = basename(result.versionDirectory);
      host.published(generation);
      this.last = { state: result.snapshot && !result.skipped.length ? "complete" : "partial", turns: result.transcript.turns, generation };
      events.push({ type: checkpoint ? "resume_checkpoint" : "resume_saved", ...this.last, messages: messages.length, saved: result.saved, skipped: limitResumeNames(result.skipped),
        python: result.transcript.python, bytes: result.bytes, ms: Math.round(performance.now() - started) });
      if (result.pythonFailure !== undefined && HELD.test(result.pythonFailure)) { this.unsaved = true; this.paused = false; }
      if (result.pythonFailure !== undefined) events.push({ type: "resume_save_failed", reason: result.pythonFailure, transcriptSaved: true });
    } catch (error) {
      if (dirty) this.unsaved = true;
      const reason = error instanceof Error ? error.message : "Save failed.";
      outcome = runtime.usable && HELD.test(reason) ? "busy" : "failed";
      // Un changement arrivé depuis le début de la copie a rouvert la fenêtre : il mérite un nouvel essai.
      if (outcome === "failed" && (quiet || captured) && !(dirty !== undefined && this.changes)) {
        this.paused = true;
        this.changes = undefined;
      }
      if (!quiet) {
        this.last = { state: "failed", turns: this.version?.transcript.turns ?? 0 };
        events.push({ type: "resume_save_failed", ...this.last, reason });
      }
    }
    for (const event of events) {
      try { host.trace(event); } catch { /* La sauvegarde en arrière-plan ne dépend pas de ses observateurs. */ }
    }
    return outcome;
  }
}

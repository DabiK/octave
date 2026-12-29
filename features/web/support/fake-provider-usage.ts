// Fausse analytique du fournisseur : limites annoncées, point d'usage d'OpenCode Go et consommation, telles que le moteur
// les sert à la page. Les heures sont relatives à l'horloge réelle, car la page les compare à la sienne.
import type { ModelConsumption, ProviderLimits, ProviderQuota, ProviderUsage, QuotaWindow } from "../../../src/provider-usage.ts";
import type { OctaveWorld } from "./world.ts";

/** Ligne d'un tableau de fenêtres du scénario ; une cellule vide est un champ absent. */
export interface WindowRow { fenêtre: string; unité?: string; utilisé?: string; limite?: string; restant?: string; "remise à zéro dans"?: string; état?: string; âge?: string; minutes?: string; id?: string }
export interface ConsumptionRow { modèle: string; appels: string; entrée: string; sortie: string; "cache lu": string }
type Entry = ProviderUsage["providers"][number];

const UNITS: Record<string, QuotaWindow["unit"]> = { pourcent: "percent", requêtes: "requests", jetons: "tokens" };

/** « 2 h 04 », « 40 s », « 4 jours » en millisecondes, avec une marge pour que l'affichage arrondi tombe sur la valeur écrite. */
function delay(text: string): number {
  const hours = /^(\d+) h (\d+)$/.exec(text), seconds = /^(\d+) s$/.exec(text), days = /^(\d+) jours?$/.exec(text);
  if (hours) return (Number(hours[1]) * 60 + Number(hours[2])) * 60_000 + 30_000;
  if (seconds) return Number(seconds[1]) * 1000;
  if (days) return Number(days[1]) * 86_400_000 + 3_600_000;
  throw new Error(`Délai illisible : ${text}`);
}

const number = (text: string | undefined) => text ? Number(text.replace(",", ".")) : undefined;

function quotaWindow(row: WindowRow, index: number, unit: QuotaWindow["unit"]): QuotaWindow {
  const reset = row["remise à zéro dans"];
  // Aucune validation ici : une fenêtre mal formée part telle quelle, et la page doit l'écarter.
  return { id: row.id || `fenetre-${index}`, label: row.fenêtre, unit: row.unité ? UNITS[row.unité] ?? unit : unit,
    ...(row.minutes ? { windowMinutes: Number(row.minutes) } : {}),
    ...(number(row.utilisé) !== undefined ? { usedPercent: number(row.utilisé) } : {}),
    ...(number(row.limite) !== undefined ? { limit: number(row.limite) } : {}),
    ...(number(row.restant) !== undefined ? { remaining: number(row.restant) } : {}),
    ...(row.âge ? { observedAt: new Date(Date.now() - delay(row.âge)).toISOString() } : {}),
    ...(reset ? { resetsAt: new Date(Date.now() + delay(reset)).toISOString() } : {}),
    ...(row.état === "limite atteinte" ? { exhausted: true as const } : {}) };
}

const usages = new WeakMap<OctaveWorld, Map<string, Entry>>();

/** Entrée d'un fournisseur dans l'analytique servie ; la lecture est branchée sur le moteur au premier appel. */
function entry(world: OctaveWorld, id: string): Entry {
  let providers = usages.get(world);
  if (!providers) {
    const created = providers = new Map();
    usages.set(world, created);
    world.engine.hub.bindProviderUsage(() => ({ providers: [...created.values()] }));
  }
  let found = providers.get(id);
  if (!found) providers.set(id, found = { id, models: [] });
  return found;
}

/** Le moteur sert une analytique vide : aucune limite, aucune consommation. */
export function noUsage(world: OctaveWorld): void {
  if (!usages.has(world)) { usages.set(world, new Map()); world.engine.hub.bindProviderUsage(() => ({ providers: [] })); }
}

/** Limites lues dans les en-têtes d'une réponse reçue il y a `seconds` secondes. */
export function announceLimits(world: OctaveWorld, provider: string, seconds: number, rows: WindowRow[]): void {
  const limits: ProviderLimits = { at: new Date(Date.now() - seconds * 1000).toISOString(), status: 200,
    windows: rows.map((row, index) => quotaWindow(row, index, "tokens")), other: [] };
  entry(world, provider).limits = limits;
}

/** Fenêtres lues au point d'usage du fournisseur il y a `seconds` secondes ; sans fenêtre, `reason` dit pourquoi. */
export function readUsageEndpoint(world: OctaveWorld, provider: string, seconds: number, rows: WindowRow[], reason?: string): void {
  const quota: ProviderQuota = { source: "usage-endpoint", at: new Date(Date.now() - seconds * 1000).toISOString(),
    windows: rows.map((row, index) => quotaWindow(row, index, "percent")), ...(reason ? { reason } : {}) };
  entry(world, provider).quota = quota;
}

/** Consommation de la session par modèle, comptée par le moteur depuis son lancement. */
export function consumed(world: OctaveWorld, provider: string, rows: ConsumptionRow[]): void {
  entry(world, provider).models = rows.map((row): ModelConsumption => ({ model: row.modèle, calls: Number(row.appels), input: Number(row.entrée),
    output: Number(row.sortie), cacheRead: Number(row["cache lu"]), cacheWrite: 0 }));
}

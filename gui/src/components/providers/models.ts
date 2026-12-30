import type { ModelChoice, Settings } from "../../protocol/frames.ts";
import { isIncidental } from "../../store/reducer.ts";

/** Version lue dans un identifiant : 5.5 pour `claude-opus-5-5`, 4.1 pour `deepseek-v4.1-flash`. Une date n'en est pas une. */
function version(id: string): [number, number] {
  const found = /(\d+)(?:[.-](\d{1,2}))?(?!\d)/.exec(id.slice(id.indexOf("/") + 1));
  return found ? [Number(found[1]), Number(found[2] ?? 0)] : [-1, 0];
}

/**
 * Par fournisseur, dans l'ordre de `providers` : le modèle proposé, puis les autres par numéro de version décroissant.
 * Dans l'ordre du catalogue, d'anciens modèles passent devant. Chez OpenCode Go, qui réunit plusieurs marques, le numéro n'est qu'un repère.
 */
export function orderModels(models: readonly ModelChoice[], providers: readonly string[]): ModelChoice[] {
  const ranked = models.map(model => ({ model, place: providers.indexOf(model.provider), version: version(model.id) }));
  return ranked.sort((a, b) => a.place - b.place || Number(b.model.suggested ?? false) - Number(a.model.suggested ?? false)
    || b.version[0] - a.version[0] || b.version[1] - a.version[1]).map(item => item.model);
}

/**
 * Modèle proposé à la place d'un modèle de session sans accès : celui que suggère un fournisseur connecté, sinon son premier.
 * Quand le fournisseur est connecté mais refuse ses identifiants, ses autres modèles sont refusés aussi : ils ne sont pas proposés.
 * Un accès trouvé là par hasard (`isIncidental`) ne passe qu'à défaut d'un autre.
 */
export function fallbackModel(settings: Pick<Settings, "model" | "models" | "available"> & Partial<Pick<Settings, "providers">>): ModelChoice | undefined {
  const current = settings.models.find(model => model.id === settings.model);
  const refused = !settings.available && current?.connected ? current.provider : undefined;
  const models = settings.models.filter(model => model.connected && model.id !== settings.model && model.provider !== refused);
  const incidental = new Set(settings.providers?.filter(isIncidental).map(provider => provider.id));
  const chosen = models.filter(model => !incidental.has(model.provider)), offered = chosen.length ? chosen : models;
  return offered.find(model => model.suggested) ?? offered[0];
}

/** Modèles utilisables maintenant : ceux des fournisseurs connectés, le modèle courant toujours présent. */
export function usableModels(settings: Pick<Settings, "model" | "models">): ModelChoice[] {
  const models = settings.models.filter(model => model.connected);
  if (!models.some(model => model.id === settings.model)) {
    const current = settings.models.find(model => model.id === settings.model);
    if (current) models.unshift(current);
  }
  return models;
}

const compact = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/**
 * Chaque mot cherché se trouve dans l'identifiant, le nom ou le fournisseur du modèle. Les séparateurs ne comptent pas :
 * « gpt5.5 » trouve `gpt-5.5`, et « opus 5.6 » trouve `claude-opus-5-6`.
 */
export function matchesModel(model: ModelChoice, provider: string, query: string): boolean {
  const fields = [model.id.slice(model.id.indexOf("/") + 1), model.name, model.provider, provider].map(compact);
  return query.split(/\s+/).map(compact).every(word => fields.some(field => field.includes(word)));
}

export interface ModelSection { id: string; title: string; models: ModelChoice[] }

/** Liste du choix du modèle : les favoris, puis les autres modèles par fournisseur. Un groupe vide est omis. */
export function modelSections(settings: Pick<Settings, "model" | "models" | "providers">, favorites: readonly string[], query: string): ModelSection[] {
  const names = new Map(settings.providers.map(provider => [provider.id, provider.name]));
  const found = orderModels(usableModels(settings), [...names.keys()]).filter(model => matchesModel(model, names.get(model.provider) ?? "", query));
  const others = found.filter(model => !favorites.includes(model.id));
  return [
    { id: "favorites", title: "Favorites", models: favorites.flatMap(id => found.find(model => model.id === id) ?? []) },
    ...settings.providers.map(({ id, name }) => ({ id, title: name, models: others.filter(model => model.provider === id) })),
  ].filter(section => section.models.length > 0);
}

import type { ModelChoice, Settings } from "../../protocol/frames.ts";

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
 */
export function fallbackModel(settings: Pick<Settings, "model" | "models" | "available">): ModelChoice | undefined {
  const current = settings.models.find(model => model.id === settings.model);
  const refused = !settings.available && current?.connected ? current.provider : undefined;
  const models = settings.models.filter(model => model.connected && model.id !== settings.model && model.provider !== refused);
  return models.find(model => model.suggested) ?? models[0];
}

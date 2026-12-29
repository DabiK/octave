import type { EngineClient } from "../../protocol/client.ts";
import type { Settings } from "../../protocol/frames.ts";
import { ModelPicker } from "../providers/ModelPicker.tsx";
import { EFFORT_CHOICES, EffortSelect, effortLabel } from "../providers/Providers.tsx";

export const shortModel = (model: string) => model.slice(model.indexOf("/") + 1);

/** Modèle et effort d'un bot, à sa création comme dans ses réglages. Un choix vide suit les réglages d'Octave. */
export function BotModel({ id, settings, client, defaults, model, effort, disabled, onModel, onEffort }: {
  id: string; settings?: Settings; client: EngineClient; defaults?: { model: string; effort: string }; model: string; effort: string; disabled?: boolean;
  onModel(model: string): unknown; onEffort(effort: string): unknown;
}) {
  // Sans moteur joint, la liste des modèles n'existe pas : dire au moins celui qui sert.
  if (!settings) return <span class="meta">{model ? shortModel(model) : defaults ? `Default · ${shortModel(defaults.model)}` : "Default model"}</span>;
  return <>
    <ModelPicker id={`${id}-model`} label="Model" value={model} settings={settings} client={client} disabled={disabled} onChange={onModel} empty={defaults ? `Default · ${shortModel(defaults.model)}` : "Default model"} />
    <label class="sr-only" for={`${id}-effort`}>Effort</label>
    <EffortSelect id={`${id}-effort`} value={effort} levels={EFFORT_CHOICES} disabled={disabled} onChange={onEffort} empty={defaults ? `Default · ${effortLabel[defaults.effort] ?? defaults.effort}` : "Default effort"} />
  </>;
}

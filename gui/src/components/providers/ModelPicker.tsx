import { useEffect, useId, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { EngineClient } from "../../protocol/client.ts";
import type { Settings } from "../../protocol/frames.ts";
import { useChoice } from "../../hooks/use-choice.ts";
import { useRequest } from "../../hooks/use-request.ts";
import { Check, Search, Star } from "../content/icons.tsx";
import { modelSections } from "./models.ts";

const shortId = (model: string) => model.slice(model.indexOf("/") + 1);

/**
 * Favoris tels que la page les montre : ceux du moteur, corrigés des gestes qu'il n'a pas encore confirmés.
 * `list` est absent avec un moteur qui ne garde pas de favoris.
 */
function useFavorites(settings: Settings, client: EngineClient) {
  const request = useRequest(client);
  const { wanted, choose } = useChoice<Record<string, boolean>>(async change => {
    for (const [model, favorite] of Object.entries(change)) if (!await request.run({ type: "set_favorite", model, favorite })) return;
  });
  const saved = settings.favoriteModels;
  const added = Object.keys(wanted).filter(id => wanted[id] && !saved?.includes(id));
  return { list: saved && [...saved.filter(id => wanted[id] !== false), ...added], error: request.error, clearError: request.clear,
    toggle: (model: string, favorite: boolean) => { void choose({ [model]: favorite }); } };
}

/** Bouton qui montre le modèle choisi et ouvre la popup des modèles. `empty` : première ligne qui ne choisit aucun modèle. */
export function ModelPicker({ id, label, value, settings, client, disabled, empty, onOpen, onChange }: {
  id: string; label: string; value: string; settings: Settings; client: EngineClient; disabled?: boolean; empty?: string;
  onOpen?(): void; onChange(model: string): unknown;
}) {
  const popup = useRef<HTMLDivElement>(null), popupId = useId();
  const [open, setOpen] = useState(false);
  const favorites = useFavorites(settings, client);
  // Montré dès le clic : le moteur vérifie l'accès au modèle avant de publier son changement.
  const { wanted, choose } = useChoice<{ model: string }>(async change => { await onChange(change.model); });
  const shown = wanted.model ?? value;
  const text = shown ? shortId(shown) : empty ?? "";
  useEffect(() => { if (disabled) popup.current?.hidePopover(); }, [disabled]);
  const pick = (model: string) => {
    popup.current?.hidePopover();
    if (model !== value) void choose({ model });
  };
  const anchor = `--${id}`;
  return (
    <>
      <button type="button" id={id} class="chip select model-button" popoverTarget={popupId} aria-haspopup="dialog" aria-expanded={open}
        aria-label={`${label}: ${text}`} title={shown || undefined} disabled={disabled} style={{ anchorName: anchor }}>{text}</button>
      {/* `popover` : le navigateur ferme la popup sur Échap ou un clic ailleurs, et rend le focus au bouton. */}
      <div ref={popup} id={popupId} popover="auto" class="model-popup" role="dialog" aria-label={label} style={{ positionAnchor: anchor }}
        onBeforeToggle={event => { if (event.newState === "open") { favorites.clearError(); setOpen(true); onOpen?.(); } }}
        // Vidée une fois fermée : le navigateur ne rend le focus au bouton que s'il est encore dans la popup.
        onToggle={event => { if (event.newState === "closed") setOpen(false); }}
        // Échap ne ferme que la popup, pas les panneaux qui l'écoutent sur la page.
        onKeyDown={event => { if (event.key === "Escape") event.stopPropagation(); }}>
        {open && <ModelList settings={settings} value={shown} empty={empty} favorites={favorites} onPick={pick} />}
      </div>
    </>
  );
}

function ModelList({ settings, value, empty, favorites, onPick }: {
  settings: Settings; value: string; empty?: string; favorites: ReturnType<typeof useFavorites>; onPick(model: string): void;
}) {
  const [query, setQuery] = useState("");
  const root = useRef<HTMLDivElement>(null), input = useRef<HTMLInputElement>(null);
  // Sans lettre ni chiffre, la recherche ne réduit rien : Entrée ne doit pas choisir le premier modèle venu.
  const searching = /[\p{L}\p{N}]/u.test(query);
  const sections = modelSections(settings, favorites.list ?? [], query), count = sections.reduce((total, section) => total + section.models.length, 0);
  const first = searching ? sections[0]?.models[0]?.id : undefined;
  const providerName = (id: string) => settings.providers.find(provider => provider.id === id)?.name ?? id;
  useEffect(() => input.current?.focus(), []);
  // Un favori change de groupe : sa ligne est recréée ailleurs, et son étoile reprend le focus sans faire défiler la liste.
  const starred = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (starred.current && document.activeElement === document.body)
      root.current?.querySelector<HTMLElement>(`[data-star="${CSS.escape(starred.current)}"]`)?.focus({ preventScroll: true });
  });
  /** Flèches : d'une ligne à l'autre dans la même colonne, et de la première ligne à la recherche. */
  const move = (event: KeyboardEvent) => {
    const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (!step || event.isComposing) return;
    event.preventDefault();
    const active = document.activeElement, column = active?.classList.contains("model-star") ? ".model-star" : ".model-pick";
    const rows = [...root.current!.querySelectorAll<HTMLElement>(column)], next = rows.indexOf(active as HTMLElement) + step;
    if (next < 0) input.current?.focus(); else rows[next]?.focus();
  };
  return (
    // Focalisable : un clic entre deux lignes garde le clavier dans la popup.
    <div class="model-list" ref={root} tabIndex={-1} onKeyDown={move}>
      <div class="model-search">
        <Search />
        <input ref={input} type="search" aria-label="Search models" placeholder="Search models or providers" value={query} autocomplete="off" spellcheck={false}
          onInput={event => setQuery(event.currentTarget.value)}
          onKeyDown={event => {
            if (event.key !== "Enter" || event.isComposing) return;
            // À l'accueil, la popup est dans le formulaire de la nouvelle session : Entrée ne doit pas l'envoyer.
            event.preventDefault();
            if (first) onPick(first);
          }} />
      </div>
      <p class="sr-only" role="status">{searching ? `${count} ${count === 1 ? "model" : "models"}` : ""}</p>
      {favorites.error && <p class="model-error bad-text" role="alert">{favorites.error}</p>}
      <div class="model-scroll">
        {empty !== undefined && !searching && (
          <button type="button" class="model-pick model-default" aria-current={value === "" ? "true" : undefined} onClick={() => onPick("")}>
            <span class="model-name">{empty}</span>{value === "" && <Check />}
          </button>
        )}
        {sections.map(section => (
          <div key={section.id} role="group" aria-label={section.title}>
            <div class="model-group">{section.title}</div>
            <ul>
              {section.models.map(model => {
                const name = model.name || shortId(model.id), provider = providerName(model.provider), favorite = section.id === "favorites";
                return (
                  <li key={model.id} class={`model-row ${model.id === first ? "on" : ""}`}>
                    <button type="button" class="model-pick" aria-current={model.id === value ? "true" : undefined} onClick={() => onPick(model.id)}>
                      <span class="model-name">{name}</span>
                      <span class="model-id">{shortId(model.id)}</span>
                      {favorite && <span class="model-provider">{provider}</span>}
                      {model.id === value && <Check />}
                    </button>
                    {favorites.list && (
                      <button type="button" class="model-star" data-star={model.id} aria-pressed={favorite} aria-label={`Favorite: ${name} (${provider})`}
                        title={favorite ? "Remove from favorites" : "Add to favorites"}
                        onClick={() => { starred.current = model.id; favorites.toggle(model.id, !favorite); }}><Star /></button>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
        {count === 0 && <p class="model-none sub">No matching models.</p>}
      </div>
    </div>
  );
}

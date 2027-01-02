import type { ComponentChildren } from "preact";
import { gmailLogo, type Logo } from "../../../../src/connectors/logos.ts";
import { discover, knownItem } from "../../../../src/plugins/catalog.ts";
import contextIcon from "../../assets/context7.svg";
import type { Plugin } from "../../protocol/bots.ts";

/** Dessins originaux, quand l'éditeur n'a pas de logo repris ici. */
const drawn: Record<string, ComponentChildren> = {
  playwright: <path d="M20 10V5H4v13h7M4 9h16m-7 3 7 3-3 1.2-1.2 2.8z" />,
  exa: <path d="M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14Zm0 0c3 4 3 10 0 14-3-4-3-10 0-14ZM4 11h14m-2 5 4 4" />,
  notes: <path d="M6 3h8l5 5v13H6zm8 0v5h5M9 13h7m-7 4h5" />,
};
export type Marked = { id: string; logo?: Logo; /** Service de Google : ce que son accès permet. */ google?: string };

/** Logo décoratif : le nom est toujours écrit à côté. Un serveur inconnu montre son initiale. */
export function PluginMark({ name, item }: { name: string; item?: Marked }) {
  const { id = "", logo } = item ?? {};
  return <span class="plugin-mark" aria-hidden="true">
    {id === "context7" ? <img width="24" height="24" alt="" src={contextIcon} />
      : logo ? <svg width="22" height="22" viewBox="0 0 24 24">{logo.map(({ color, path }) => <path key={path} d={path} style={{ fill: color === "currentColor" ? color : `color-mix(in oklab, ${color} 72%, var(--text))` }} />)}</svg>
      : drawn[id] ? <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">{drawn[id]}</svg>
      : name.replace(/^(?:[^\p{L}\p{N}]|(?:mcp|api|www)\.)+/u, "").slice(0, 1).toUpperCase()}
  </span>;
}

/** La fiche du catalogue d'un plugin installé, d'après ce qu'il joint ou lance, jamais d'après son nom. */
export function markOf({ id, mcp, publicPreset }: Plugin): Marked | undefined {
  if (mcp && !publicPreset) return knownItem(mcp);
  return id === "gmail" ? { id, logo: gmailLogo } : discover.find(item => item.id === id) ?? { id };
}

import type { BotConnector } from "../../protocol/bots.ts";

/** Logo décoratif : le nom du canal est toujours écrit à côté. Le service fournit les tracés ; sans eux, l'initiale. */
export const ChannelLogo = ({ channel: { label, logo } }: { channel: Pick<BotConnector, "label" | "logo"> }) => (
  <span class="provider-logo channel-logo" aria-hidden="true">
    {logo?.length ? <svg width="20" height="20" viewBox="0 0 24 24">{logo.map(({ color, path }) => <path key={path} fill={color} d={path} />)}</svg> : label.slice(0, 1)}
  </span>
);

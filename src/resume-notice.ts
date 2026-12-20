import type { AgentMessage } from "@earendil-works/pi-agent-core";

/** L'avis de reprise est le premier bloc texte du message utilisateur, jusqu'au premier message complet du modèle. */
export const RESUME_NOTICE_PREFIX = "[Session resumed:";
const legacyPrefix = "[Reprise de session :";

/** Contenu tapé par l'utilisateur, sans l'avis de reprise que l'hôte y a rattaché. */
export function withoutResumeNotice<T extends AgentMessage["content"]>(content: T): T {
  if (Array.isArray(content) && content.length > 1 && content[0]?.type === "text"
    && (content[0].text.startsWith(RESUME_NOTICE_PREFIX) || content[0].text.startsWith(legacyPrefix))
    && content[0].text.endsWith("]\n\n")) return content.slice(1) as T;
  return content;
}

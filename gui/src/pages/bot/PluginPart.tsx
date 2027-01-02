import type { ComponentChildren } from "preact";

/** Une question à laquelle répond la fiche, et sa réponse à côté ; dessous, sur un petit écran. */
export const Part = ({ title, children }: { title: string; children: ComponentChildren }) => <div class="plugin-part"><h4>{title}</h4><div>{children}</div></div>;

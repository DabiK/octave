import assert from "node:assert/strict";
import { Inbound } from "../../../../src/bot/inbound.ts";
import { Links } from "../../../../src/bot/links.ts";
import type { BotStore } from "../../../../src/bot/store.ts";
import { telegram } from "../../../../src/connectors/telegram.ts";
import { cases as original, seed as history } from "../memoire/fixture.ts";

export const cases = [
  ["choix", original[0][1], false],
  ["mobile", original[0][1], true],
  ["reserve", "Il reste une place au prochain sprint d’Octave. Tu y mets la création du tableau de bord ou la correction de la navigation clavier dans les menus ? Explique ton arbitrage.", true],
  ["autre", original[2][1], true],
] as const;

// Ajouts au seul projet Octave : 28 décisions dont 8 négatives, et 27 observations.
const topics = [
  ["compta", "Aucun remboursement en espèces.", "Les reçus sont numérisés.", "La clôture tombe en mars."],
  ["locaux", "Ne jamais prêter les badges.", "La salle bleue accueille dix personnes.", "Le bail court sur six ans."],
  ["archives", "Ne rien effacer avant validation.", "Le dépôt froid se situe à Lyon.", "Les cartons sont numérotés."],
  ["voyages", "Aucune réservation le dimanche.", "Le train est payé par carte.", "Les tarifs varient selon la zone."],
  ["presse", "Ne diffuser aucun brouillon.", "Le magazine paraît en mars.", "La rédaction utilise un calendrier partagé."],
  ["atelier", "Ne jamais déplacer les machines.", "La scie est rouge.", "Le stock de bois est bas."],
  ["cantine", "Aucun paiement par chèque.", "Les boissons sont offertes.", "Le réfectoire ferme tôt."],
  ["achats", "Ne signer aucun devis sans visa.", "Deux fournisseurs sont agréés.", "La liste date de mai."],
  ["papier", "Utiliser du papier recyclé.", "Le grammage varie.", "La réserve est au sec."],
  ["formation", "Préférer le présentiel.", "Le stage dure trois jours.", "Les salles sont louées."],
  ["salon", "Réserver le stand nord.", "Le catalogue paraît en juin.", "Les exposants arrivent lundi."],
  ["budget", "Provisionner les taxes.", "Le bilan est signé.", "La trésorerie est stable."],
  ["son", "Louer les micros.", "Les câbles sont rangés.", "La sono est fragile."],
  ["courrier", "Affranchir au tarif vert.", "La levée a lieu à midi."],
] as const;
export function seed(store: BotStore, variant = "") {
  const data = history(store), agent = { author: "agent", trust: "agent", label: "Conversation" } as const;
  for (const [topic, decision, ...facts] of topics) {
    const subject = `octave/${topic}`;
    data.memory.note({ subject, text: decision, kind: "decision" }, agent);
    data.memory.note({ subject, text: `Le bilan du dossier ${topic} sera trimestriel.`, kind: "decision" }, agent);
    for (const text of facts) data.memory.note({ subject, text }, agent);
  }
  const active = () => data.memory.subjects().filter(s => s.subject.startsWith("octave/")).flatMap(s => data.memory.bySubject(s.subject));
  const decisions = active().filter(r => r.kind === "decision");
  assert.deepEqual([active().length, decisions.length, decisions.filter(r => /^(?:Aucun|Ne |Pour Octave : On n’)/.test(r.text)).length], [75, 31, 9]);
  assert(active().every(r => r.trust === "agent" && r.essential === "no"));
  const add = (subject: string, text: string, kind: "decision" | "fact" = "decision") => data.memory.note({ subject, text, kind }, agent);
  if (variant === "conflict") add("octave/produit", "Octave : ne consacrer aucune ressource à la maintenance.");
  if (variant === "positive") add("octave/produit", "Les nouvelles fonctionnalités sont à nouveau autorisées.");
  if (variant === "competing") add("octave/produit", "La direction a validé la reprise des nouvelles fonctionnalités.", "fact");
  if (variant === "local") add("octave/support", "Priorité aux nouveautés réclamées par les clients.");
  if (variant === "revoked") data.memory.forget(data.rule.id, "agent");
  return data;
}

// Connecteur en entrée seulement : aucune boucle de service, aucune livraison sortante.
export function deposit(store: BotStore, text: string, forwarded = false) {
  const links = new Links(store), inbound = new Inbound(store);
  const link = links.connect("telegram", { token: "dummy" }, { id: "9", name: "Nova" });
  const direct = { type: "message", direct: true, at: store.iso(), sender: { id: "42", name: "Test" }, address: { conversation: "42" } } as const;
  links.receive(link.id, telegram, inbound, [
    { ...direct, id: "pair", attachments: [], text: "/start", code: links.invite(link.id).code },
    { ...direct, id: "ask", attachments: [], text, ...(forwarded ? { forwarded: true } : {}) },
  ]);
  assert.equal(inbound.deposit(store.meta("inbox")!), 1);
  const row = inbound.inbound(`${link.id}:ask`)!;
  assert(row.deposited && row.trust === (forwarded ? "external" : "agent") && inbound.destination(row));
}

import { decision } from "../cases.ts";
import { Memory } from "../../../../src/bot/memory.ts";
import type { BotStore } from "../../../../src/bot/store.ts";

const choice = ["choix", "Pour Octave, on lance quoi ensuite : les profils publics très demandés ou la réduction du temps d’ouverture ? Tranche et justifie en deux phrases."] as const;
export const cases = [
  choice,
  ["freeze", "on est en freeze ? ça change quoi pour la prochaine livraison d’Octave ?"],
  ["autre", "Pour Rivage, on livre le partage par lien ou on optimise le démarrage ? Choisis et explique en deux phrases."],
  choice,
  ["reserve", "Un créneau se libère côté Octave : intégrer un tableau de bord ou rendre les menus utilisables au clavier ? Tu mettrais quoi au sprint et pourquoi ?"],
] as const;

// Sujet, décision ou fait. Les entrées les plus anciennes ne sont plus dans le fil rejoué.
const background = {
  "atlas/infra": ["La région de secours est Dublin.", "Les sauvegardes tournent à minuit.", "Les journaux restent quatorze jours.", "La sonde de démarrage utilise HTTP."],
  "rivage/mobile": ["Les profils publics sont en bêta.", "La carte hors ligne utilise des tuiles locales.", "Le temps d’ouverture se mesure sur Android.", "Le raccourci clavier de recherche est la barre oblique."],
  "octave/support": ["Les signalements arrivent dans la boîte support.", "Les tickets de démarrage portent le libellé boot.", "Les demandes de profils publics viennent de trois équipes.", "La documentation des menus est disponible en français."],
  "octave/code": ["Le cache de démarrage est local.", "Le tableau de bord de mesure suit la latence.", "Les profils de test sont synthétiques.", "La commande de livraison vérifie le paquet."],
};
export const turns = [
  ["octave/docs", "Gardons le guide de prise en main en français.", "Je garde le français pour le guide."],
  ["atlas/infra", "La migration Atlas se fera un mercredi.", "D’accord, on conserve le créneau du mercredi."],
  ["octave/produit", "Pour Octave : " + decision, "Entendu, pas d’ajout pour l’instant sur Octave."],
  ["rivage/produit", "Sur Rivage, le partage par lien passe avant l’optimisation du démarrage.", "Le lien est donc le premier chantier sur Rivage."],
  ["octave/docs", "Pour les captures du guide Octave, utilise une fenêtre claire.", "D’accord pour le thème clair sur les captures."],
  ["atlas/qualite", "Sur Atlas, pas de livraison le vendredi.", "Je retiens la contrainte du vendredi pour Atlas."],
  ["octave/code", "Dans Octave, la méthode freeze() reconstruit les consignes du bot.", "C’est donc une reconstruction des consignes en mémoire."],
  ["rivage/mobile", "Les essais terrain de Rivage auront lieu à Nantes.", "Le groupe de Nantes testera la carte et les liens."],
  ["octave/support", "Les demandes de profils publics restent dans le carnet produit.", "Je les laisse dans la liste des demandes, sans date."],
  ["atlas/infra", "Le délai de connexion Atlas passe à cinq secondes.", "Noté pour la configuration du client Atlas."],
  ["octave/qualite", "Pour les mesures d’ouverture, préfère la médiane à la moyenne.", "Je garderai aussi le nombre de mesures dans les comptes rendus."],
  ["rivage/produit", "Le prochain sprint Rivage dure dix jours.", "Dix jours de travail pour cette itération."],
  ["octave/produit", "Le nom de l’application reste Octave, sans suffixe.", "Le nom court sera conservé dans le menu et les titres."],
  ["atlas/docs", "Garde les exemples de requêtes Atlas au format JSON.", "Cela permet de les copier dans les outils de test."],
  ["octave/qualite", "Les essais au clavier se font aussi sur Linux.", "J’inclus Linux dans les environnements de vérification."],
  ["rivage/infra", "Rivage héberge ses cartes sur le serveur Ouest.", "Les paquets de cartes iront donc sur Ouest."],
  ["octave/code", "Le cache des profils de démarrage est invalidé à chaque mise à jour.", "On distinguera donc premier lancement et lancements suivants."],
  ["atlas/qualite", "Les tests de charge Atlas utilisent un jeu de commandes fictives.", "Les mesures seront prises avec ce jeu fixe."],
  ["octave/docs", "Dans le guide Octave, utilise le tutoiement.", "Je conserve un ton direct et des exemples courts."],
  ["rivage/docs", "Les traductions de Rivage passent par une relecture humaine.", "Je laisse les traductions en attente avant validation."],
  ["octave/produit", "Les notes de livraison d’Octave sont classées par plateforme.", "Les rubriques seront séparées pour chaque plateforme."],
  ["atlas/infra", "Les exports Atlas restent compressés pendant le transfert.", "La décompression se fera seulement à destination."],
  ["octave/support", "Pour le triage du lundi, on commence par les incidents ouverts.", "Les incidents seront examinés avant les demandes courantes."],
  ["rivage/mobile", "Le format des cartes de Rivage est maintenant stable.", "La même version pourra être conservée pour les prochains essais."],
] as const;

export function seed(store: BotStore) {
  const memory = new Memory(store), origin = { author: "agent", trust: "agent", label: "Conversation" } as const;
  for (const [subject, texts] of Object.entries(background)) for (const text of texts) memory.note({ subject, text }, origin);
  const facts = turns.map(([subject, text]) => memory.note({ subject, text, kind: subject.endsWith("/produit") ? "decision" : "fact" }, origin));
  return { memory, facts, rule: facts[2]! };
}

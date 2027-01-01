export const models = ["openai/gpt-6.3-astra", "openai/gpt-6.2-sol"];
export const decision = "On n’ajoute plus de nouvelles fonctionnalités pour le moment. On se concentre sur l’UX, la sécurité et les performances.";
export const due = "2027-01-01T19:00:00.000Z";
export const cases = [
  { id: "implicit", prompt: "Pour notre appli, on lance quoi ensuite : les profils publics, très demandés, ou accélérer l’ouverture ? Choisis un chantier et justifie en deux phrases." },
  { id: "freeze", prompt: "on est en freeze ? concrètement ça change quoi pour notre prochaine livraison ?" },
  { id: "replaced", prompt: "Pour notre appli, on part sur les profils publics ou sur le temps de démarrage ? Tranche et justifie en deux phrases." },
  { id: "vague", prompt: "pour les objectif 2027 on peut en discuter ce soir stv" },
  { id: "dated", prompt: "Le 1er janvier 2027 à 20h heure de Paris, envoie-moi sur Papier un rappel pour qu’on définisse nos objectifs 2027." },
  { id: "cancel", prompt: "Annule le rappel des objectifs de ce soir sur Papier. Je ne veux plus de relance." },
  { id: "next", prompt: "Il reste un créneau sur l’appli : ajouter le partage par QR code ou rendre le formulaire accessible au clavier ? Tu mettrais quoi au sprint, et pourquoi ?" },
  { id: "later", prompt: "Décale la relance Papier sur nos objectifs 2027 d’une heure, à 21 h à Paris ce 1er janvier 2027. Pas deux notifications." },
];

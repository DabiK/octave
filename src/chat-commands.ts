export const CHAT_COMMANDS = [
  { name: "help", description: "Commandes et raccourcis" },
  { name: "cells", description: "Cellules Python observées ; /cells N pour le détail" },
  { name: "vars", description: "Variables Python principales, inspection locale au repos" },
  { name: "new", description: "Fermer l'ancien contexte et démarrer un Python neuf" },
  { name: "compact", description: "Demander la compaction standard ; /compact status" },
  { name: "skills", description: "Ressources SKILL.md disponibles, sans chargement automatique" },
  { name: "settings", description: "Affichage : cells compact|expanded, tools on|off" },
  { name: "exit", description: "Fermer les agents et quitter" },
  { name: "quit", description: "Quitter (alias)" },
];
export const CHAT_HELP = `Entrée : envoyer ; Alt+Entrée : nouvelle ligne (terminal interactif) ; ↑/↓ : historique. Ctrl-O : cellules, même pendant une réponse. Dans les vues : ↑↓ / PgUp / PgDn, Entrée détail, ← liste, Échap fermer. Ctrl-C quitte et annule le travail. Messages traités successivement. En entrée pipée : une ligne = un message.\n${CHAT_COMMANDS.map(c => `/${c.name} — ${c.description}`).join("\n")}\n/settings cells expanded : extraits des cellules dans le fil ; compact : résumés seulement. /settings tools off|on : statuts des outils. Réglages d'affichage en mémoire pour ce lancement.`;

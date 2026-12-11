export const CHAT_COMMANDS = [
  { name: "help", description: "Commandes et raccourcis" },
  { name: "login", description: "Connecter ChatGPT : /login [openai|openai-codex]" },
  { name: "model", description: "Choisir un modèle avec ↑↓ et Entrée ou /model provider/modèle" },
  { name: "effort", description: "Raisonnement : /effort off|minimal|low|medium|high|xhigh|max" },
  { name: "cells", description: "Cellules Python observées ; /cells N pour le détail" },
  { name: "vars", description: "Variables de l'agent sélectionné au repos ; /vars nom filtre" },
  { name: "chat", description: "Fermer l'inspecteur et retrouver la saisie" },
  { name: "agents", description: "Naviguer dans l'arbre d'agents" },
  { name: "agent", description: "Ouvrir un agent par son nom ou son ID" },
  { name: "copy", description: "Copier le canal de la cellule sélectionnée (macOS)" },
  { name: "new", description: "Fermer l'ancien contexte et démarrer un Python neuf" },
  { name: "compact", description: "Demander la compaction standard ; /compact status" },
  { name: "skills", description: "Catalogue des skills accessibles à l’agent" },
  { name: "settings", description: "Affichage : cells compact|expanded, tools on|off" },
  { name: "exit", description: "Fermer les agents et quitter" },
  { name: "quit", description: "Quitter (alias)" },
];
export const CHAT_HELP = `Entrée : envoyer au Principal ; Alt+Entrée : nouvelle ligne. ↓ depuis la dernière ligne rejoint les onglets d’agents ; ←→ change d’agent ; ↑ revient à la saisie. Le clic sélectionne un agent ou déplie une cellule ; Ctrl+T déplie aussi. Tab rejoint l’inspecteur, ↑↓ choisit la cellule, ←→ son canal, PgUp/PgDn défile. Échap ou /chat ferme l’inspecteur sans perdre le brouillon. Ctrl-O ouvre /cells pendant une réponse. /vars inspecte localement un kernel au repos, sans appel modèle. Les workers fermés restent consultables comme copies ; leur kernel n’est plus inspectable. Ctrl-C quitte et annule le travail. Messages traités successivement. En entrée pipée : une ligne = un message.\n${CHAT_COMMANDS.map(c => `/${c.name} — ${c.description}`).join("\n")}\n/settings cells expanded ouvre les cellules ; compact revient au fil. /settings tools off|on règle les statuts des outils. Réglages en mémoire pour ce lancement.`;

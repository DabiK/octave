# language: fr
Fonctionnalité: Une vraie session d'équipe enregistrée (lot D5)
  Une tâche réelle sur gpt-6.2-sol, avec deux workers, un message de l'un à l'autre, un espace partagé,
  un repère et un fork, lancée depuis un worktree propre à origin/main. Son journal sert de référence à la ville.

  Scénario: la vraie session d'équipe est journalisée en entier
    Étant donné le journal de la session e9a22442 (tests/fixtures/e9a22442.events.jsonl.gz)
    Alors il contient deux spawns et un fork né du repère apres-equipe, chacun avec ses droits sur l'espace suivi
    Et chaque dépôt partagé porte sa cellule et la taille de chaque espace, sans valeur
    Et le message de sender à reader est journalisé à l'envoi puis à la livraison, sous le même numéro
    Et chaque réponse du modèle porte son usage et son coût
    Et chaque worker laisse la liste de ses variables à sa fin

  Scénario: la session d'équipe s'ouvre dans la ville
    Étant donné le journal de la session e9a22442
    Quand l'adaptateur le transforme
    Alors la ville compte quatre agents, dont le fork verif basé sur le repère apres-equipe
    Et chaque agent a un coût estimé par Pi et un nombre d'appels
    Et le repère et les six dépôts partagés y figurent

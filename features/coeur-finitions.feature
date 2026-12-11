# language: fr
Fonctionnalité: Finitions du cœur de session (lots C3, C4, C5 et C6)
  Le chat signale un accès invalide avant le premier message, nomme ses workers lisiblement,
  montre son journal et l'activité réelle, et sa documentation décrit le code.

  Scénario: une clé expirée est signalée avant le premier message
    Étant donné un fournisseur dont la vérification d'accès répond 401
    Quand le chat démarre dans le terminal
    Alors l'état du principal n'est pas « Prêt » et une note dit que l'accès est refusé, avec l'action /login ou la clé à corriger
    Et aucun appel d'inférence n'est parti

  Scénario: un accès valide affiche Prêt sans appel d'inférence
    Étant donné un fournisseur dont la vérification d'accès répond 200
    Quand le chat démarre dans le terminal
    Alors l'état du principal est « Prêt »
    Et aucun appel d'inférence n'est parti

  Scénario: un worker sans nom prend un nom tiré de sa mission
    Quand le principal lance un worker sans name avec l'objectif « Vérifier les index de la base users »
    Alors le worker s'appelle d'après sa mission, en minuscules ASCII avec tirets, 24 caractères au plus
    Et aucun nom de worker ne commence par « worker- » suivi d'un identifiant aléatoire

  Scénario: deux missions semblables donnent deux noms distincts
    Quand le principal lance deux workers sans name avec le même objectif
    Alors leurs noms diffèrent par un suffixe numérique

  Scénario: la ligne du journal est visible sans --debug
    Quand le chat démarre avec un journal de session
    Alors une note « [journal] » donne l'identifiant et le dossier de la session, sans l'option --debug

  Scénario: le minuteur du tour ne repart pas à chaque changement d'état
    Étant donné un tour qui passe par plusieurs états (appel modèle, cellule Python, attente)
    Alors le temps affiché pour le tour compte depuis le début du tour

  Scénario: le dernier signal de vie est affiché pendant un tour
    Étant donné un tour sans nouvel événement depuis plus de 10 secondes
    Alors l'en-tête indique depuis combien de temps aucun événement n'est arrivé

  Scénario: le libellé d'une cellule est tiré de son code
    Quand une cellule commence par un commentaire ou une instruction
    Alors son libellé dans le terminal reprend ce commentaire ou cette première instruction, tronqué proprement

  Scénario: le titre du terminal est Octave
    Alors l'en-tête du chat affiche « OCTAVE » et plus « HARNESS »

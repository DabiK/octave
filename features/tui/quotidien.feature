# language: fr
Fonctionnalité: Suivre une mission longue en terminal

  Scénario: le retour au direct préserve le brouillon pendant une réponse
    Étant donné un fil remonté dans l’historique
    Quand une réponse arrive et que je presse Ctrl+L
    Alors le dernier message et mon brouillon sont visibles

  Scénario: l’aide défile au clavier sans déplacer le fil
    Étant donné une saisie en cours
    Quand j’ouvre l’aide avec F1 puis utilise Page suivante
    Alors l’aide défile et Échap retrouve le message en préparation

  Scénario: la flèche bas restaure le brouillon après un rappel
    Étant donné un message envoyé et une nouvelle saisie
    Quand je remonte puis redescends dans l’historique de saisie
    Alors je retrouve mon brouillon sans changer d’agent

  Scénario: le principal voit les actions et la fin des workers
    Étant donné une mission qui exécute du Python et délègue une tâche
    Quand la cellule et le worker terminent
    Alors le fil du principal montre la sortie de la cellule et l’issue du worker sans répéter les statuts
    Et Ctrl+O ouvre la dernière cellule sur son erreur le cas échéant

  Scénario: le principal qui a répondu annonce qu'il attend ses workers
    Étant donné un principal qui a lancé un worker
    Quand il répond pendant que le worker travaille
    Alors l'activité affiche « Waiting for » et le nom du worker au lieu de « Responding »
    Et l'activité revient à « Thinking » quand le worker a fini et que le principal reprend

  Scénario: le fil affiche les sorties et la valeur de la cellule sans ouvrir le panneau
    Quand une cellule écrit sur stdout et stderr puis renvoie une valeur
    Alors je vois les trois sous le libellé de la cellule
    Et Ctrl+T déplie le code et Ctrl+O ouvre la valeur sans effacer ma saisie

  Scénario: une sortie longue se consulte depuis son aperçu sans déplacer la saisie
    Étant donné une cellule qui imprime de nombreuses lignes puis une cellule silencieuse
    Alors le fil montre trois lignes de sortie et un lien vers la première cellule
    Quand je consulte le détail puis reviens au fil
    Alors mon brouillon est intact et la cellule reste repliée

  Scénario: une exception reste lisible après une sortie tronquée
    Quand une cellule échoue après une longue sortie
    Alors le fil indique le type et le message de l’exception ainsi que la troncature
    Et Ctrl+O ouvre la trace de cette erreur

  Scénario: le bilan distingue les entrées totales du cache et cumule les tours de la session
    Étant donné un tour avec plus de tokens lus en cache que de tokens hors cache
    Quand un deuxième tour avec des sous-agents et une synthèse est interrompu
    Alors le fil indique les tokens et le coût du tour et leur cumul depuis le début de la session
    Et les sous-agents sont inclus une seule fois
    Et une nouvelle session repart de zéro

  Scénario: un usage absent ou incohérent reste visible dans le cumul
    Étant donné une réponse interrompue sans compteurs exploitables
    Quand les réponses suivantes fournissent des compteurs
    Alors le bilan de session signale les données manquantes et distingue le coût connu du coût partiel

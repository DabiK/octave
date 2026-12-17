# language: fr
Fonctionnalité: Fournisseurs, modèle et effort depuis l'interface web (lot G2)
  Le moteur expose ses réglages par des commandes ajoutées au protocole v1 : état des fournisseurs, connexion,
  clé enregistrée, modèle et effort. L'interface s'en sert pour un premier lancement sans terminal. Aucune clé ni
  aucun jeton n'entre dans le journal ni dans une trame.

  Scénario: l'interface propose la connexion quand aucun fournisseur n'est connecté
    Étant donné une page qui reçoit des réglages sans aucun fournisseur connecté
    Alors elle sait qu'il faut proposer la connexion
    Et une fois un fournisseur connecté, elle ne la propose plus
    Et le modèle et l'effort affichés suivent les réglages publiés

  Scénario: l'interface envoie ses réglages seulement en direct
    Étant donné un client web
    Quand il change le modèle en direct
    Alors la commande part et son accusé est rendu à l'appelant
    Et hors ligne la commande est refusée sans être mise en attente

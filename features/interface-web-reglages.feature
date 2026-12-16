# language: fr
Fonctionnalité: Fournisseurs, modèle et effort depuis l'interface web (lot G2)
  Le moteur expose ses réglages par des commandes ajoutées au protocole v1 : état des fournisseurs, connexion,
  clé enregistrée, modèle et effort. L'interface s'en sert pour un premier lancement sans terminal. Aucune clé ni
  aucun jeton n'entre dans le journal ni dans une trame.

  Scénario: le moteur publie ses réglages et les met à jour après un changement
    Étant donné un moteur qui offre les commandes de réglage
    Quand un client se connecte puis change le modèle
    Alors il reçoit les réglages après le direct, puis de nouveau après le changement
    Et le changement est refusé pendant un tour
    Et un moteur sans ces commandes les refuse par un accusé négatif

  Scénario: une clé enregistrée débloque les envois sans entrer dans le journal
    Étant donné un moteur sans aucun accès au modèle
    Quand un client enregistre une clé pour opencode-go
    Alors la clé est écrite dans le stockage privé d'Octave
    Et les réglages publiés annoncent le fournisseur connecté et les envois sont acceptés
    Et ni le journal ni aucune trame ne contiennent la clé
    Et retirer la clé ramène le fournisseur à « non connecté »

  Scénario: une connexion par navigateur relaie son lien puis aboutit ou s'annule
    Étant donné un moteur qui offre les commandes de réglage
    Quand un client lance la connexion à un fournisseur
    Alors le lien d'autorisation arrive dans une trame auth
    Et une saisie demandée par le fournisseur reçoit la réponse du client
    Et une seconde connexion simultanée est refusée
    Et une annulation se termine par un échec « Connexion annulée. »

  Scénario: le modèle préféré vaut pour les sessions suivantes
    Étant donné un modèle et un effort enregistrés comme préférences
    Quand un nouveau moteur démarre sans modèle imposé
    Alors sa session utilise le modèle préféré
    Et un fichier de préférences illisible ou un modèle inconnu ne bloque pas le lancement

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

  Scénario: ChatGPT se connecte par une seule entrée
    Étant donné un moteur qui offre les commandes de réglage
    Quand un client lit les réglages
    Alors les fournisseurs proposés sont ChatGPT et OpenCode Go
    Et aucun modèle d'un fournisseur non proposé n'est listé

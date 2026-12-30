# language: fr
# Sessions : le long travail qu'un bot confie à des sessions ordinaires, dans le dossier du projet.
Fonctionnalité: Sessions lancées par un bot
  Le bot coordonne, ses sessions travaillent. Je vois où elles en sont, je les ouvre comme les miennes et je peux les arrêter.

  Contexte:
    Étant donné une session « Corriger le test de connexion » ouverte dans le dossier « boutique »
    Et une session passée « Écrire le guide des tarifs » du dossier « boutique », qui a répondu « Le guide est prêt. »
    Et une session passée « Ma propre session » du dossier « boutique », qui a répondu « Bonjour. »
    Et le bot « Nestor » qui travaille depuis deux semaines
    Et le bot « Nestor » a lancé « Écrire le guide des tarifs », qui a fini par « Le guide est prêt. »
    Et le bot « Nestor » a lancé « Corriger le test de connexion », qui demande « Quelle base garder ? »

  Scénario: voir où en sont ses sessions
    Étant donné la vue « Sessions » du bot « Nestor » ouverte
    Alors le panneau du bot montre « 1 session at work. »
    Et sa session « Corriger le test de connexion » est « Asks a question » et dit « Quelle base garder ? »
    Et sa session « Écrire le guide des tarifs » est « Finished » et dit « Le guide est prêt. »
    Quand le bot « Nestor » apprend que « Corriger le test de connexion » a fini par « Le test passe. »
    Alors sa session « Corriger le test de connexion » est « Finished » et dit « Le test passe. »
    Et le panneau du bot montre « No session at work. »

  Scénario: ouvrir une session encore ouverte
    Étant donné la vue « Sessions » du bot « Nestor » ouverte
    Quand j'ouvre sa session « Corriger le test de connexion »
    Alors la session s'intitule « Corriger le test de connexion »

  Scénario: relire une session fermée
    Étant donné la vue « Sessions » du bot « Nestor » ouverte
    Quand j'ouvre sa session « Écrire le guide des tarifs »
    Alors la session passée « Écrire le guide des tarifs » montre la réponse « Le guide est prêt. »

  Scénario: retrouver une session que j'ai continuée moi-même
    Étant donné une reprise passée de la session « Écrire le guide des tarifs » du dossier « boutique », où j'ai demandé « Ajoute les remises » et l'agent a répondu « Les remises y sont. »
    Et la vue « Sessions » du bot « Nestor » ouverte
    Quand j'ouvre sa session « Écrire le guide des tarifs »
    Alors la session passée « Écrire le guide des tarifs » montre la réponse « Les remises y sont. »

  Scénario: arrêter une session
    Étant donné la vue « Sessions » du bot « Nestor » ouverte
    Quand j'arrête sa session « Corriger le test de connexion »
    Alors sa session « Corriger le test de connexion » est « Stopped » et dit « You stopped it. »
    Et sa session « Corriger le test de connexion » ne peut plus être arrêtée

  Scénario: un arrêt refusé dit pourquoi
    Étant donné un service qui refuse d'arrêter une session : « This session has already ended. »
    Et la vue « Sessions » du bot « Nestor » ouverte
    Quand j'arrête sa session « Corriger le test de connexion »
    Alors le panneau refuse avec « This session has already ended. »

  Scénario: une session écrite après un événement extérieur le dit
    Étant donné le bot « Nestor » a lancé « Répondre au refuge » après un message extérieur
    Et la vue « Sessions » du bot « Nestor » ouverte
    Alors le panneau dit « Written after an outside event »

  Scénario: la liste des sessions nomme le bot qui les a lancées
    Étant donné l'interface ouverte sur la session
    Quand je déplie le dossier « boutique » dans la liste des sessions
    Alors la session « Corriger le test de connexion » de la liste vient de « Nestor »
    Et la session « Écrire le guide des tarifs » de la liste vient de « Nestor »
    Et la session « Ma propre session » de la liste ne vient d'aucun bot

  Scénario: le fil du bot dit quelle session l'a réveillé
    Étant donné la vue « Sessions » du bot « Nestor » ouverte
    Quand sa session « Écrire le guide des tarifs » réveille le bot « Nestor », et il répond « Le guide est bon. »
    Alors le fil dit que « Écrire le guide des tarifs » a lancé ce tour

  Scénario: choisir combien de sessions il ouvre à la fois
    Étant donné la vue « Settings » du bot « Nestor » ouverte
    Alors le réglage « Sessions at once » vaut « 3 »
    Quand je règle « Sessions at once » sur « 0 »
    Alors le panneau dit « Off. It does the work itself. »
    Quand je recharge la page du bot
    Alors le réglage « Sessions at once » vaut « 0 »

  Scénario: un bot sans session dit à quoi elles servent
    Étant donné le bot « Iris » qui vient d'être créé
    Et la vue « Sessions » du bot « Iris » ouverte
    Alors le panneau dit « Iris opens a session for work that takes long. »

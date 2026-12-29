# language: fr
# Réglages d'un bot : qui il est, comment il pense, quand il range sa mémoire, ce qu'il peut envoyer.
Fonctionnalité: Réglages d'un bot
  Tout ce qu'un bot a reçu par défaut à sa création se change ici. Un refus reste près du réglage en cause.

  Contexte:
    Étant donné le bot « Nestor » qui travaille depuis deux semaines
    Et l'app dont la fenêtre de choix rend le dossier « escale »
    Et la vue « Settings » du bot « Nestor » ouverte

  Scénario: réécrire l'identité du bot
    Quand j'écris « Tu réponds en une phrase. » dans le réglage « Identity » et j'enregistre
    Et je recharge la page du bot
    Alors le réglage « Identity » vaut « Tu réponds en une phrase. »

  Scénario: renommer le bot change son nom partout
    Quand j'écris « Orca » dans le réglage « Name » et j'enregistre
    Alors la conversation du bot « Orca » est ouverte
    Et la ligne du bot « Orca » porte « 4 decisions for you »

  Scénario: changer de dossier demande une confirmation
    Quand je choisis « Choose » dans le panneau
    Alors le panneau demande de confirmer « Change the folder »
    Quand je confirme « Change the folder »
    Alors le panneau dit « escale »

  Scénario: régler les heures de consolidation
    Quand je règle « Consolidation time » sur « 04:15 »
    Et je coupe le réglage « Every month »
    Et je recharge la page du bot
    Alors le réglage « Consolidation time » vaut « 04:15 »
    Et le réglage « Every month » est coupé
    Et le réglage « Every week » est actif

  Scénario: poser des heures de silence
    Quand j'active le réglage « Quiet hours »
    Et je règle « Quiet from » sur « 21:30 »
    Et je recharge la page du bot
    Alors le réglage « Quiet from » vaut « 21:30 »
    Et le réglage « Quiet until » vaut « 07:30 »

  Scénario: retirer les heures de silence
    Quand j'active le réglage « Quiet hours »
    Et je coupe le réglage « Quiet hours »
    Et je recharge la page du bot
    Alors le réglage « Quiet hours » est coupé
    Et le réglage « Desktop notifications » est actif

  Scénario: laisser partir les messages sans accord
    Quand je choisis « Send freely » dans le panneau
    Alors le panneau dit « They leave on their own. »

  Scénario: ajouter une destination, puis la retirer
    Quand j'ajoute la destination « Journal » à l'adresse « https://journal.exemple.test/entrees »
    Alors la destination « Journal » montre « https://journal.exemple.test/entrees »
    Quand je retire la destination « Journal »
    Alors la destination « Journal » a disparu

  Scénario: supprimer un bot demande d'écrire son nom
    Alors le bot ne peut pas encore être supprimé
    Quand j'écris le nom « Nestor » et je supprime le bot
    Alors la barre latérale invite à créer un premier bot
    Et le panneau du bot est fermé

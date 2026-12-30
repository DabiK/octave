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

  Scénario: écrire au bot depuis une messagerie
    Quand je relie « Telegram » avec le jeton « 123456:jeton-essai »
    Alors la messagerie « Telegram » dit « ABCDE23456 »
    Et la messagerie « Telegram » dit « Waiting for your code. »
    Et le jeton n'est affiché nulle part
    Quand « @camille » envoie le code de « Nestor »
    Alors la messagerie « Telegram » dit « Only @camille can write to it. »
    Et la messagerie « Telegram » ne montre plus « ABCDE23456 »
    Quand je déconnecte « Telegram »
    Alors la messagerie « Telegram » dit « Connect »

  Scénario: un jeton refusé garde le formulaire ouvert
    Quand je relie « Telegram » avec le jeton « rien »
    Alors le panneau refuse avec « This is not a Telegram bot token. BotFather gives one that looks like 123456:ABC-DEF. »

  Scénario: supprimer un bot demande d'écrire son nom
    Alors le bot ne peut pas encore être supprimé
    Quand j'écris le nom « Nestor » et je supprime le bot
    Alors la barre latérale invite à créer un premier bot
    Et le panneau du bot est fermé

  Scénario: une identité pas encore enregistrée survit à Échap et au changement de vue
    Quand je tape « Tu réponds en une phrase. » dans le réglage « Identity » sans l'enregistrer
    Et j'appuie sur Échap
    Alors la vue « Settings » du bot est affichée
    Et le réglage « Identity » vaut « Tu réponds en une phrase. »
    Quand j'ouvre la vue « Goals » du bot
    Et j'ouvre la vue « Settings » du bot
    Alors le réglage « Identity » vaut « Tu réponds en une phrase. »

  Scénario: régler au clavier sans perdre sa place
    Quand je coupe le réglage « Every night » au clavier
    Alors le réglage « Every night » garde le focus
    Quand je tape « 04:15 » dans le réglage « Consolidation time » sans l'enregistrer
    Et je passe au réglage « Every week », et la page enregistre
    Alors le réglage « Every week » garde le focus
    Et le réglage « Consolidation time » vaut « 04:15 »
    Et le réglage « Every night » est coupé

  Scénario: un nom déjà pris est refusé près du champ, sans perdre la saisie
    Étant donné le bot « Iris » existe aussi
    Quand je tape « iris » dans le réglage « Name » et je valide
    Alors le panneau refuse avec « A bot is already named iris. »
    Et le réglage « Name » vaut « iris »
    Et la ligne du bot « Nestor » porte « 4 decisions for you »

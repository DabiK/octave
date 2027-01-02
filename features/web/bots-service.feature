# language: fr
Fonctionnalité: Les bots avec le vrai service
  Les autres scénarios des bots simulent le service. Ceux-ci passent par le vrai, avec sa base et ses relances. Seuls les moteurs sont
  simulés.

  Contexte:
    Étant donné le vrai service des bots
    Et l'interface ouverte sur la session
    Quand j'accepte l'invitation à créer un premier bot
    Et je crée le bot « Iris »
    Alors la conversation du bot « Iris » est ouverte

  Scénario: ce qu'on confie à un nouveau bot se garde après un rechargement
    Quand j'ouvre la vue « Memory » du bot
    Et j'ajoute le souvenir « Le lundi, l’équipe commence à 10 h. » sur « équipe »
    Alors sa mémoire garde « Le lundi, l’équipe commence à 10 h. »
    Quand j'ouvre la vue « Goals » du bot
    Et je crée l'objectif « Publier la page des tarifs » fini quand « La page est en ligne. »
    Et je recharge la page du bot
    Alors la vue « Goals » du bot est affichée
    Et « Publier la page des tarifs » montre « La page est en ligne. »

  Scénario: un autre programme réveille le bot avec le secret montré
    Quand j'ouvre la vue « Automations » du bot
    Et je prépare une automatisation « Demande » qui dit « Classe la demande. »
    Et je la règle pour quand un autre programme l'appelle
    Et j'enregistre l'automatisation
    Alors le secret de « Demande » est montré avec un exemple à copier
    Quand un autre programme appelle cette adresse avec « Séjour à déplacer »
    Et j'ouvre la vue « Activity » du bot
    Alors le panneau dit « From Demande »

  Scénario: changer de modèle relance le bot sans quitter ses réglages
    Quand j'ouvre la vue « Settings » du bot
    Et je choisis le modèle « gpt-essai-pro » pour ce bot
    Alors la conversation du bot « Iris » rejoint son nouveau moteur
    Et la vue « Settings » du bot est affichée
    Et le bot tourne sur le modèle « gpt-essai-pro »

  Scénario: un modèle choisi dans la conversation apparaît dans les réglages
    Quand j'ouvre la vue « Settings » du bot
    Et le moteur du bot « Iris » garde le modèle « openai/gpt-essai-pro » choisi dans la conversation
    Alors le bot tourne sur le modèle « gpt-essai-pro »
    Et la conversation du bot « Iris » est ouverte

  Scénario: un moteur qui tombe repart seul, et la conversation revient
    Quand j'ouvre la vue « Goals » du bot
    Et le moteur du bot « Iris » tombe
    Alors la conversation est remplacée par « The engine stopped. It will restart shortly. »
    Et la conversation du bot « Iris » rejoint son nouveau moteur
    Et la vue « Goals » du bot est affichée

  Scénario: un démarrage refusé dit pourquoi, puis se réessaie
    Quand j'ouvre la vue « Settings » du bot
    Et j'arrête le bot
    Alors la conversation est remplacée par « Iris is stopped. »
    Quand les moteurs ne démarrent plus : « The model refused the connection. »
    Et je choisis « Start Iris » à la place de la conversation
    Alors la conversation est remplacée par « The model refused the connection. »
    Quand les moteurs démarrent de nouveau
    Et je choisis « Try again » à la place de la conversation
    Alors la conversation du bot « Iris » rejoint son nouveau moteur

  Scénario: un bot sans accès au modèle garde sa conversation, et redémarre depuis ses réglages
    Quand j'ouvre la vue « Settings » du bot
    Et le moteur du bot « Iris » n'a plus accès au modèle : « Model access unavailable. »
    Alors le panneau dit « Model access unavailable. »
    Et la conversation du bot « Iris » est ouverte
    Quand je choisis « Restart » dans le panneau
    Alors la conversation du bot « Iris » rejoint son nouveau moteur
    Et la vue « Settings » du bot est affichée

  Scénario: remonter toutes les nouvelles, page après page
    Quand le bot « Iris » a eu 120 nouvelles à dire
    Et j'ouvre la vue « Activity » du bot
    Et je remonte ses notifications jusqu'au début
    Alors le panneau liste 120 notifications

  Scénario: deux bots ne portent pas le même nom
    Quand je demande un nouveau bot
    Et je propose le nom « iris » pour ce bot
    Alors la création répond « A bot is already named iris. »
    Quand je crée le bot « Orca »
    Alors la conversation du bot « Orca » est ouverte
    Quand j'ouvre la vue « Settings » du bot
    Et je tape « IRIS » dans le réglage « Name » et je valide
    Alors le panneau refuse avec « A bot is already named IRIS. »
    Et le réglage « Name » vaut « IRIS »

  Scénario: essayer une recherche dans les notes de démonstration puis retirer l’accès au bot
    Quand j'ouvre les plugins globaux
    Et je choisis le bot « Iris » dans mes plugins
    Alors le plugin « Notes » est désactivé et ses outils sont masqués
    Et les plugins indiquent « Local MCP demo »
    Et le plugin « Gmail » ne peut pas être activé
    Quand j'active le plugin « Notes »
    Alors le plugin « Notes » propose de chercher « Paris »
    Quand j'essaie le plugin « Notes » avec son exemple
    Alors le plugin « Notes » trouve « Paris · Book the train on Friday. »
    Quand je désactive le plugin « Notes »
    Alors le plugin « Notes » est désactivé et ses outils sont masqués

  Scénario: partager un plugin de mes sessions avec un bot, sans proposer ce qu’il a déjà
    Étant donné un éditeur de plugins fictif
    Quand j'ouvre les plugins globaux
    Et je colle l'adresse de cet éditeur
    Et je demande à ajouter « server »
    Et je réponds « Connect » dans la fenêtre
    Alors la fenêtre annonce « server is ready »
    Quand je réponds « Done » dans la fenêtre
    Alors le plugin « server » est « On in every session, 6 functions »
    Quand je donne « server » au bot « Iris »
    Alors le plugin « server » est « On in every session and 1 bot, 6 functions »
    Quand je retire « server » à toutes les sessions
    Alors le plugin « server » est « On only for the bot “Iris”, 6 functions »
    Quand j'ouvre la démonstration de notes dans les options avancées
    Et j'active le plugin « Notes »
    Alors le plugin « Notes » propose de chercher « Paris »
    Et aucun bot n'est proposé pour « Notes »

  Scénario: distinguer l’accord de lancement d’un serveur local du droit d’utiliser son outil
    Quand j'ouvre les plugins globaux
    Et je choisis le bot « Iris » dans mes plugins
    Et j'importe le serveur local de notes de test
    Alors « city-local » attend mon accord avant le lancement
    Quand j'autorise l'inspection de « city-local »
    Alors je dois choisir les outils de « city-local » avant toute utilisation
    Quand j'accorde la recherche de villes à « city-local »
    Et j'essaie le plugin « city-local » avec son exemple
    Alors le plugin « city-local » trouve « Paris · Book the train on Friday. · stdio »
    Quand je coupe le serveur « city-local »
    Alors « city-local » attend mon accord avant le lancement
    Quand je relance l’inspection de « city-local » sans ressaisie
    Alors « city-local » conserve la sélection de recherche de villes
    Quand je supprime le serveur « city-local » du bot après confirmation
    Alors la fiche « city-local » a disparu mais « Notes » reste au catalogue

  Scénario: ne pas proposer à un bot une fonction qui peut modifier quelque chose
    Étant donné un éditeur de plugins fictif
    Quand j'ouvre les plugins globaux
    Et je choisis le bot « Iris » dans mes plugins
    Et j'importe le serveur de cet éditeur pour le bot
    Et j'autorise le contact avec « vendor »
    Alors la fonction « create_issue » de « vendor » n'est pas proposée au bot

  Scénario: un ancien lien des plugins du bot ouvre sa sélection dans les plugins globaux
    Quand j'ouvre l'ancien lien des plugins de la conversation du bot
    Alors mes plugins sont ouverts pour le bot « Iris »
    Et le plugin « Notes » est désactivé et ses outils sont masqués

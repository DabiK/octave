# language: fr
Fonctionnalité: Les plugins sans bot
  Les outils du profil se testent sans les accorder à une conversation.

  Scénario: essayer les notes de démonstration sans bot ni projet et retrouver l’accueil
    Étant donné Octave ouvert sans projet
    Et le vrai service des bots
    Quand j'ouvre l'interface sans projet
    Alors l'accueil est affiché
    Quand j'ouvre les plugins globaux
    Alors le catalogue de plugins est accessible
    Et l'adresse de la page est « /plugins »
    Quand j'ouvre la démonstration de notes dans les options avancées
    Alors le plugin « Notes » est désactivé et ses outils sont masqués
    Quand j'active le plugin « Notes »
    Alors le plugin « Notes » propose ses outils sans lancer de recherche
    Quand j'explore les outils du plugin « Notes »
    Et je teste la recherche du plugin « Notes »
    Alors le plugin « Notes » trouve « Paris · Book the train on Friday. »
    Et les plugins indiquent « No sessions have access »
    Quand je ferme les plugins
    Alors l'accueil est affiché

  Scénario: filtrer les outils disponibles puis vérifier la destination avant toute connexion
    Étant donné Octave ouvert sans projet
    Et un système réglé en sombre
    Et le vrai service des bots
    Quand j'ouvre l'interface sans projet
    Alors l'accueil est affiché
    Quand j'ouvre les plugins globaux
    Alors le catalogue de plugins est accessible
    Quand je choisis la catégorie de plugins « Design »
    Alors les plugins indiquent « No plugins in Design yet »
    Quand je choisis la catégorie de plugins « Development »
    Et je cherche le plugin « Azure »
    Alors seul le plugin « Microsoft Learn » est proposé
    Quand j'ajoute le plugin « Microsoft Learn » du catalogue
    Alors le plugin « Microsoft Learn » attend mon accord pour la connexion
    Quand je supprime le serveur « Microsoft Learn » après confirmation
    Alors les plugins indiquent « No plugins installed »

  Scénario: retrouver la session après avoir consulté le catalogue sur téléphone
    Étant donné une fenêtre étroite comme un téléphone
    Et le vrai service des bots
    Et l'interface ouverte sur la session
    Quand j'ouvre les plugins globaux
    Alors le catalogue de plugins est accessible
    Quand je ferme les plugins
    Alors la session est de nouveau au repos

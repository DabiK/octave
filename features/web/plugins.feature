# language: fr
Fonctionnalité: Les plugins sans bot
  Les outils du profil se testent sans les accorder à une conversation.

  Scénario: essayer les notes du catalogue sans bot ni projet et retrouver l’accueil
    Étant donné Octave ouvert sans projet
    Et le vrai service des bots
    Quand j'ouvre l'interface sans projet
    Alors l'accueil est affiché
    Quand j'ouvre les plugins globaux
    Alors le catalogue de plugins est accessible
    Et l'adresse de la page est « /plugins »
    Quand j'ajoute le plugin « Notes » du catalogue
    Alors le plugin « Notes » est désactivé et ses outils sont masqués
    Quand j'active le plugin « Notes »
    Alors le plugin « Notes » propose ses outils sans lancer de recherche
    Quand j'explore les outils du plugin « Notes »
    Et je teste la recherche du plugin « Notes »
    Alors le plugin « Notes » trouve « Paris · Book the train on Friday. »
    Et les plugins indiquent « No sessions have access »
    Quand je ferme les plugins
    Alors l'accueil est affiché

  Scénario: retrouver la session après avoir consulté le catalogue sur téléphone
    Étant donné une fenêtre étroite comme un téléphone
    Et le vrai service des bots
    Et l'interface ouverte sur la session
    Quand j'ouvre les plugins globaux
    Alors le catalogue de plugins est accessible
    Quand je ferme les plugins
    Alors la session est de nouveau au repos

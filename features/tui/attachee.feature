# language: fr
Fonctionnalité: TUI attachée au moteur détaché (lot T1)
  La TUI d'Octave peut rejoindre un moteur détaché par WebSocket. Elle affiche la conversation,
  l'état des agents et les cellules, envoie des messages au principal et arrête le tour. Fermer la TUI ne ferme pas
  la session.

  Scénario: la TUI rejoint un moteur et affiche l'historique puis le direct
    Étant donné un moteur détaché dont la session a déjà répondu à un message
    Quand la TUI le rejoint dans un terminal
    Alors elle affiche le message passé et la réponse complète du principal
    Et les événements suivants s'affichent en direct

  Scénario: la TUI rejoint un moteur pendant un tour
    Étant donné un moteur détaché dont le principal exécute une cellule longue
    Quand la TUI le rejoint
    Alors elle affiche le message en cours et l'état du tour
    Et Ctrl+C arrête ce tour au lieu de quitter
    Et des trames reçues sans leur début ne cassent pas l'affichage

  Scénario: le texte en cours et les cellules arrivent en direct
    Étant donné une TUI attachée
    Quand le principal écrit sa réponse et exécute une cellule Python
    Alors le moteur relaie le texte en cours, la réflexion lisible et l'activité des cellules à chaque client
    Et la TUI n'affiche pas la réflexion
    Et ces trames ne sont pas écrites dans le journal et ne contiennent ni secret ni signature de réflexion

  Scénario: un message envoyé par un autre client s'affiche dans la TUI
    Étant donné une TUI attachée et un second client connecté
    Quand le second client envoie un message au principal
    Alors la TUI affiche ce message, l'activité du tour puis la réponse complète

  Scénario: la TUI envoie un message puis arrête le tour
    Étant donné une TUI attachée
    Quand l'utilisateur envoie un message puis appuie sur Ctrl+C pendant une cellule longue
    Alors le tour s'arrête et la session reste utilisable

  Scénario: fermer la TUI ne ferme pas la session
    Étant donné une TUI attachée à un moteur
    Quand l'utilisateur la quitte
    Alors le moteur continue et un nouveau client retrouve la même session

  Scénario: les commandes qui demandent le moteur local sont expliquées
    Étant donné une TUI attachée
    Quand l'utilisateur tape une commande réservée au chat local
    Alors la TUI explique qu'elle n'est pas disponible en mode attaché, sans rien envoyer au principal

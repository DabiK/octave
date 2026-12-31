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

  Scénario: Entrée oriente le tour en cours, et une consigne refusée revient dans la saisie
    Étant donné une TUI attachée dont le principal travaille
    Quand l'utilisateur écrit une consigne et appuie sur Entrée
    Alors elle part au principal sans attendre la fin du tour et apparaît une seule fois dans le fil
    Mais si le moteur la refuse, elle revient dans la saisie, ou reste lisible si un autre message y est commencé

  Scénario: les réglages du moteur se changent depuis la TUI attachée
    Étant donné une TUI attachée
    Quand l'utilisateur change le modèle, l'effort ou le conseiller
    Alors le moteur applique le réglage et la saisie montre le modèle en cours

  Scénario: un compte se connecte depuis la TUI attachée, sans navigateur sur le serveur
    Étant donné une TUI attachée à un moteur sur un serveur sans écran
    Quand l'utilisateur tape /login et choisit un fournisseur
    Alors la TUI montre l'adresse et le code à ouvrir sur un autre appareil

  Scénario: Ollama se connecte depuis la TUI attachée, sans clé ni page à ouvrir
    Étant donné une TUI attachée à un moteur sans accès au modèle
    Quand l'utilisateur tape /login ollama pendant qu'Ollama est éteint
    Alors la TUI donne la raison et n'enregistre aucune connexion
    Quand il démarre Ollama et tape de nouveau /login ollama
    Alors la TUI confirme la connexion et propose les modèles installés

  Scénario: un moteur sans compte connecté le dit dès l'attache et rend le message refusé
    Étant donné un moteur lancé sur un serveur où aucun compte n'est connecté
    Quand l'utilisateur s'y rattache
    Alors l'écran invite à connecter un fournisseur au lieu d'afficher « ready »
    Et un message envoyé trop tôt revient dans la saisie
    Et l'état redevient « ready » dès qu'un modèle est accessible

  Scénario: une clé API collée dans la TUI ne paraît ni à l'écran ni dans l'historique
    Étant donné une TUI attachée
    Quand l'utilisateur colle une clé API dans la boîte de connexion
    Alors la clé part au moteur, sans paraître à l'écran, dans le journal ni dans l'historique de saisie

  Scénario: les variables d'un agent se lisent depuis la TUI attachée
    Étant donné une TUI attachée à un agent qui a des variables Python
    Quand l'utilisateur ouvre /vars puis appuie sur Entrée
    Alors les données de l'agent sont listées avant les modules et la première s'ouvre

  Scénario: les commandes qui demandent le moteur local sont expliquées
    Étant donné une TUI attachée
    Quand l'utilisateur tape une commande que seul le chat local offre
    Alors la TUI explique la marche à suivre, sans rien envoyer au principal

  Scénario: une coupure ne perd ni consigne, ni réponse, et n'en garde aucune comme envoyée
    Étant donné une question ouverte et une liaison qui tombe au moment de l'envoi
    Quand la TUI rejoint le moteur
    Alors ma réponse ou ma consigne revient dans la saisie avec la raison
    Et une question fermée pendant la coupure ne prend plus ce que j'écris

  Scénario: un second envoi avant confirmation reste dans la saisie, et quitter rend les deux textes
    Étant donné une TUI attachée qui attend la confirmation du premier message
    Quand j’en envoie un autre avant cette confirmation
    Alors il reste dans la saisie sans partir au moteur
    Et si je quitte, le terminal distingue le message non confirmé du brouillon

  Scénario: Ctrl+D avant le raccordement rend le message sans le transmettre
    Étant donné un premier message saisi pendant la connexion
    Quand j’appuie sur Ctrl+D avant la fin du raccordement
    Alors l’écran se ferme sans attendre le moteur, et le message reste lisible

  Scénario: une sauvegarde manquée ne promet pas une reprise à jour
    Étant donné que le moteur signale un échec de sauvegarde
    Quand je consulte /session puis que le moteur s’arrête
    Alors je vois le dernier tour sauvegardé et l’avertissement reste visible à la sortie

  Scénario: une commande tapée rapidement ne lance pas la suggestion précédente
    Étant donné que la liste de commandes propose /effort
    Quand je termine /exit et valide avant son actualisation
    Alors le terminal se détache sans ouvrir le choix d’effort ni interrompre le travail

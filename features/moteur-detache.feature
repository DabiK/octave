# language: fr
Fonctionnalité: Moteur détaché de l'interface (lot S1)
  Un processus hôte sans interface garde la session (Python, historique, journal) et la sert en local par WebSocket.
  Un client lit d'abord le journal, puis reçoit les événements en direct ; il envoie des messages au principal et
  peut arrêter le tour. Fermer le client ne ferme pas la session.

  Scénario: un client reçoit le journal puis le direct
    Étant donné un moteur détaché avec une session hors réseau
    Quand un client se connecte avec le jeton
    Alors il reçoit hello avec la version du protocole, le schemaVersion et l'identifiant de session
    Et il reçoit chaque événement déjà journalisé dans l'ordre, puis le marqueur live
    Et les événements suivants arrivent en direct, sans trou ni doublon de seq

  Scénario: fermer puis rouvrir le client retrouve la session
    Étant donné un client qui a envoyé un message et reçu la réponse du principal
    Quand il se déconnecte puis se reconnecte en donnant le dernier seq reçu
    Alors il ne reçoit que les événements postérieurs, puis le direct
    Et un nouveau message utilise le même kernel Python et le même historique

  Scénario: un message et un arrêt passent par le protocole
    Étant donné un client connecté
    Quand il envoie un message au principal
    Alors le tour démarre et un accusé de réception le confirme
    Quand il demande l'arrêt pendant une cellule longue
    Alors le tour s'arrête en moins de 5 secondes et la session reste utilisable
    Et un second message pendant un tour en cours est refusé avec une raison

  Scénario: un tour en échec est signalé et la session reste utilisable
    Étant donné un client connecté
    Quand il envoie un message et que le tour échoue
    Alors le journal porte turn_failed avec la raison et le client reçoit un résultat en échec
    Et le message suivant est accepté et reçoit sa réponse complète

  Scénario: une connexion sans jeton valide est refusée
    Quand un client se connecte sans jeton ou avec un jeton faux
    Alors la connexion est refusée avant toute donnée de session

  Scénario: une connexion depuis une autre origine est refusée
    Quand un client se connecte avec le bon jeton depuis une origine qui n'est pas autorisée
    Alors la connexion est refusée
    Et un en-tête Host qui n'est pas l'adresse locale du moteur est refusé aussi

  Scénario: le moteur ne s'expose qu'en local et range son jeton à l'abri
    Quand le moteur démarre
    Alors il n'écoute que sur 127.0.0.1
    Et il écrit son adresse et son jeton dans un fichier lisible par le seul utilisateur
    Et il n'écrit jamais le jeton dans le journal

  Scénario: plusieurs clients suivent la même session
    Étant donné deux clients connectés
    Quand l'un envoie un message
    Alors les deux reçoivent les mêmes événements dans le même ordre

  Scénario: le moteur démarre sur le modèle et l'effort donnés au lancement
    Étant donné un modèle par défaut dans PI_MODEL et des préférences enregistrées
    Quand le moteur est lancé avec --model et --effort
    Alors il publie ce modèle et cet effort
    Et un modèle inconnu arrête le lancement, et ces options sont refusées hors du chat et du moteur

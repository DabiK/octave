# language: fr
Fonctionnalité: Interface web d'Octave (lot G1)
  Une page servie en local suit le moteur détaché par le protocole v1 : fil de la conversation, agents, cellules,
  questions. Le client de protocole reprend seul après une coupure et le réducteur transforme les trames en état
  d'affichage. Rien n'affaiblit les contrôles du moteur : la page s'y connecte directement depuis une origine autorisée.

  Scénario: le client web reprend après une coupure sans trou ni doublon
    Étant donné un client web qui a reçu des événements du journal et un résultat
    Quand la connexion tombe puis revient
    Alors il se reconnecte seul en donnant le dernier seq reçu
    Et un événement ou un résultat déjà reçu n'est pas transmis une seconde fois

  Scénario: un message écrit hors ligne part à la reconnexion
    Étant donné un client web hors ligne
    Quand l'utilisateur envoie un message
    Alors le message attend et part dès que le moteur repasse au direct
    Et une réorientation, une réponse ou un arrêt demandés hors ligne sont refusés tout de suite

  Scénario: un envoi sans accusé n'est jamais renvoyé d'office
    Étant donné un message envoyé dont l'accusé n'est pas arrivé avant la coupure
    Quand le client se reconnecte
    Alors il ne renvoie pas le message
    Et il le tient pour arrivé si la relecture le montre, pour incertain sinon

  Scénario: une trame inconnue ou illisible est ignorée sans casser le client
    Quand le moteur envoie du JSON illisible, un type inconnu ou une trame mal formée
    Alors le client les compte et continue de transmettre les trames suivantes
    Et un état dont le réducteur ne sait pas lire une trame reste utilisable

  Scénario: un moteur d'une autre version n'est pas relancé en boucle
    Quand le moteur annonce une version de protocole que l'interface ne connaît pas
    Alors le client s'arrête avec une raison lisible et ne retente pas seul
    Et l'arrêt normal du moteur met fin aux essais de la même façon

  Scénario: le fil se reconstruit depuis le journal puis suit le direct
    Étant donné le journal d'un tour avec un message, une cellule et une réponse
    Quand le réducteur relit ce journal puis reçoit le résultat du tour
    Alors le fil montre le message, la cellule et la réponse complète, une seule fois chacun
    Et le texte en cours d'écriture s'efface quand le message du journal arrive
    Et l'activité de la session ne change qu'avec les événements du direct

  Scénario: une cellule garde son code, son état et la sortie vue en direct
    Étant donné une cellule du principal journalisée avec son code
    Quand sa trace de fin arrive en direct
    Alors la cellule porte son code, sa durée d'après le journal et ses canaux de sortie
    Et une cellule relue sans trace dit que sa sortie n'a pas été observée
    Et une trace réduite par le moteur est signalée sans inventer de sortie

  Scénario: une question s'affiche avec ses options puis se clôt
    Quand le principal pose une question avec des options
    Alors le fil la montre ouverte avec ses options
    Et sa clôture par réponse ou expiration la ferme
    Et après une coupure, seule une question que le moteur renvoie reste ouverte

  Scénario: les questions restent accessibles au-dessus de la saisie quand le fil avance
    Étant donné deux questions ouvertes pendant un tour
    Quand l'agent continue de publier des messages
    Alors je peux passer d'une question à l'autre dans le panneau au-dessus de la saisie
    Et une question répondue ou expirée quitte le panneau et reste dans l'historique
    Et après une reconnexion, seules les questions renvoyées reviennent dans le panneau

  Scénario: un tour en échec s'affiche une seule fois
    Quand le journal porte turn_failed puis que le résultat en échec arrive, deux fois
    Alors le fil montre un seul échec avec la raison complète et la session redevient utilisable

  Scénario: la barre latérale suit les agents de la session et leur état
    Quand le principal délègue à un worker et ouvre une branche
    Alors chaque agent apparaît avec son nom, son modèle et son nombre de cellules
    Et sa fin porte son état et sa remise, et le fil montre la délégation puis la remise

  Scénario: le serveur local ne remet le jeton qu'à la page ouverte par le lanceur
    Étant donné le serveur local de l'interface
    Quand une page présente la clé de lancement depuis l'origine locale
    Alors elle reçoit l'adresse et le jeton du moteur, une seule fois
    Et une autre origine, un autre Host, une clé fausse ou déjà utilisée sont refusés
    Et aucune réponse ne porte d'en-tête CORS ni ne sort du dossier servi

  Scénario: l'interface web suit un vrai moteur détaché depuis son origine autorisée
    Étant donné un moteur détaché lancé avec l'origine de l'interface
    Quand le client web s'y connecte, envoie un message puis perd la connexion
    Alors le fil et les cellules se remplissent, et la reprise n'ajoute aucun doublon
    Et un client venu d'une autre origine reste refusé par le moteur

  Scénario: l'accès rapide liste les cellules de l'agent affiché
    Étant donné une session dont deux agents ont écrit des cellules
    Quand la page ouvre l'accès rapide aux cellules depuis le fil d'un agent
    Alors seules les cellules de cet agent sont listées, la plus récente d'abord
    Et les cellules de l'hôte n'y figurent pas

  Scénario: une réorientation reste visible jusqu'à sa lecture ou revient dans la saisie
    Étant donné un tour en cours dans la page
    Quand l'utilisateur envoie deux réorientations acceptées par le moteur
    Alors chacune reste affichée en attente tant que le journal ne l'a pas publiée
    Et celle que le journal publie quitte l'attente
    Et celle que le tour n'a pas lue avant de finir revient dans la zone de saisie
    Et la réorientation d'un autre client ne retire pas la mienne de l'attente
    Et après une coupure, une réorientation lue entre-temps quitte l'attente et une non lue revient

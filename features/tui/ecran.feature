# language: fr
Fonctionnalité: Lire et conduire une session depuis n'importe quel terminal
  L'écran montre d'abord la conversation, l'état et la saisie. Le reste s'ouvre à la demande dans un panneau.
  Il reste lisible sans couleur, sans Unicode, dans un petit terminal et à travers SSH.

  Scénario: l'état se lit sans couleur, en une forme et un mot
    Étant donné un terminal où NO_COLOR est défini
    Quand un tour avance, demande une réponse puis échoue
    Alors l'en-tête et le fil disent chaque état par un signe et un mot, sans aucune couleur

  Scénario: un terminal sans Unicode reçoit des signes ASCII
    Étant donné une console Linux, un terminal hors UTF-8 ou OCTAVE_ASCII
    Alors les cadres, les états et les aides s'écrivent en ASCII

  Scénario: l'écran garde l'état, la saisie et l'aide de 46 à 120 colonnes
    Quand j'ouvre l'accueil, un tour, le panneau, une question puis l'aide dans des terminaux de tailles différentes
    Alors l'état, la saisie et la touche de sortie restent visibles et aucune ligne ne dépasse

  Scénario: un panneau ouvert laisse toujours écrire
    Étant donné un panneau ouvert qui reçoit les flèches
    Quand je tape une phrase, quels que soient ses lettres et ses chiffres
    Alors elle s'écrit en entier dans la saisie et le panneau ne fait rien d'autre

  Scénario: une question se répond aux flèches ou au clavier
    Étant donné une question du principal avec trois options
    Alors les options paraissent au-dessus de la saisie, la première déjà choisie
    Quand je descends d'une option et appuie sur Entrée, ou que j'écris ma réponse
    Alors la réponse part et reste dans le fil sous la question

  Scénario: un plugin proposé par l'agent donne la commande qui l'ajoute
    Étant donné un serveur proposé par l'agent, avec sa raison
    Alors je lis son adresse et la commande à lancer dans un autre terminal, clés comprises par leur nom
    Quand je réponds que c'est fait
    Alors la réponse part et reste dans le fil sous la proposition

  Scénario: une question ne détourne ni un message commencé, ni un panneau, ni un second Entrée
    Étant donné un message commencé, un panneau actif ou le fil d'un worker à l'écran
    Quand le principal pose une question
    Alors ce que j'ai commencé garde sa destination et la question attend, signalée à l'écran
    Et un double appui sur Entrée ne répond qu'à la question que j'ai pu lire

  Scénario: le terme d'une connexion reste atteignable dans un petit terminal
    Étant donné une adresse de connexion plus longue que l'écran
    Quand je fais défiler les étapes
    Alors je lis l'adresse entière et ce qu'il faut coller ensuite

  Scénario: Ctrl+G mène à une commande, un agent ou une cellule
    Quand je tape une partie de son nom dans la palette puis Entrée
    Alors l'écran correspondant s'ouvre et Échap ramène à la conversation

  Scénario: le contexte et les échanges de l'équipe s'ouvrent dans le panneau
    Quand je tape /context puis /lots
    Alors je vois l'occupation, les limites du compte, les tâches prises et les messages entre agents
    Et les onglets rarement utiles n'apparaissent qu'une fois demandés

  Scénario: les changements d'un worker se relisent avant d'être fusionnés ou jetés
    Étant donné un worker qui a fini dans une branche isolée
    Quand j'ouvre /branches puis ses changements
    Alors je lis le diff avant de fusionner, de jeter ou de décider plus tard
    Et jeter demande un second accord dont la réponse par défaut est de garder

  Scénario: fusionner vise la branche dont les changements sont à l'écran
    Étant donné deux branches dont les changements se lisent lentement
    Quand je passe de l'une à l'autre pendant la lecture
    Alors l'écran ne montre que les changements demandés en dernier
    Et la fusion porte sur cette branche

  Scénario: l'écran ne montre que les cellules et les données de l'agent
    Étant donné un moteur qui exécute aussi ses propres cellules et met ses outils dans l'espace Python
    Alors les cellules de l'agent se numérotent sans trou et les siennes n'apparaissent pas
    Et /vars liste d'abord les données, puis nomme les outils en une fois
    Et le bilan d'un tour tient en une ligne, son détail restant dans /context

  Scénario: les réglages d'affichage s'appliquent sans quitter la session
    Quand je change le thème ou les signes dans /settings
    Alors l'écran change aussitôt et la conversation reste en place

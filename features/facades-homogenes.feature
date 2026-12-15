# language: fr
Fonctionnalité: Façades Python homogènes pour les agents
  Scénario: les retours des façades se lisent par attribut et par clé
    Étant donné un principal qui a lancé un worker et exécuté une cellule
    Quand il lit la liste de ses enfants, une page de sortie conservée, l'état d'une commande et un point de reprise
    Alors chaque retour donne la même valeur par r.champ et par r['champ']
    Et r.to_dict() rend un dictionnaire ordinaire

  Scénario: un champ absent nomme les champs disponibles
    Étant donné un retour de façade
    Quand l'agent lit un champ qui n'existe pas
    Alors l'erreur cite le champ demandé et la liste des champs disponibles

  Scénario: une remise garde ses métadonnées hors des champs transmis
    Étant donné la remise d'un worker
    Quand le principal la sérialise ou la transmet
    Alors seuls status, artifact, checks et remaining voyagent
    Et le nom et la durée de l'enfant restent lisibles en attributs

  Scénario: chaque façade se présente et documente ses méthodes
    Étant donné les façades préchargées dans le Python d'un principal
    Quand l'agent affiche une façade ou demande l'aide d'une méthode
    Alors print(façade) rappelle son usage en une courte fiche
    Et chaque méthode publique porte une documentation

  Scénario: une erreur d'usage dit en français quoi fournir
    Étant donné un principal qui se trompe d'argument
    Quand il passe une cible, un objectif ou un délai invalide
    Alors l'erreur nomme l'argument et la valeur attendue en français

  Scénario: un paquet du dossier de lancement s'importe sans modifier sys.path
    Étant donné une session ouverte dans un projet qui contient un module Python
    Quand l'agent importe ce module et un module de la bibliothèque standard de même nom qu'un fichier du projet
    Alors le module du projet s'importe directement
    Et la bibliothèque standard garde la priorité

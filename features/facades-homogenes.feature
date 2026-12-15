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

  Scénario: le retour de task.finish se lit comme la remise soumise
    Étant donné un worker qui remet son travail avec task.finish
    Quand il lit r.status, r.pending et l'affichage du retour dans la même cellule
    Alors la cellule réussit et l'affichage reste borné
    Et le parent reçoit la remise

  Scénario: une remise annulée par une erreur du lot en donne la raison
    Étant donné un worker dont la cellule lève une exception après un task.finish accepté
    Quand le parent lit sa remise en erreur
    Alors r.error et print(r) citent task.finish, la cellule et le type de l'exception, sans son texte
    Et le journal garde ce type et cette raison, masqués

  Scénario: une réponse libre se lit dans l'affichage de la remise
    Étant donné un worker qui répond en texte libre sans task.finish
    Quand le parent affiche sa remise
    Alors print(r) montre le statut unstructured et un extrait borné de r.answer_text

  Scénario: une attente longue de worker s'écrit sans délai plafonné
    Étant donné un principal qui attend un worker
    Quand il donne à task.wait ou à wait_any un délai de plus de trente secondes
    Alors l'attente rend la remise dès qu'elle arrive
    Et les consignes montrent l'attente sans délai

  Scénario: une écriture hors des espaces ouverts dit quoi écrire
    Étant donné un bloc shared ouvert sur un espace
    Quand l'agent écrit ou lit un champ de cet espace comme s'il était un espace
    Alors l'erreur cite les espaces ouverts et la forme env.espace['champ'] à écrire

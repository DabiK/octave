# language: fr
Fonctionnalité: Adaptateur du journal vers la ville (lot D3)
  Le moteur transforme un events.jsonl en données de la ville, pour l'ancien format (avant le journal enrichi)
  comme pour le nouveau (usage, forks, repères, droits, dépôts partagés). Il remplace outils/extract_city.py.

  Scénario: l'ancienne session d98a684f se redessine à l'identique
    Étant donné le journal de la session d98a684f (tests/fixtures/d98a684f.events.jsonl.gz)
    Quand l'adaptateur le transforme
    Alors le résultat est identique, champ par champ, à web/src/city-data.json

  Scénario: une session au nouveau format s'ouvre dans la ville
    Étant donné une session hors réseau journalisée avec un spawn, un fork depuis un repère, un dépôt partagé et un usage par appel
    Quand l'adaptateur transforme son journal
    Alors chaque worker_created donne un agent avec son parent, sa sorte (spawn ou fork) et son repère de base
    Et l'usage de chaque agent est la somme des usages de ses réponses, coût compris quand le fournisseur le donne
    Et chaque dépôt partagé apparaît avec son agent, ses espaces et leurs versions, sans aucune valeur

  Scénario: un événement inconnu est ignoré sans erreur
    Étant donné un journal qui contient un type d'événement que l'adaptateur ne connaît pas
    Quand l'adaptateur le transforme
    Alors il produit les mêmes données que sans cet événement

  Scénario: la commande city écrit les données d'une session
    Quand on lance la commande city avec un dossier de session et un fichier de sortie
    Alors le fichier contient les données de la ville de cette session
    Et une session absente est refusée avec un message qui la nomme

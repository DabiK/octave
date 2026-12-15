# language: fr
Fonctionnalité: Variables Python depuis l'interface web (lot G3)
  Le moteur lit au repos les variables du Python d'un agent par une cellule interne, sans appel au modèle.
  La réponse ne part qu'au client qui la demande : rien n'entre dans le journal ni dans une trame diffusée.

  Scénario: le moteur rend les variables d'un agent au seul client qui les demande
    Étant donné un moteur dont le Python du principal contient des variables
    Quand un client demande la liste puis le détail d'une variable
    Alors il reçoit les noms, types et aperçus, puis le contenu paginé de la variable
    Et un autre client ne reçoit rien
    Et ni le journal ni une trace ne contiennent les valeurs
    Et la lecture est refusée pendant un tour

  Scénario: une lecture de variables attend la sauvegarde de reprise et retient le tour suivant
    Étant donné un moteur dont la sauvegarde de reprise du tour précédent n'est pas finie
    Quand un client demande les variables puis envoie un message
    Alors aucune cellule d'inspection ne part avant la fin de la sauvegarde
    Et le tour ne démarre qu'après la fin de la lecture
    Et deux lectures demandées ensemble aboutissent toutes les deux

  Scénario: un worker fermé garde l'aperçu de ses variables
    Étant donné un worker dont le Python va se fermer
    Quand le moteur enregistre ses variables avant la fermeture
    Alors la liste reste lisible et marquée comme fermée
    Et son détail est refusé avec une explication

  Scénario: la page range les variables lues par agent
    Étant donné une page qui reçoit une liste puis un détail de variables
    Alors elle garde la liste de l'agent et le détail ouvert
    Et une nouvelle liste du même agent referme le détail périmé
    Et une trame de variables mal formée est ignorée

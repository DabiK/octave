# language: fr
Fonctionnalité: Variables Python depuis l'interface web (lot G3)
  Le moteur lit les variables du Python d'un agent par une cellule interne, sans appel au modèle : à la demande
  au repos, et pendant un tour à la fin de chaque cellule pour les clients qui s'y abonnent.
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

  Scénario: un abonné reçoit les variables à la fin de chaque cellule pendant le tour
    Étant donné un client abonné aux variables du principal
    Quand l'agent exécute trois cellules pendant un tour
    Alors le client reçoit un instantané après chaque cellule, avant la cellule suivante
    Et chaque instantané passe par le masque du journal
    Et un client non abonné ne reçoit rien
    Et ni les valeurs, ni la cellule interne, ni l'abonnement n'entrent au journal

  Scénario: sans abonné, aucune cellule d'inspection ne s'ajoute au tour
    Étant donné un moteur sans client abonné aux variables
    Quand l'agent exécute des cellules pendant un tour
    Alors aucune cellule d'inspection n'est exécutée
    Et un abonnement retiré ou un client parti ne coûtent plus rien
    Et un moteur sans inspection refuse l'abonnement par accusé

  Scénario: un instantané en direct ne change ni la numérotation ni les sorties des cellules
    Étant donné le même tour joué avec et sans abonné
    Alors l'agent lit les mêmes résultats d'outil, au caractère près
    Et les cellules gardent une numérotation continue
    Et « _ » garde le résultat de la dernière cellule de l'agent
    Et les traces de cellule sont les mêmes

  Scénario: un instantané en direct qui échoue laisse le tour continuer
    Étant donné un client abonné et une inspection qui échoue à chaque cellule
    Quand l'agent exécute des cellules pendant un tour
    Alors le tour se termine comme sans abonné
    Et aucune trame de variables n'est poussée

  Scénario: un instantané en direct attend le Python sans interrompre une tâche de fond de l'agent
    Étant donné un client abonné et une tâche de fond de l'agent qui retient son Python après la cellule
    Quand la cellule se termine
    Alors l'instantané part quand le Python se libère
    Et la tâche de fond finit normalement
    Et le Python reste utilisable

  Scénario: le Python d'un worker est suivi en direct comme celui du principal
    Étant donné un client abonné aux variables d'un worker
    Quand ce worker exécute deux cellules pendant le tour
    Alors le client reçoit un instantané de son Python après chacune
    Et le Python du principal, non suivi, n'est pas lu

  Scénario: la page repère les variables nouvelles ou modifiées depuis l'instantané précédent
    Étant donné une page qui reçoit deux instantanés en direct du même agent
    Alors elle repère les noms nouveaux et ceux dont le type ou l'aperçu a changé
    Et elle ne repère rien sans instantané précédent
    Et les repères d'un tour ne passent pas au suivant
    Et un instantané en direct garde le détail ouvert
    Et la relecture au repos efface les repères

# language: fr
Fonctionnalité: Variables Python depuis l'interface web (lot G3)
  Le moteur lit les variables du Python d'un agent par une cellule interne, sans appel au modèle : à la demande
  au repos, et pendant un tour à la fin de chaque cellule pour les clients qui s'y abonnent.
  La réponse ne part qu'au client qui la demande : rien n'entre dans le journal ni dans une trame diffusée.

  Scénario: la page range les variables lues par agent
    Étant donné une page qui reçoit une liste puis un détail de variables
    Alors elle garde la liste de l'agent et le détail ouvert
    Et une nouvelle liste du même agent referme le détail périmé
    Et une trame de variables mal formée est ignorée

  Scénario: la page repère les variables nouvelles ou modifiées depuis l'instantané précédent
    Étant donné une page qui reçoit deux instantanés en direct du même agent
    Alors elle repère les noms nouveaux et ceux dont le type ou l'aperçu a changé
    Et elle ne repère rien sans instantané précédent
    Et les repères d'un tour ne passent pas au suivant
    Et un instantané en direct garde le détail ouvert
    Et la relecture au repos efface les repères

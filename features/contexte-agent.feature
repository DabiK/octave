# language: fr
Fonctionnalité: Contexte d'exécution des agents
  Scénario: chaque agent reçoit le modèle, la date et le dossier de travail effectifs
    Étant donné une session ouverte dans un sous-dossier d'un worktree Git
    Quand un worker travaille hors dépôt puis que le principal change de dossier et de modèle
    Alors chaque appel reçoit un seul bloc système avec le modèle, la date locale, le dossier, la racine et la présence de Git
    Et ce bloc reste hors de l'historique et ne contient aucun fuseau horaire

# language: fr
Fonctionnalité: Explorer et expérimenter depuis le REPL

  Scénario: le modèle choisit la taille d’un aperçu et relit une grande page sans modifier le défaut
    Étant donné une cellule dont la sortie dépasse 4 096 unités UTF-16
    Quand le modèle demande 16 000 unités pour la relire
    Alors la fin est visible et l’appel suivant reprend la limite par défaut

# language: fr
Fonctionnalité: Explorer et expérimenter depuis le REPL

  Scénario: le modèle choisit la taille d’un aperçu et relit une grande page sans modifier le défaut
    Étant donné une cellule dont la sortie dépasse 4 096 unités UTF-16
    Quand le modèle demande 16 000 unités pour la relire
    Alors la fin est visible et l’appel suivant reprend la limite par défaut

  Scénario: une branche isolée hérite des fichiers locaux et seule sa différence choisie revient au parent
    Étant donné un projet Git avec des modifications indexées, non indexées et des fichiers non suivis
    Quand le principal compare deux branches isolées puis en intègre une et abandonne l’autre
    Alors son index reste intact et les répertoires temporaires disparaissent

  Scénario: un conflit sur un fichier du parent empêche toute application de la branche
    Quand le même fichier change après le départ de la branche isolée
    Alors la fusion est refusée, la différence reste consultable et le tour nettoie la copie

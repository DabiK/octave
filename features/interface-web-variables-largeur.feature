# language: fr
Fonctionnalité: Largeur du détail des variables dans l'interface web
  Le panneau de droite de la vue Variables s'élargit vers la gauche pour lire une valeur longue en entier.
  Sa largeur se règle à la souris ou au clavier et reste dans le navigateur.

  Scénario: le détail des variables s'élargit vers la gauche et garde sa largeur
    Étant donné une page sans largeur enregistrée pour le détail des variables
    Quand l'utilisateur tire vers la gauche la poignée du détail ou la règle avec les flèches du clavier
    Alors le détail s'élargit et se resserre sans descendre sous 280 pixels, et laisse au moins 320 pixels à la liste si la zone le permet
    Et un appui sans glissement ne change rien
    Et sa largeur est gardée pour la prochaine ouverture ; un double-clic revient à la largeur d'origine

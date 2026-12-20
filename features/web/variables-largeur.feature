# language: fr
# Largeur du détail de la vue Variables : réglée par son bord gauche, à la souris ou au clavier, gardée dans le navigateur.
Fonctionnalité: Largeur du détail des variables
  Le détail de la vue Variables s'élargit vers la gauche pour lire une valeur longue en entier : son bord gauche se tire
  à la souris ou se règle aux flèches du clavier. Il ne descend pas sous 280 pixels et laisse au moins 320 pixels à la
  liste quand la place le permet. La largeur reste dans ce navigateur ; un double-clic sur le bord revient à la largeur
  d'origine, 420 pixels ou 40 % de la place.

  Scénario: le détail des variables s'élargit vers la gauche et garde sa largeur
    Étant donné le Python de la session qui contient :
      | nom      | type | aperçu         |
      | fichiers | list | <14 items> […] |
    Et l'interface ouverte sur la session
    Quand la fenêtre passe à 1600 pixels de large
    Et j'ouvre la vue des variables
    Et j'agrandis le panneau de session
    Alors le détail des variables mesure 420 pixels de large
    Quand j'appuie sur le bord du détail des variables sans le tirer
    Et la fenêtre passe à 1200 pixels de large
    Alors le détail des variables mesure 374 pixels de large
    Quand la fenêtre passe à 1600 pixels de large
    Et je tire le bord du détail des variables de 100 pixels vers la gauche
    Alors le détail des variables mesure 520 pixels de large
    Quand je tire le bord du détail des variables de 2000 pixels vers la gauche
    Alors la liste des variables mesure 320 pixels de large
    Quand je tire le bord du détail des variables de 2000 pixels vers la droite
    Alors le détail des variables mesure 280 pixels de large
    Quand j'appuie 2 fois sur la flèche gauche du clavier, sur le bord du détail des variables
    Alors le détail des variables mesure 328 pixels de large
    Quand je rouvre l'adresse simple de la page dans un nouvel onglet
    Et j'ouvre la vue des variables
    Et j'agrandis le panneau de session
    Alors le détail des variables mesure 328 pixels de large
    Quand je double-clique sur le bord du détail des variables
    Alors le détail des variables mesure 406 pixels de large
    Quand je rouvre l'adresse simple de la page dans un nouvel onglet
    Et j'ouvre la vue des variables
    Et j'agrandis le panneau de session
    Alors le détail des variables mesure 406 pixels de large
    Quand la fenêtre passe à 1000 pixels de large
    Et je tire le bord de la barre latérale de 216 pixels vers la droite
    Et je tire le bord du détail des variables de 400 pixels vers la gauche
    Alors le détail des variables mesure 280 pixels de large
    Et la liste des variables mesure 240 pixels de large

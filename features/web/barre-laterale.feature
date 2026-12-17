# language: fr
# Largeur de la barre latérale : réglée à la souris ou au clavier par son bord droit, gardée dans le navigateur.
Fonctionnalité: Largeur de la barre latérale
  Le bord droit de la barre latérale se tire pour l'élargir ou la resserrer, de 200 à 480 pixels ; il se règle aussi
  aux flèches du clavier. Le fil garde au moins 480 pixels. La largeur reste dans ce navigateur, et un double-clic
  sur le bord revient à la largeur d'origine.

  Scénario: la barre latérale se redimensionne et garde sa largeur
    Étant donné l'interface ouverte sur la session
    Alors la barre latérale mesure 264 pixels de large
    Quand je tire le bord de la barre latérale de 66 pixels vers la droite
    Alors la barre latérale mesure 330 pixels de large
    Quand je tire le bord de la barre latérale de 400 pixels vers la droite
    Alors la barre latérale mesure 480 pixels de large
    Quand la fenêtre passe à 900 pixels de large
    Alors la barre latérale mesure 420 pixels de large
    Quand la fenêtre passe à 1280 pixels de large
    Alors la barre latérale mesure 480 pixels de large
    Quand je tire le bord de la barre latérale de 600 pixels vers la gauche
    Alors la barre latérale mesure 200 pixels de large
    Quand j'appuie 2 fois sur la flèche droite du clavier, sur le bord de la barre latérale
    Alors la barre latérale mesure 232 pixels de large
    Quand je rouvre l'adresse simple de la page dans un nouvel onglet
    Alors la barre latérale mesure 232 pixels de large
    Quand je double-clique sur le bord de la barre latérale
    Alors la barre latérale mesure 264 pixels de large
    Quand je rouvre l'adresse simple de la page dans un nouvel onglet
    Alors la barre latérale mesure 264 pixels de large

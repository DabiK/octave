# language: fr
Fonctionnalité: Largeur de la barre latérale de l'interface web
  La barre latérale s'élargit ou se resserre à la souris ou au clavier. Sa largeur reste dans le navigateur.

  Scénario: la barre latérale se redimensionne et garde sa largeur
    Étant donné une page sans largeur enregistrée
    Quand l'utilisateur tire la poignée de la barre latérale ou la règle avec les flèches du clavier
    Alors la largeur suit, entre 200 et 480 pixels, et laisse au moins 480 pixels au fil
    Et elle est gardée pour la prochaine ouverture ; un double-clic revient à la largeur d'origine

# language: fr
Fonctionnalité: Marque de l'interface web
  Le symbole du logo d'Octave précède son nom dans la barre latérale, sur la page d'accès et au premier lancement. L'onglet du navigateur montre l'icône d'Octave.

  Scénario: le logo d'Octave accompagne son nom et suit le thème
    Étant donné la barre latérale, la page d'accès ou le premier lancement
    Quand la page affiche le nom d'Octave
    Alors le symbole du logo le précède, dans la couleur du texte du thème clair ou sombre
    Et il reste visible en mode contraste forcé, dans la couleur imposée au texte
    Et l'onglet du navigateur montre l'icône d'Octave, que le lanceur sert en PNG

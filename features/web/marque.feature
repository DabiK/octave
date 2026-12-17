# language: fr
# Marque d'Octave : son logo devant son nom partout où la page l'écrit, et son icône dans l'onglet du navigateur.
Fonctionnalité: Marque de la page
  Le logo d'Octave précède son nom dans la barre latérale, sur la page d'accès et au premier lancement, dans la
  couleur du texte du thème clair ou sombre ; quand le système impose ses couleurs en contraste forcé, il prend celle
  que le système impose au texte.
  L'onglet du navigateur montre l'icône d'Octave.

  Scénario: le logo d'Octave accompagne son nom et suit le thème
    Étant donné un système réglé en sombre
    Et l'interface ouverte sur la session
    Alors la barre latérale montre le logo d'Octave devant son nom, clair sur fond sombre
    Et l'onglet du navigateur montre l'icône d'Octave
    Quand le système passe en clair
    Alors la barre latérale montre le logo d'Octave devant son nom, foncé sur fond clair
    Quand le système impose ses couleurs en contraste forcé
    Alors en contraste forcé, la barre latérale montre le logo d'Octave devant son nom dans la couleur imposée au texte, foncé sur fond clair
    Quand j'ouvre l'adresse simple de la page dans un autre profil du navigateur
    Alors la page d'accès montre le logo d'Octave devant son nom, clair sur fond sombre
    Et l'onglet du navigateur montre l'icône d'Octave
    Quand le système impose ses couleurs en contraste forcé
    Alors en contraste forcé, la page d'accès montre le logo d'Octave devant son nom dans la couleur imposée au texte, clair sur fond sombre

  Scénario: le logo d'Octave accompagne son nom même quand un dossier s'appelle aussi Octave
    Étant donné un système réglé en sombre
    Et le dossier « Octave », ouvert le 2026-12-01 sans session
    Et l'interface ouverte sur la session
    Alors la barre latérale montre le logo d'Octave devant son nom, clair sur fond sombre

  Scénario: le premier lancement montre le logo d'Octave devant son nom
    Étant donné un système réglé en clair
    Et un moteur dont aucun fournisseur n'est connecté
    Quand j'ouvre l'interface pour un premier lancement
    Alors le premier lancement montre le logo d'Octave devant son nom, foncé sur fond clair
    Quand le système impose ses couleurs en contraste forcé
    Alors en contraste forcé, le premier lancement montre le logo d'Octave devant son nom dans la couleur imposée au texte, foncé sur fond clair

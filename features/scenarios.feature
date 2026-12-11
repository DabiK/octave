# language: fr
Fonctionnalité: Scénarios d'acceptation reliés aux tests
  Chaque scénario d'un fichier features/*.feature a un test node:test qui porte son titre exact.

  Scénario: un scénario sans test est signalé
    Étant donné un fichier .feature qui déclare un scénario
    Et aucun test ne porte son titre
    Quand on vérifie les scénarios
    Alors le scénario est listé comme sans test

  Scénario: un scénario relié à un test passe la vérification
    Étant donné un fichier .feature qui déclare un scénario
    Et un test porte son titre exact
    Quand on vérifie les scénarios
    Alors aucun scénario n'est listé

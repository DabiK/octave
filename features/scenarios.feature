# language: fr
Fonctionnalité: Scénarios d'acceptation reliés aux tests
  Chaque scénario d'un fichier features/*.feature a un test node:test actif qui porte son titre exact.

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

  Scénario: un titre en commentaire, ignoré ou plus long ne relie pas le scénario
    Étant donné un scénario dont le titre n'apparaît que dans un commentaire, un test.skip ou un titre plus long
    Quand on vérifie les scénarios
    Alors le scénario est listé comme sans test

  Scénario: un dossier sans scénario fait échouer la vérification
    Étant donné un dossier features vide ou absent
    Quand on vérifie les scénarios
    Alors la vérification échoue

  Scénario: un scénario en double est signalé
    Étant donné deux scénarios au même titre
    Quand on vérifie les scénarios
    Alors le doublon est listé

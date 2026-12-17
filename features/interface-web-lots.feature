# language: fr
Fonctionnalité: Lots partagés depuis l'interface web (lot G4)
  La page montre la coordination de l'équipe telle que le moteur la tient : tableaux de lots, droits sur les espaces,
  messages, progressions et rappels du tour. Le moteur la lit sans Python et ne livre aucune valeur d'espace partagé.

  Scénario: la page range la coordination et dit les échéances des rappels
    Étant donné une page qui reçoit une coordination
    Alors elle garde les lots, droits, messages et rappels lus
    Et elle dit l'échéance de chaque rappel avec les seules données du moteur
    Et une coordination mal formée garde seulement ses entrées valides

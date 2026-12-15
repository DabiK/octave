# language: fr
Fonctionnalité: Lots partagés depuis l'interface web (lot G4)
  La page montre la coordination de l'équipe telle que le moteur la tient : tableaux de lots, droits sur les espaces,
  messages, progressions et rappels du tour. Le moteur la lit sans Python et ne livre aucune valeur d'espace partagé.

  Scénario: le moteur livre la coordination de l'équipe sans valeur d'espace
    Étant donné une session dont le principal a créé un tableau de lots et un espace partagé
    Et un worker qui a des droits, un message et une progression
    Quand un client demande la coordination
    Alors il reçoit les lots avec leur état, leur propriétaire, leur version et leur titre
    Et les noms et versions des espaces, les droits, les messages et les progressions
    Et aucune valeur d'espace ni donnée de lot autre que le titre
    Et un autre client ne reçoit rien

  Scénario: la page range la coordination et dit les échéances des rappels
    Étant donné une page qui reçoit une coordination
    Alors elle garde les lots, droits, messages et rappels lus
    Et elle dit l'échéance de chaque rappel avec les seules données du moteur
    Et une coordination mal formée garde seulement ses entrées valides

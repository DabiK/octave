# language: fr
# Vue Lots de la page : la coordination de l'équipe telle que la personne la lit, échéances des rappels comprises.
Fonctionnalité: Lots partagés de l'équipe
  L'onglet Lots montre la coordination de l'équipe : tableaux de lots, espaces partagés, droits délégués aux workers,
  messages et progressions, rappels en attente avec leur échéance. Aucune valeur d'espace partagé n'y apparaît.

  Scénario: la page range la coordination et dit les échéances des rappels
    Étant donné une équipe où la session a lancé le worker « revue »
    Et le tableau de lots « jobs » de l'équipe :
      | lot | titre              | réservé par | version |
      | T1  | Vérifier les index |             | 1       |
      | T2  | Rejouer les tests  | session     | 2       |
    Et l'espace partagé « infos » de l'équipe en version 3
    Et les droits de « revue » sur les espaces de l'équipe :
      | espace | droit    |
      | jobs   | écriture |
      | infos  | ajout    |
    Et le message « Garder parse_sections. » de la session à « revue », reçu il y a 4 minutes
    Et la progression « Index vérifiés. » annoncée par « revue » à l'équipe
    Et le rappel « Relire le contrat » de la session dans 3 minutes
    Et le rappel « Voir T2 » de la session au changement du lot « T2 » de « jobs »
    Et le rappel « Conclure » de la session avant sa remise
    Et l'interface ouverte sur la session
    Quand j'ouvre la vue des lots
    Alors le panneau des lots montre le tableau « jobs » avec 1 réservé et 1 libre :
      | lot | titre              | état      | propriétaire | version |
      | T1  | Vérifier les index | available | —            | v1      |
      | T2  | Rejouer les tests  | reserved  | session      | v2      |
    Et le panneau des lots montre l'espace « infos » en version 3
    Et le panneau des lots montre les droits de « revue » : « jobs: write » et « infos: append »
    Et le panneau des lots montre le message « Garder parse_sections. » de la session à « revue », reçu il y a 4 minutes à une minute près
    Et le panneau des lots montre la progression « Index vérifiés. » de « revue »
    Et le panneau des lots dit que le rappel « Relire le contrat » de la session tombe dans 3 minutes à une minute près
    Et le panneau des lots dit que le rappel « Voir T2 » de la session tombe « when this space changes: jobs · T2 »
    Et le panneau des lots dit que le rappel « Conclure » de la session tombe « before handoff »

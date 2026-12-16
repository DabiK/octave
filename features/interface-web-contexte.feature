# language: fr
Fonctionnalité: Lecture du contexte depuis l'interface web
  La page dit ce que le modèle reçoit du principal : jetons utilisés et fenêtre, répartition par portion, et seuil du
  compactage automatique. Le moteur ne livre que des compteurs, jamais le contexte lui-même. Le total vient de l'usage du
  fournisseur quand il est connu ; la répartition est toujours une estimation.

  Scénario: la zone de saisie dit les jetons utilisés et la fenêtre du modèle
    Étant donné une page qui relit la jauge de contexte du principal
    Alors elle garde les jetons utilisés, la fenêtre, le pourcentage et l'origine de la mesure
    Et elle les écrit sous la forme « 117,9 k / 400 k · 29 % »
    Et la jauge d'un worker ne change rien
    Et une compaction terminée ramène la jauge à sa mesure d'après

  Scénario: le moteur répartit le contexte du principal en compteurs seulement
    Étant donné une session dont le principal a reçu une demande, exécuté une cellule et répondu
    Quand un client demande le contexte, y compris pendant un tour
    Alors il reçoit, pour chaque portion, un nombre estimé de jetons et un nombre d'éléments
    Et le total, la fenêtre et l'origine de la mesure
    Et aucun texte de l'invite, des messages ni des sorties
    Et un autre client ne reçoit rien
    Et un moteur qui n'offre pas cette lecture la refuse par un accusé négatif

  Scénario: la page range la répartition et la ramène au total mesuré
    Étant donné une page qui reçoit une répartition du contexte
    Alors elle ramène les portions estimées au total mesuré et ajoute l'espace libre
    Et elle dit que la répartition est une estimation
    Et une portion inconnue ou mal formée est écartée
    Et une autre session repart sans répartition

  Scénario: le seuil de compactage automatique se règle pour la session
    Étant donné une session dont la compaction est active
    Quand le seuil de compactage est abaissé entre deux tours
    Alors les réglages publiés annoncent le seuil choisi, le seuil d'origine et la fenêtre du modèle
    Et la jauge garde la fenêtre du modèle
    Et le tour suivant compacte dès ce seuil
    Et le réglage est refusé pendant un tour et pour une valeur invalide
    Et une session sans compaction annonce qu'elle n'a pas de seuil à régler

  Scénario: le seuil de compactage préféré vaut pour les sessions suivantes
    Étant donné un seuil de compactage enregistré dans les préférences
    Alors une nouvelle session compacte dès ce seuil, borné par la fenêtre de son modèle
    Et une valeur nulle retire la préférence
    Et une préférence illisible ou trop basse est ignorée
    Et la page propose des paliers sous le seuil d'origine

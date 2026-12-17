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

  Scénario: la page range la répartition et la ramène au total mesuré
    Étant donné une page qui reçoit une répartition du contexte
    Alors elle ramène les portions estimées au total mesuré et ajoute l'espace libre
    Et elle dit que la répartition est une estimation
    Et une portion inconnue ou mal formée est écartée
    Et une autre session repart sans répartition

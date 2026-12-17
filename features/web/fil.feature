# language: fr
Fonctionnalité: Fil de la session
  La page suit la session de son moteur. Un message part de la zone de saisie, et le fil montre la demande,
  les cellules exécutées et la réponse de l'agent, chacune une seule fois.

  Scénario: un message envoyé reçoit sa cellule et sa réponse dans le fil
    Étant donné un agent qui exécute une cellule affichant « 42 » puis répond « La réponse est 42. »
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Combien ? »
    Alors le fil montre mon message « Combien ? »
    Et le fil montre la cellule 1 terminée
    Et le fil montre la réponse « La réponse est 42. »
    Et la session est de nouveau au repos

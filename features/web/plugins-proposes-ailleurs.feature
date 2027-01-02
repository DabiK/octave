# language: fr
Fonctionnalité: Un plugin proposé là où la page ne peut pas l'ajouter
  Une page ouverte sans le service local d'Octave ne gère pas les plugins : elle donne la commande à lancer.

  Scénario: lire la commande à lancer quand la page ne gère pas les plugins
    Étant donné un agent qui propose « https://mcp.linear.app/mcp », puis répond « Réponse : » suivi de ma décision
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Mes tickets »
    Alors la conversation propose « Connect Linear? »
    Et la proposition prévient « octave plugins add https://mcp.linear.app/mcp »
    Et la proposition n'a pas de bouton « Connect »
    Quand je réponds « It is connected » à la proposition
    Alors le fil montre la réponse « Réponse : It is connected »

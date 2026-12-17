# language: fr
Fonctionnalité: Sous-agents de la session
  La barre latérale liste, sous la session, chaque agent qu'elle a lancé, avec son état ou son nombre de cellules,
  plus en retrait à chaque niveau de délégation. Le fil montre chaque délégation avec le modèle du worker, puis sa remise.
  Un clic sur un worker ouvre sa conversation, à part du fil de la session et sans zone de saisie.

  Scénario: la barre latérale et le fil suivent chaque agent délégué jusqu'à sa fin
    Étant donné un principal qui lance pendant son tour :
      | agent         | lancé par     | sorte      | modèle           |
      | revue-contrat | principal     | délégation | openai/gpt-mini  |
      | essai-parseur | principal     | branche    | openai/gpt-essai |
      | sous-lecture  | revue-contrat | délégation | openai/gpt-mini  |
    Et l'agent « revue-contrat » qui exécute une cellule pendant ce tour
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Relis le contrat »
    Alors la barre latérale montre sous la session « revue-contrat », « essai-parseur » et « sous-lecture »
    Et la barre latérale montre « sous-lecture » plus en retrait que « revue-contrat »
    Et la barre latérale montre « revue-contrat » à « 1 cellule »
    Et la barre latérale montre « essai-parseur » à « en cours »
    Et le fil montre la délégation à « revue-contrat » sur le modèle « openai/gpt-mini »
    Et le fil montre la branche « essai-parseur » ouverte
    Quand l'agent « revue-contrat » remet un travail complet avec les vérifications « pytest » et « ruff », et « documenter » à suivre
    Et l'agent « essai-parseur » échoue
    Alors la barre latérale montre « revue-contrat » à « terminé »
    Et la barre latérale montre « essai-parseur » à « échec »
    Et la remise de « revue-contrat » dit « remise complète · 2 vérifications déclarées »
    Et la remise de « revue-contrat » dit « À suivre : documenter »
    Et la remise de « essai-parseur » dit « essai-parseur a échoué »

  Scénario: la conversation d'un worker s'ouvre à part du fil de la session
    Étant donné un principal qui délègue à « analyste » la consigne « Lis src/ et résume »
    Et l'agent « analyste » qui exécute une cellule, délègue à « petit », puis répond « Trois modules. »
    Et un principal qui répond ensuite « Analyse terminée. »
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Analyse le dépôt »
    Et j'ouvre l'agent « analyste » dans la barre latérale
    Alors la page titre la conversation « Analyse le dépôt › analyste »
    Et le fil affiché montre dans l'ordre :
      | entrée     | texte              |
      | consigne   | Lis src/ et résume |
      | cellule    | 1                  |
      | délégation | petit              |
      | remise     | petit              |
      | réponse    | Trois modules.     |
    Et la conversation de « analyste » remplace la zone de saisie par un bandeau
    Quand je reviens au fil de la session par le bandeau du worker
    Alors le fil affiché montre dans l'ordre :
      | entrée     | texte              |
      | message    | Analyse le dépôt   |
      | délégation | analyste           |
      | remise     | analyste           |
      | réponse    | Analyse terminée.  |
    Et la session est de nouveau au repos

# language: fr
Fonctionnalité: Sous-agents de la session
  Les sous-agents actifs apparaissent au-dessus de la saisie. Le panneau Agents conserve leurs conversations
  et leurs remises. La barre des sessions reste réservée aux conversations principales.

  Scénario: la capsule et le panneau suivent chaque agent délégué jusqu'à sa fin
    Étant donné un principal qui lance pendant son tour :
      | agent         | lancé par     | sorte      | modèle           |
      | revue-contrat | principal     | délégation | openai/gpt-mini  |
      | essai-parseur | principal     | branche    | openai/gpt-essai |
      | sous-lecture  | revue-contrat | délégation | openai/gpt-mini  |
    Et l'agent « revue-contrat » qui exécute une cellule pendant ce tour
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Relis le contrat »
    Et je clique sur la capsule des agents
    Alors le panneau liste « revue-contrat », « essai-parseur » et « sous-lecture »
    Et le panneau indique que « sous-lecture » vient de « revue-contrat »
    Et le panneau montre une cellule pour « revue-contrat »
    Et le panneau montre « essai-parseur » à « Running »
    Et le fil montre la délégation à « revue-contrat » sur le modèle « openai/gpt-mini »
    Et le fil montre la branche « essai-parseur » ouverte
    Quand l'agent « revue-contrat » remet un travail complet avec les vérifications « pytest » et « ruff », et « documenter » à suivre
    Et l'agent « essai-parseur » échoue
    Alors le panneau montre « revue-contrat » à « Finished »
    Et le panneau montre « essai-parseur » à « Failed »
    Et la remise de « revue-contrat » dit « complete handoff · 2 reported checks »
    Et la remise de « revue-contrat » dit « Up next: documenter »
    Et la remise de « essai-parseur » dit « essai-parseur failed »

  Scénario: la conversation d'un worker s'ouvre à part du fil de la session
    Étant donné un principal qui délègue à « analyste » la consigne « Lis src/ et résume »
    Et l'agent « analyste » qui exécute une cellule, délègue à « petit », puis répond « Trois modules. »
    Et un principal qui répond ensuite « Analyse terminée. »
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Analyse le dépôt »
    Et j'ouvre l'agent « analyste » dans le panneau Agents
    Alors le panneau titre la conversation « analyste »
    Et le fil affiché montre dans l'ordre :
      | entrée     | texte              |
      | consigne   | Lis src/ et résume |
      | cellule    | 1                  |
      | délégation | petit              |
      | remise     | petit              |
      | réponse    | Trois modules.     |
    Et la conversation de « analyste » reste en lecture seule à côté de la saisie
    Quand je ferme le panneau des agents
    Alors le fil affiché montre dans l'ordre :
      | entrée     | texte              |
      | message    | Analyse le dépôt   |
      | délégation | analyste           |
      | remise     | analyste           |
      | réponse    | Analyse terminée.  |
    Et la session est de nouveau au repos

  Scénario: la capsule disparaît sans fermer la lecture et le résultat reste accessible depuis Agents
    Étant donné un principal qui délègue à « vérification-du-dernier-siège-disponible-et-des-annulations-sur-deux-sessions-simultanées » la consigne « Teste la concurrence »
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Vérifie les réservations »
    Alors la capsule affiche en entier le nom du premier agent
    Quand je clique sur la capsule des agents
    Et je consulte le premier agent du panneau
    Et je garde le brouillon « Et le délai ? » dans la session
    Et le premier agent remet un résultat partiel structuré
    Alors la conversation de l'agent affiche le résultat partiel mis en forme
    Et la capsule des agents disparaît et le brouillon « Et le délai ? » reste disponible
    Quand je ferme le panneau des agents
    Et je choisis la vue Agents
    Et je consulte le premier agent du panneau
    Alors la conversation de l'agent affiche le résultat partiel mis en forme

  Scénario: une remise libre en Markdown se relit depuis le fil après rechargement
    Étant donné un principal qui délègue à « lecture » la consigne « Lis le guide »
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Résume le guide »
    Et le premier agent remet du texte en Markdown
    Et j'ouvre la conversation depuis la remise de « lecture »
    Alors le résultat affiche en gras « Installation terminée »
    Quand je recharge l'onglet de la page
    Alors le résultat affiche en gras « Installation terminée »
    Et le panneau titre la conversation « lecture »

  Scénario: un agent gardé ouvert reçoit une seconde consigne sans écraser sa première remise
    Étant donné un principal qui délègue à « lecteur » la consigne « Lis la première partie »
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Lis en deux temps »
    Et j'ouvre l'agent « lecteur » dans le panneau Agents
    Et le premier agent remet « Première partie » en restant disponible
    Alors le résultat affiche en gras « Première partie »
    Quand le premier agent reçoit une nouvelle consigne « Lis la suite »
    Alors la capsule affiche en entier le nom du premier agent
    Quand le premier agent remet « Seconde partie » en restant disponible
    Alors le chat conserve les deux remises « Première partie » et « Seconde partie » dans cet ordre

  Scénario: le principal a répondu et le tour reste ouvert tant que ses agents travaillent
    Étant donné un principal qui délègue à « analyste » la consigne « Lis src/ »
    Et un principal qui délègue à « testeur » la consigne « Lance les tests »
    Et un principal qui répond longuement de « Ils sont lancés » à « Je vous préviens. », puis attend ses agents
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Analyse et teste »
    Alors le fil montre une seule réponse complète, de « Ils sont lancés » à « Je vous préviens. »
    Et le fil annonce « analyste and testeur are working… » à la place de « Thinking… »
    Quand l'agent « analyste » remet un travail complet avec les vérifications « pytest » et « ruff », et « documenter » à suivre
    Et le modèle du principal est rappelé
    Et l'agent « testeur » exécute une cellule
    Alors le fil annonce « Thinking… » à la place de « testeur is working… »
    Quand le principal répond « L'analyse est prête. »
    Alors le fil annonce « testeur is working… » à la place de « Thinking… »
    Quand je recharge la page pendant le tour
    Alors le fil annonce « testeur is working… » à la place de « Thinking… »

  Scénario: descendre dans les délégations d’un agent puis remonter à sa conversation
    Étant donné un principal qui lance pendant son tour :
      | agent    | lancé par | sorte      | modèle          |
      | backend  | principal | délégation | openai/gpt-mini |
      | frontend | principal | délégation | openai/gpt-mini |
      | api      | backend   | délégation | openai/gpt-mini |
      | tests    | backend   | délégation | openai/gpt-mini |
      | styles   | frontend  | délégation | openai/gpt-mini |
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Prépare la livraison »
    Et j'ouvre l'agent « backend » dans le panneau Agents
    Alors ses seuls sous-agents sont « api » et « tests »
    Quand l'agent « tests » échoue
    Alors son sous-agent « tests » est à « Failed »
    Quand je descends dans la conversation du sous-agent « api »
    Alors le panneau titre la conversation « api »
    Et le chemin des agents indique « backend » comme parent
    Quand je recharge la page pendant le tour
    Et je remonte à l'agent « backend »
    Alors le panneau titre la conversation « backend »
    Et ses seuls sous-agents sont « api » et « tests »

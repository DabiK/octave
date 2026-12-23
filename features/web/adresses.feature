# language: fr
# Adresses de la page : chaque vue a la sienne, le rechargement la garde, Précédent et Suivant y circulent.
Fonctionnalité: Adresses de la page
  Chaque vue de la page a son adresse : /sessions/{id} pour le fil de la session, /sessions/{id}/agents/{agent}
  pour la conversation d'un sous-agent, /sessions/{id}/cells pour les cellules, /sessions/new pour l'accueil et
  /settings pour les réglages. Recharger la page garde la vue, et Précédent ou Suivant passent d'une vue à l'autre.
  En changeant de session vivante, je garde la barre des conversations et je rejoins le moteur choisi.
  Les anciennes adresses en ?moteur= mènent à l'adresse de leur session.

  Scénario: l'adresse de la page nomme sa session
    Étant donné l'interface ouverte sur la session
    Alors l'adresse de la page est celle du fil de la session

  Scénario: recharger garde la vue des cellules et la cellule ouverte
    Étant donné ces cellules déjà exécutées dans la session :
      | code                | sortie |
      | print("un")         | un     |
      | print("deux")       | deux   |
    Et l'interface ouverte sur la session
    Quand j'ouvre la cellule 2 dans la vue des cellules
    Alors l'adresse de la page est celle de la cellule 2 de la session
    Quand je recharge l'onglet de la page
    Alors la vue des cellules montre ouverte la cellule 2

  Scénario: Précédent et Suivant passent du fil aux cellules puis aux réglages
    Étant donné l'interface ouverte sur la session
    Quand j'ouvre la vue des cellules
    Et j'ouvre les réglages des fournisseurs
    Et je reviens en arrière dans le navigateur
    Alors la vue des cellules est affichée
    Quand je reviens en arrière dans le navigateur
    Alors le fil de la session est affiché
    Quand j'avance dans le navigateur
    Alors la vue des cellules est affichée

  Scénario: recharger garde la conversation d'un sous-agent
    Étant donné un principal qui délègue à « analyste » la consigne « Lis src/ et résume »
    Et l'agent « analyste » qui exécute une cellule, délègue à « petit », puis répond « Trois modules. »
    Et un principal qui répond ensuite « Analyse terminée. »
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Analyse le dépôt »
    Et j'ouvre l'agent « analyste » dans le panneau Agents
    Alors l'adresse de la page est celle de l'agent « analyste » de la session
    Quand je recharge l'onglet de la page
    Alors le panneau titre la conversation « analyste »

  Scénario: les réglages ont leur adresse, section comprise
    Étant donné l'interface ouverte sur la session
    Quand j'ouvre les réglages de la sandbox
    Alors l'adresse de la page est « /settings/sandbox »
    Quand je recharge l'onglet de la page
    Alors les réglages sont ouverts sur la section « Subagent sandbox »

  Scénario: l'accueil a son adresse
    Étant donné l'interface ouverte sur la session
    Quand j'ouvre l'accueil
    Alors l'adresse de la page est « /sessions/new »
    Quand je recharge l'onglet de la page
    Alors l'accueil est affiché

  Scénario: Précédent après un rechargement des réglages revient à la session de l'onglet
    Étant donné une autre session « Revue du parseur » servie par un second moteur du lanceur
    Et l'interface ouverte sur la session
    Quand j'ouvre la session « Revue du parseur » dans la liste des sessions
    Alors l'onglet est en direct sur la session « Revue du parseur »
    Quand j'ouvre les réglages des fournisseurs
    Et je recharge l'onglet de la page
    Et je reviens en arrière dans le navigateur
    Alors l'onglet est en direct sur la session « Revue du parseur »

  Scénario: une seconde fenêtre garde sa session en rechargeant ses réglages
    Étant donné une autre session « Revue du parseur » servie par un second moteur du lanceur
    Et l'interface ouverte sur la session
    Quand une autre fenêtre s'ouvre sur la session « Revue du parseur »
    Alors l'onglet est en direct sur la session « Revue du parseur »
    Quand j'ouvre les réglages des fournisseurs
    Et je recharge l'onglet de la page
    Alors les réglages sont ouverts sur la section « Providers »
    Et la session de la fenêtre reste « Revue du parseur » dans la barre latérale
    Quand je reviens en arrière dans le navigateur
    Alors l'onglet est en direct sur la session « Revue du parseur »

  Scénario: une ancienne adresse en ?moteur= mène à l'adresse de la session
    Étant donné l'interface ouverte sur la session
    Quand j'ouvre l'ancienne adresse en ?moteur= de la page dans le même onglet
    Alors l'adresse de la page est celle du fil de la session
    Et le fil de la session est affiché

  Scénario: l'adresse d'une session passée la relit, même après un rechargement
    Étant donné une session passée « Résume le dépôt » du dossier « projet », qui a répondu « Trois modules. »
    Et l'interface ouverte sur la session
    Quand je déplie le dossier « projet » dans la liste des sessions
    Et j'ouvre la session « Résume le dépôt » dans la liste des sessions
    Alors l'adresse de la page est celle de la session « Résume le dépôt »
    Quand je recharge l'onglet de la page
    Alors la session passée « Résume le dépôt » montre le message « Résume le dépôt » et la réponse « Trois modules. »

  Scénario: l'adresse d'une session reprise mène à la session qui la continue
    Étant donné une session passée « Résume le dépôt » du dossier « dossier de la page », qui a répondu « Trois modules. »
    Et la session de la page reprend la session « Résume le dépôt », avec 2 variables Python restaurées
    Et l'interface ouverte sur la session
    Quand j'ouvre l'adresse de la session « Résume le dépôt » dans le même onglet
    Alors l'adresse de la page est celle du fil de la session
    Et la session s'intitule « Résume le dépôt »

  Scénario: une adresse inconnue le dit et ramène à la session
    Étant donné l'interface ouverte sur la session
    Quand j'ouvre l'adresse « /sessions/inconnue/xyz » dans le même onglet
    Alors la page dit que cette adresse est inconnue
    Quand je reviens à la session depuis l'avis d'adresse inconnue
    Alors l'adresse de la page est celle du fil de la session
    Et le fil de la session est affiché

  Scénario: changer de moteur conserve la barre des conversations et isole les brouillons
    Étant donné la session de la page « Analyse du parseur »
    Et une autre session « Revue du parseur » servie par un second moteur du lanceur
    Et l'interface ouverte sur la session
    Quand je garde le brouillon « Brouillon A » dans la session
    Et je cherche « parseur » dans la liste des sessions
    Et je repère la barre des conversations
    Et j'ouvre la session « Revue du parseur » dans la liste des sessions
    Alors l'onglet est en direct sur la session « Revue du parseur »
    Et la barre des conversations reste en place avec la recherche « parseur »
    Et la zone de saisie est vide
    Quand je garde le brouillon « Brouillon B » dans la session
    Et je reviens en arrière dans le navigateur
    Alors l'onglet est en direct sur la session « Analyse du parseur »
    Et la barre des conversations reste en place avec la recherche « parseur »
    Et la zone de saisie contient « Brouillon A »
    Quand j'avance dans le navigateur
    Alors l'onglet est en direct sur la session « Revue du parseur »
    Et la barre des conversations reste en place avec la recherche « parseur »
    Et la zone de saisie contient « Brouillon B »
    Quand j'envoie le message « Sur le second moteur »
    Alors le fil montre la réponse « Réponse à Sur le second moteur »

# language: fr
# Liste « Sessions » de la barre latérale : dossiers, sous-agents, recherche, et relecture d'une session passée.
Fonctionnalité: Sessions dans la barre latérale
  La barre latérale range les sessions par dossier. Le panneau Agents permet de consulter les sous-agents
  de la session ouverte, y compris en relecture. La recherche garde les sessions dont
  le titre ou le nom du dossier contient chacun des mots tapés, sans tenir compte des majuscules ni des accents.
  Un clic sur une session passée la relit depuis son journal, sans lancer de moteur, avec un bouton pour la
  reprendre. Reprendre une session continue sa conversation : la page montre le fil des sessions reprises
  au-dessus du sien, et la barre latérale n'en garde qu'une ligne.

  Scénario: régler le tri et l’affichage depuis le titre ou le bouton des sessions
    Étant donné la session de la page « Projet en cours »
    Et ces sessions connues du lanceur :
      | session | dossier            | début      |
      | Zeste   | dossier de la page | 2026-12-10 |
      | Abricot | carnet             | 2026-12-09 |
      | Citron  | dossier de la page | 2026-12-08 |
    Et l'interface ouverte sur la session
    Alors les filtres des sessions ne prennent pas de place sous le titre
    Quand je choisis « Collapse all » par clic droit sur le titre des sessions
    Alors la liste des sessions ne montre plus aucune session
    Quand je choisis « Expand all » dans les options des sessions
    Alors la liste des sessions ne montre que « Zeste, Citron, Projet en cours, Abricot »
    Quand je choisis « Group by folder » dans les options des sessions
    Alors la liste des sessions ne montre que « Zeste, Abricot, Citron, Projet en cours »
    Quand je choisis « Title A–Z » par clic droit sur le titre des sessions
    Alors la liste des sessions ne montre que « Abricot, Citron, Projet en cours, Zeste »
    Quand je choisis « Group by folder » dans les options des sessions
    Alors la liste des sessions ne montre que « Citron, Projet en cours, Zeste, Abricot »

  Scénario: garder le nom en cours de saisie en changeant de regroupement
    Étant donné la session de la page « Projet en cours »
    Et l'interface ouverte sur la session
    Quand je saisis « Brouillon » comme nom de la session « Projet en cours » sans valider
    Et je choisis « Group by folder » dans les options des sessions
    Alors le nom de session en cours de saisie est « Brouillon »
    Quand je valide le nom de la session de la page sans réponse immédiate du lanceur
    Et je choisis « Group by folder » dans les options des sessions
    Alors le champ du nom reste désactivé pendant l’enregistrement
    Quand le lanceur confirme le renommage de la session de la page
    Alors la liste des sessions ne montre que « Brouillon »

  Scénario: le retour aux dossiers garde visible la session en cours de renommage
    Étant donné la session de la page « Projet en cours »
    Et une session passée « Notes » du dossier « carnet », qui a répondu « Noté. »
    Et l'interface ouverte sur la session
    Quand je choisis « Group by folder » dans les options des sessions
    Et je saisis « Brouillon » comme nom de la session « Notes » sans valider
    Et je choisis « Group by folder » dans les options des sessions
    Alors le nom de session en cours de saisie est « Brouillon »

  Scénario: archiver un seul fil par clic droit puis le restaurer au clavier
    Étant donné la session de la page « Projet en cours »
    Et une session passée « Notes de réunion » du dossier « dossier de la page », qui a répondu « Notes prises. »
    Et l'interface ouverte sur la session
    Quand je choisis « Archive » sur la session « Notes de réunion » par un clic droit
    Alors la liste des sessions ne montre que « Projet en cours »
    Et le clavier revient au bouton de recherche des sessions
    Quand j'affiche les sessions archivées dans la barre latérale
    Alors la liste des sessions ne montre que « Notes de réunion »
    Quand je choisis « Restore » sur la session « Notes de réunion » par le menu clavier
    Alors la liste des sessions ne montre plus aucune session
    Quand j'affiche les sessions non archivées dans la barre latérale
    Alors la liste des sessions contient exactement « Projet en cours, Notes de réunion »
    Quand je choisis « Delete » sur la session « Notes de réunion » par un clic droit
    Et j'annule la suppression des sessions sélectionnées
    Alors la liste des sessions contient exactement « Projet en cours, Notes de réunion »

  Scénario: archiver, restaurer et supprimer des sessions depuis la barre latérale
    Étant donné la session de la page « Projet en cours »
    Et une session passée « Notes de réunion » du dossier « dossier de la page », qui a répondu « Notes prises. »
    Et une session passée « Ancien brouillon » du dossier « dossier de la page », qui a répondu « Brouillon prêt. »
    Et une session passée « Essai de mise en page » du dossier « dossier de la page », qui a répondu « Essai terminé. »
    Et l'interface ouverte sur la session
    Quand je sélectionne les sessions « Notes de réunion, Ancien brouillon, Essai de mise en page » dans la barre latérale
    Alors la barre latérale indique 3 sessions sélectionnées
    Quand je choisis « Archive selected » sur la session « Notes de réunion » par un clic droit
    Alors la liste des sessions ne montre que « Projet en cours »
    Quand je recharge l'onglet de la page
    Alors la liste des sessions ne montre que « Projet en cours »
    Quand j'affiche les sessions archivées dans la barre latérale
    Alors la liste des sessions contient exactement « Notes de réunion, Ancien brouillon, Essai de mise en page »
    Quand je sélectionne les sessions « Notes de réunion » dans la barre latérale
    Et je restaure les sessions sélectionnées
    Alors la liste des sessions contient exactement « Ancien brouillon, Essai de mise en page »
    Quand je sélectionne les sessions « Ancien brouillon, Essai de mise en page » dans la barre latérale
    Et je demande la suppression des sessions sélectionnées
    Et j'annule la suppression des sessions sélectionnées
    Alors la liste des sessions contient exactement « Ancien brouillon, Essai de mise en page »
    Quand je sélectionne les sessions « Ancien brouillon, Essai de mise en page » dans la barre latérale
    Et je demande la suppression des sessions sélectionnées
    Et je confirme la mise à la corbeille des sessions sélectionnées
    Alors la liste des sessions ne montre plus aucune session
    Quand j'affiche les sessions non archivées dans la barre latérale
    Alors la liste des sessions contient exactement « Projet en cours, Notes de réunion »
    Quand je recharge l'onglet de la page
    Et j'affiche la corbeille dans la barre latérale
    Alors la liste des sessions contient exactement « Ancien brouillon, Essai de mise en page »
    Quand je sélectionne les sessions « Ancien brouillon » dans la barre latérale
    Et je restaure les sessions sélectionnées
    Alors la liste des sessions ne montre que « Essai de mise en page »
    Quand j'affiche les sessions non archivées dans la barre latérale
    Alors la liste des sessions contient exactement « Projet en cours, Notes de réunion, Ancien brouillon »

  Scénario: renommer la session de la page et retrouver son nom après rechargement
    Étant donné la session de la page « Audit du dépôt »
    Et l'interface ouverte sur la session
    Quand je renomme la session « Audit du dépôt » en « Préparer la sortie » dans la liste des sessions
    Alors la liste des sessions ne montre que « Préparer la sortie »
    Quand je recharge l'onglet de la page
    Alors la liste des sessions ne montre que « Préparer la sortie »

  Scénario: renommer une session passée sans changer son premier message
    Étant donné une session passée « Résume le dépôt » du dossier « projet », qui a répondu « Trois modules. »
    Et l'interface ouverte sur la session
    Quand je déplie le dossier « projet » dans la liste des sessions
    Et je renomme la session « Résume le dépôt » en « Architecture » dans la liste des sessions
    Et je cherche « architecture » dans la liste des sessions
    Alors la liste des sessions ne montre que « Architecture »
    Quand j'ouvre la session « Architecture » dans la liste des sessions
    Alors la session passée « Architecture » montre le message « Résume le dépôt » et la réponse « Trois modules. »

  Scénario: masquer une session pendant le renommage annule la saisie
    Étant donné la session de la page « Audit du dépôt »
    Et l'interface ouverte sur la session
    Quand je saisis « Brouillon » comme nom de la session « Audit du dépôt » sans valider
    Et je cherche « introuvable » dans la liste des sessions
    Et je vide la recherche de la liste des sessions
    Alors la liste des sessions ne montre que « Audit du dépôt »

  Scénario: la page relit une session passée depuis son journal sans lancer de moteur
    Étant donné une session passée « Résume le dépôt » du dossier « projet », qui a répondu « Trois modules. »
    Et le reçu du message « Résume le dépôt » avant la première sauvegarde
    Et l'interface ouverte sur la session
    Quand je déplie le dossier « projet » dans la liste des sessions
    Et j'ouvre la session « Résume le dépôt » dans la liste des sessions
    Alors la session passée « Résume le dépôt » montre le message « Résume le dépôt » et la réponse « Trois modules. »
    Et la session passée propose un brouillon sans envoi et le bouton « Resume this session »

  Scénario: envoyer depuis un journal sain reprend le fil une seule fois, même après rechargement
    Étant donné une session passée « Teste le service » du dossier « projet », qui a répondu « Tout est prêt. »
    Et la session passée « Teste le service » a une sauvegarde complète
    Et l'interface ouverte sur la session
    Quand je déplie le dossier « projet » dans la liste des sessions
    Et j'ouvre la session « Teste le service » dans la liste des sessions
    Et je prépare le brouillon « Vérifie aussi la suite » dans le journal
    Et je recharge l'onglet de la page
    Alors le journal conserve le brouillon « Vérifie aussi la suite » sans le publier
    Quand j'envoie le brouillon depuis le journal
    Alors le fil montre la réponse « Réponse à Vérifie aussi la suite »
    Et le fil montre, avant la reprise, le message « Teste le service » et la réponse « Tout est prêt. »
    Quand je recharge l'onglet de la page
    Alors le fil montre mon message « Vérifie aussi la suite »
    Et le fil montre la réponse « Réponse à Vérifie aussi la suite »

  Scénario: le journal remplace le direct arrêté et garde la saisie si le lien de reprise se perd
    Étant donné la session de la page « Teste le service »
    Et l'interface ouverte sur la session
    Quand la session affichée s'arrête après sa sauvegarde
    Et je prépare le brouillon « Relire le projet » dans le journal
    Et la réponse du lanceur se perd après le démarrage du moteur
    Et j'envoie le brouillon depuis le journal
    Alors le journal signale la coupure de la reprise
    Quand je recharge l'onglet de la page
    Alors la zone de saisie contient « Relire le projet »

  Scénario: la perte du lien de reprise ne perd pas la saisie au rechargement
    Étant donné une session passée « Teste le service » du dossier « projet », qui a répondu « Tout est prêt. »
    Et la session passée « Teste le service » a une sauvegarde complète
    Et l'interface ouverte sur la session
    Quand je déplie le dossier « projet » dans la liste des sessions
    Et j'ouvre la session « Teste le service » dans la liste des sessions
    Et je prépare le brouillon « Relire le projet » dans le journal
    Et la réponse du lanceur se perd après le démarrage du moteur
    Et j'envoie le brouillon depuis le journal
    Alors le journal signale la coupure de la reprise
    Quand je recharge l'onglet de la page
    Alors la zone de saisie contient « Relire le projet »

  Scénario: la fenêtre refusée retrouve sa propre saisie après la reprise par une autre fenêtre
    Étant donné une session passée « Teste le service » du dossier « projet », qui a répondu « Tout est prêt. »
    Et la session passée « Teste le service » a une sauvegarde complète
    Et l'interface ouverte sur la session
    Quand je déplie le dossier « projet » dans la liste des sessions
    Et j'ouvre la session « Teste le service » dans la liste des sessions
    Et je prépare le brouillon « Relire le projet » dans le journal
    Et une deuxième fenêtre reprend le même journal et envoie « Utilise ma version »
    Et j'envoie le brouillon depuis le journal
    Alors le journal signale que le fil a changé
    Quand je recharge l'onglet de la page
    Alors la zone de saisie contient « Relire le projet »
    Et le fil montre la réponse « Réponse à Utilise ma version »

  Scénario: un refus après ouverture du moteur laisse le texte dans le brouillon de la suite après rechargement
    Étant donné une session passée « Teste le service » du dossier « projet », qui a répondu « Tout est prêt. »
    Et la session passée « Teste le service » a une sauvegarde complète
    Et le modèle de la session reprise est inaccessible
    Et l'interface ouverte sur la session
    Quand je déplie le dossier « projet » dans la liste des sessions
    Et j'ouvre la session « Teste le service » dans la liste des sessions
    Et je prépare le brouillon « Ne perds pas ceci » dans le journal
    Et j'envoie le brouillon depuis le journal
    Alors le journal signale que le message n'est pas parti
    Et le journal conserve le brouillon « Ne perds pas ceci » sans le publier
    Quand je recharge l'onglet de la page
    Alors la zone de saisie contient « Ne perds pas ceci »

  Scénario: si le fil a changé, le premier envoi laisse le brouillon et le choix de reprendre
    Étant donné une session passée « Teste le service » du dossier « projet », qui a répondu « Tout est prêt. »
    Et la session passée « Teste le service » a une sauvegarde complète
    Et le lanceur refuse la reprise car le fil a changé
    Et l'interface ouverte sur la session
    Quand je déplie le dossier « projet » dans la liste des sessions
    Et j'ouvre la session « Teste le service » dans la liste des sessions
    Et je prépare le brouillon « Garde ceci » dans le journal
    Et j'envoie le brouillon depuis le journal
    Alors le journal signale que le fil a changé
    Et le journal conserve le brouillon « Garde ceci » sans le publier

  Scénario: une session reprise continue la conversation de la session d'origine
    Étant donné une session passée « Résume le dépôt » du dossier « dossier de la page », qui a exécuté la cellule « analyser() » puis répondu « Trois modules. »
    Et la session de la page reprend la session « Résume le dépôt », avec 2 variables Python restaurées
    Et l'interface ouverte sur la session
    Alors le fil montre, avant la reprise, le message « Résume le dépôt » et la réponse « Trois modules. »
    Quand je déplie la cellule 1 d'avant la reprise
    Alors la cellule 1 d'avant la reprise montre son code « analyser() », sans lien vers Cellules
    Et la session s'intitule « Résume le dépôt »
    Et la liste des sessions montre dans le dossier de la page :
      | Résume le dépôt |
    Quand j'envoie le message « Ajoute les tests »
    Alors le fil montre, dans cet ordre :
      | Résume le dépôt                                                                             |
      | Trois modules.                                                                              |
      | Session resumed · 1 turn and 2 messages recovered · Python restarted, 2 variables restored. |
      | Ajoute les tests                                                                            |
      | Réponse à Ajoute les tests                                                                  |

  Scénario: une conversation reprise se relit d'un seul tenant depuis la barre latérale
    Étant donné une session passée « Résume le dépôt » du dossier « projet », qui a répondu « Trois modules. »
    Et une reprise passée de la session « Résume le dépôt » du dossier « projet », où j'ai demandé « Ajoute les tests » et l'agent a répondu « Tests ajoutés. »
    Et l'interface ouverte sur la session
    Quand je déplie le dossier « projet » dans la liste des sessions
    Alors la liste des sessions montre dans le dossier « projet » :
      | Résume le dépôt |
    Quand j'ouvre la session « Résume le dépôt » dans la liste des sessions
    Alors la session passée « Résume le dépôt » montre, dans cet ordre :
      | Résume le dépôt                                                                            |
      | Trois modules.                                                                             |
      | Session resumed · 1 turn and 2 messages recovered · Python restarted, 1 variable restored. |
      | Ajoute les tests                                                                           |
      | Tests ajoutés.                                                                             |

  Scénario: une reprise fermée avant tout message laisse la session d'origine à reprendre
    Étant donné une session passée « Résume le dépôt » du dossier « projet », qui a répondu « Trois modules. »
    Et une reprise de la session « Résume le dépôt » du dossier « projet », fermée avant tout message
    Et l'interface ouverte sur la session
    Quand je déplie le dossier « projet » dans la liste des sessions
    Alors la liste des sessions montre dans le dossier « projet » :
      | Session without messages |
      | Résume le dépôt          |

  Scénario: un journal disparu avant la reprise est signalé en tête du fil
    Étant donné la session de la page reprend une session dont le journal a disparu
    Et l'interface ouverte sur la session
    Alors le fil dit « Earlier thread unavailable: Unknown session. »
    Et le fil dit « Session resumed · 1 turn and 2 messages recovered · Python restarted, 0 variables restored. »

  Scénario: sans lanceur, une session reprise garde le seul bilan de la reprise
    Étant donné la session de la page reprend une session, sans lanceur
    Et l'interface ouverte sur la session
    Alors le fil dit « Session resumed · 1 turn and 2 messages recovered · Python restarted, 0 variables restored. »
    Et le fil ne montre rien d'avant la reprise

  Scénario: une session arrêtée en plein travail se relit sans cellule ni worker en cours
    Étant donné une session passée « Teste le parseur » du dossier « projet », arrêtée pendant une cellule et pendant le worker « testeur »
    Et l'interface ouverte sur la session
    Quand je déplie le dossier « projet » dans la liste des sessions
    Et j'ouvre la session « Teste le parseur » dans la liste des sessions
    Alors la session passée montre la cellule 1 « interrupted » et la délégation à « testeur »
    Quand je consulte les agents de la session passée
    Alors le panneau montre « testeur » à « Cancelled »
    Et rien n'est plus affiché en cours dans la session passée
    Et la liste des sessions ne contient pas le worker « testeur »
    Quand je consulte le worker archivé « testeur »
    Alors la session passée « Teste le parseur » s'ouvre sur son worker « testeur »

  Scénario: la relecture des agents reste propre à chaque session même avec des identifiants identiques
    Étant donné une session passée « Teste le parseur » du dossier « projet », arrêtée pendant une cellule et pendant le worker « testeur »
    Et une session passée « Teste le lexer » du dossier « projet », arrêtée pendant une cellule et pendant le worker « lexeur »
    Et l'interface ouverte sur la session
    Quand je déplie le dossier « projet » dans la liste des sessions
    Et j'ouvre la session « Teste le parseur » dans la liste des sessions
    Et je consulte les agents de la session passée
    Et je consulte le worker archivé « testeur »
    Alors la session passée « Teste le parseur » s'ouvre sur son worker « testeur »
    Quand j'ouvre la session « Teste le lexer » dans la liste des sessions
    Alors aucun panneau de session n'est ouvert
    Quand je consulte les agents de la session passée
    Alors le panneau montre « lexeur » à « Cancelled »
    Quand je consulte le worker archivé « lexeur »
    Alors la session passée « Teste le lexer » s'ouvre sur son worker « lexeur »

  Scénario: une lecture interrompue ne rouvre pas le panneau des agents
    Étant donné une session passée « Résume le dépôt » du dossier « projet », qui a répondu « Trois modules. »
    Et une session passée « Teste le parseur » du dossier « projet », arrêtée pendant une cellule et pendant le worker « testeur »
    Et le journal de « Teste le parseur » qui ne répond pas encore
    Et l'interface ouverte sur la session
    Quand je déplie le dossier « projet » dans la liste des sessions
    Et j'ouvre la session « Teste le parseur » dans la liste des sessions
    Et j'ouvre la session « Résume le dépôt » dans la liste des sessions
    Alors la session passée « Résume le dépôt » montre la réponse « Trois modules. »
    Quand j'ouvre la session « Teste le parseur » dans la liste des sessions
    Alors aucun panneau de session n'est ouvert
    Quand le journal de « Teste le parseur » répond
    Alors la session passée montre la cellule 1 « interrupted » et la délégation à « testeur »
    Et aucun panneau de session n'est ouvert

  Scénario: une session ouverte garde sa place jusqu'à l'envoi d'un message
    Étant donné une autre session « Revue du parseur » servie par un second moteur du lanceur
    Et les journaux des sessions ouvertes sont listés par le lanceur
    Et la session « Revue du parseur » retient sa prochaine réponse
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Audit du dépôt »
    Alors le fil montre la réponse « Réponse à Audit du dépôt »
    Et la liste des sessions montre dans le dossier de la page :
      | Audit du dépôt   |
      | Revue du parseur |
    Quand j'ouvre la session « Revue du parseur » dans la liste des sessions
    Alors l'onglet est en direct sur la session « Revue du parseur »
    Et la liste des sessions montre dans le dossier de la page :
      | Audit du dépôt   |
      | Revue du parseur |
    Quand j'envoie le message « Ajoute les tests »
    Alors la liste des sessions montre dans le dossier de la page :
      | Revue du parseur |
      | Audit du dépôt   |

  Scénario: ouvrir une session d'un autre dossier ne fait pas remonter son dossier
    Étant donné une session « Revue du parseur » ouverte dans le dossier « parseur »
    Et les journaux des sessions ouvertes sont listés par le lanceur
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Audit du dépôt »
    Alors le fil montre la réponse « Réponse à Audit du dépôt »
    Et la liste des sessions range les dossiers dans cet ordre :
      | dossier de la page |
      | parseur           |
    Quand je déplie le dossier « parseur » dans la liste des sessions
    Et j'ouvre la session « Revue du parseur » dans la liste des sessions
    Alors l'onglet est en direct sur la session « Revue du parseur »
    Et la liste des sessions range les dossiers dans cet ordre :
      | dossier de la page |
      | parseur           |
    Quand j'envoie le message « Ajoute les tests »
    Alors la liste des sessions range les dossiers dans cet ordre :
      | parseur           |
      | dossier de la page |

  Scénario: la barre latérale ne contient que les sessions
    Étant donné la session de la page « Audit du dépôt », où le worker « lecteur » a lancé le worker « vérificateur »
    Et ces sessions connues du lanceur :
      | session      | dossier            | début      | état    |
      | Ancienne     | dossier de la page | 2026-11-01 | passée  |
      | Autre moteur | dossier de la page | 2026-11-20 | ouverte |
      |              | dossier de la page | 2026-11-10 | passée  |
    Et les journaux des sessions ouvertes sont listés par le lanceur
    Et l'interface ouverte sur la session
    Alors la liste des sessions montre dans le dossier de la page :
      | Audit du dépôt           |
      | Autre moteur             |
      | Session without messages |
      | Ancienne                 |
    Et la liste des sessions ne contient pas le worker « lecteur »
    Et la liste des sessions ne contient pas le worker « vérificateur »
    Et la ligne de session « Audit du dépôt » affiche un rond de statut sans chevron
    Et la ligne de session « Autre moteur » affiche un rond de statut sans chevron
    Et la ligne de session « Ancienne » affiche un rond de statut sans chevron
    Et la liste des sessions marque la session « Autre moteur » « open »

  Plan du scénario: la recherche de la barre latérale filtre les sessions par titre et par dossier
    Étant donné la session de la page « Audit du dépôt »
    Et ces sessions connues du lanceur :
      | session                  | dossier            | début      |
      | Réparer la compaction    | dossier de la page | 2026-12-10 |
      | Écrire la page d’accueil | site-vitrine       | 2026-12-09 |
      |                          | site-vitrine       | 2026-12-08 |
      | Revoir le Cœur du moteur | dossier de la page | 2026-12-07 |
      | Écrire les notes         | carnet             | 2026-12-06 |
    Et l'interface ouverte sur la session
    Quand je cherche « <recherche> » dans la liste des sessions
    Alors la liste des sessions ne montre que « <trouvées> »

    Exemples:
      | recherche    | trouvées                                           |
      | ecrire       | Écrire la page d’accueil, Écrire les notes         |
      | ÉCRIRE notes | Écrire les notes                                   |
      | vitrine      | Écrire la page d’accueil, Session without messages |
      | d'accueil    | Écrire la page d’accueil                           |
      | coeur        | Revoir le Cœur du moteur                           |
      | dépôt        | Audit du dépôt                                     |

  Scénario: la recherche trouve une session trop ancienne pour la liste, qui reste dans son dossier une fois relue
    Étant donné la session de la page « Audit du dépôt »
    Et ces sessions connues du lanceur :
      | session                     | dossier | début      | réponse       |
      | Écrire les tests de reprise | carnet  | 2026-10-01 | Tests écrits. |
    Et 15 sessions plus récentes dans le dossier « carnet »
    Et l'interface ouverte sur la session
    Quand je déplie le dossier « carnet » dans la liste des sessions
    Alors la liste des sessions montre 15 sessions dans le dossier « carnet », sans « Écrire les tests de reprise »
    Quand je cherche « reprise » dans la liste des sessions
    Alors la liste des sessions ne montre que « Écrire les tests de reprise »
    Quand j'ouvre la session « Écrire les tests de reprise » dans la liste des sessions
    Et je vide la recherche de la liste des sessions
    Alors la session passée « Écrire les tests de reprise » montre la réponse « Tests écrits. »
    Et la liste des sessions montre 16 sessions dans le dossier « carnet », dont « Écrire les tests de reprise »

  Scénario: la barre latérale range les sessions par dossier et déplie le dossier de la page
    Étant donné la session de la page « Audit du dépôt »
    Et ces sessions connues du lanceur :
      | session          | dossier            | début      | réponse          |
      | Page d’accueil   | site               | 2026-12-05 |                  |
      | Relire les notes | notes              | 2026-12-04 |                  |
      | Compaction       | dossier de la page | 2026-12-02 |                  |
      | Vieille maquette | site               | 2026-11-20 | Maquette rendue. |
    Et le dossier « vide », ouvert le 2026-12-03 sans session
    Et les journaux des sessions ouvertes sont listés par le lanceur
    Et l'interface ouverte sur la session
    Alors la liste des sessions range les dossiers dans cet ordre :
      | dossier de la page |
      | site               |
      | notes              |
      | vide               |
    Et la liste des sessions ne déplie que le dossier de la page, avec « Audit du dépôt » puis « Compaction »
    Quand je cherche « site » dans la liste des sessions
    Alors la liste des sessions range les dossiers dans cet ordre :
      | site |
    Et la liste des sessions montre déplié le dossier « site », avec « Page d’accueil » puis « Vieille maquette »
    Quand je cherche « vide » dans la liste des sessions
    Alors la liste des sessions range les dossiers dans cet ordre :
      | vide |
    Et la liste des sessions montre déplié le dossier « vide », avec « No recent sessions. »
    Quand je cherche « maquette » dans la liste des sessions
    Et j'ouvre la session « Vieille maquette » dans la liste des sessions
    Et je vide la recherche de la liste des sessions
    Alors la session passée « Vieille maquette » montre la réponse « Maquette rendue. »
    Et la liste des sessions ne déplie que le dossier de la page et le dossier « site »

  Scénario: une session du terminal apparaît d'elle-même, dit quand elle travaille et se ferme depuis l'app
    Étant donné l'interface ouverte sur la session
    Quand un terminal ouvre la session « Revue du parseur » dans le dossier « parseur »
    Et je déplie le dossier « parseur » dans la liste des sessions
    Alors la liste des sessions marque la session « Revue du parseur » « open »
    Quand un tour commence dans la session « Revue du parseur » du terminal
    Alors la liste des sessions marque la session « Revue du parseur » « running »
    Quand je ferme la session « Revue du parseur » depuis son menu
    Alors la barre latérale dit pourquoi la session reste ouverte
    Quand le tour de la session « Revue du parseur » du terminal finit
    Alors la liste des sessions marque la session « Revue du parseur » « open »
    Quand je ferme la session « Revue du parseur » depuis son menu
    Alors la session « Revue du parseur » n'est plus ouverte

  Scénario: le journal d'une session vide reste lisible sans proposer de reprise
    Étant donné un journal vide dans le dossier « projet »
    Et l'interface ouverte sur la session
    Quand je déplie le dossier « projet » dans la liste des sessions
    Et j'ouvre la session « Session without messages » dans la liste des sessions
    Alors la session passée est en lecture seule sans possibilité de reprise

# language: fr
# Liste « Sessions » de la barre latérale : dossiers, sous-agents, recherche, et relecture d'une session passée.
Fonctionnalité: Sessions dans la barre latérale
  La barre latérale range les sessions par dossier, le dossier de la page en tête, et chaque session déroule ses
  sous-agents par sa flèche : ouvrir une session ne change le repli d'aucune. La recherche garde les sessions dont
  le titre ou le nom du dossier contient chacun des mots tapés, sans tenir compte des majuscules ni des accents.
  Un clic sur une session passée la relit depuis son journal, sans lancer de moteur, avec un bouton pour la
  reprendre. Reprendre une session continue sa conversation : la page montre le fil des sessions reprises
  au-dessus du sien, et la barre latérale n'en garde qu'une ligne.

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
    Et l'interface ouverte sur la session
    Quand je déplie le dossier « projet » dans la liste des sessions
    Et j'ouvre la session « Résume le dépôt » dans la liste des sessions
    Alors la session passée « Résume le dépôt » montre le message « Résume le dépôt » et la réponse « Trois modules. »
    Et la session passée se lit sans zone de saisie, avec le bouton « Resume this session »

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
    Quand je déplie la session « Teste le parseur » dans la liste des sessions
    Alors sous la session « Teste le parseur », la liste des sessions montre le worker « testeur » « cancelled »
    Et rien n'est plus affiché en cours dans la session passée

  Scénario: ouvrir une session passée la laisse repliée, sa flèche seule déroule ses agents
    Étant donné une session passée « Teste le parseur » du dossier « projet », arrêtée pendant une cellule et pendant le worker « testeur »
    Et l'interface ouverte sur la session
    Quand je déplie le dossier « projet » dans la liste des sessions
    Et j'ouvre la session « Teste le parseur » dans la liste des sessions
    Alors la session passée montre la cellule 1 « interrupted » et la délégation à « testeur »
    Et la liste des sessions garde repliée la session « Teste le parseur »
    Quand je déplie la session « Teste le parseur » dans la liste des sessions
    Alors sous la session « Teste le parseur », la liste des sessions montre le worker « testeur » « cancelled »

  Scénario: une session dépliée par sa flèche garde ses agents quand on en ouvre une autre
    Étant donné une session passée « Résume le dépôt » du dossier « projet », qui a répondu « Trois modules. »
    Et une session passée « Teste le parseur » du dossier « projet », arrêtée pendant une cellule et pendant le worker « testeur »
    Et l'interface ouverte sur la session
    Quand je déplie le dossier « projet » dans la liste des sessions
    Et je déplie la session « Teste le parseur » dans la liste des sessions
    Alors la session passée montre la cellule 1 « interrupted » et la délégation à « testeur »
    Et sous la session « Teste le parseur », la liste des sessions montre le worker « testeur » « cancelled »
    Quand j'ouvre la session « Résume le dépôt » dans la liste des sessions
    Alors la session passée « Résume le dépôt » montre la réponse « Trois modules. »
    Et sous la session « Teste le parseur », la liste des sessions montre le worker « testeur » « cancelled »
    Quand j'ouvre le worker « testeur » sous la session « Teste le parseur » dans la liste des sessions
    Alors la session passée « Teste le parseur » s'ouvre sur son worker « testeur »

  Scénario: deux sessions dépliées ne marquent comme lu que l'agent ouvert
    Étant donné une session passée « Teste le parseur » du dossier « projet », arrêtée pendant une cellule et pendant le worker « testeur »
    Et une session passée « Teste le lexer » du dossier « projet », arrêtée pendant une cellule et pendant le worker « lexeur »
    Et l'interface ouverte sur la session
    Quand je déplie le dossier « projet » dans la liste des sessions
    Et je déplie la session « Teste le parseur » dans la liste des sessions
    Alors sous la session « Teste le parseur », la liste des sessions montre le worker « testeur » « cancelled »
    Quand je déplie la session « Teste le lexer » dans la liste des sessions
    Alors sous la session « Teste le lexer », la liste des sessions montre le worker « lexeur » « cancelled »
    Quand j'ouvre le worker « testeur » sous la session « Teste le parseur » dans la liste des sessions
    Alors la session passée « Teste le parseur » s'ouvre sur son worker « testeur »
    Quand j'ouvre le worker « lexeur » sous la session « Teste le lexer » dans la liste des sessions
    Alors la session passée « Teste le lexer » s'ouvre sur son worker « lexeur »

  Scénario: une session quittée avant la fin de sa lecture ne se redéplie pas quand on y revient
    Étant donné une session passée « Résume le dépôt » du dossier « projet », qui a répondu « Trois modules. »
    Et une session passée « Teste le parseur » du dossier « projet », arrêtée pendant une cellule et pendant le worker « testeur »
    Et le journal de « Teste le parseur » qui ne répond pas encore
    Et l'interface ouverte sur la session
    Quand je déplie le dossier « projet » dans la liste des sessions
    Et je déplie la session « Teste le parseur » dans la liste des sessions
    Et j'ouvre la session « Résume le dépôt » dans la liste des sessions
    Alors la session passée « Résume le dépôt » montre la réponse « Trois modules. »
    Quand j'ouvre la session « Teste le parseur » dans la liste des sessions
    Alors la liste des sessions garde repliée la session « Teste le parseur »
    Quand le journal de « Teste le parseur » répond
    Alors la session passée montre la cellule 1 « interrupted » et la délégation à « testeur »
    Et la liste des sessions garde repliée la session « Teste le parseur »

  Scénario: la barre latérale range chaque session avec ses sous-agents
    Étant donné la session de la page « Audit du dépôt », où le worker « lecteur » a lancé le worker « vérificateur »
    Et ces sessions connues du lanceur :
      | session      | dossier            | début      | état    |
      | Ancienne     | dossier de la page | 2026-11-01 | passée  |
      | Autre moteur | dossier de la page | 2026-11-20 | ouverte |
      |              | dossier de la page | 2026-11-10 | passée  |
    Et l'interface ouverte sur la session
    Alors la liste des sessions montre dans le dossier de la page :
      | Audit du dépôt           |
      | Autre moteur             |
      | Session without messages |
      | Ancienne                 |
    Et sous la session « Audit du dépôt », la liste des sessions déroule « lecteur » puis « vérificateur »
    Et la barre latérale montre « vérificateur » plus en retrait que « lecteur »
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

  Scénario: la barre latérale range les sessions par dossier, le dossier de la page en tête
    Étant donné la session de la page « Audit du dépôt »
    Et ces sessions connues du lanceur :
      | session          | dossier            | début      | réponse          |
      | Page d’accueil   | site               | 2026-12-05 |                  |
      | Relire les notes | notes              | 2026-12-04 |                  |
      | Compaction       | dossier de la page | 2026-12-02 |                  |
      | Vieille maquette | site               | 2026-11-20 | Maquette rendue. |
    Et le dossier « vide », ouvert le 2026-12-03 sans session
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

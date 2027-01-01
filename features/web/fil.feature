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

  Scénario: le fil et la zone de saisie s'écrivent en 16 px
    Étant donné un agent qui exécute une cellule affichant « 42 » puis répond « La réponse est 42. »
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Combien ? »
    Alors mon message « Combien ? » s'écrit en 16 px
    Et la réponse « La réponse est 42. » s'écrit en 16 px
    Et la zone de saisie s'écrit en 16 px

  Scénario: le fil se reconstruit depuis le journal puis suit le direct
    Étant donné un tour passé avant l'ouverture : le message « Compare les deux parseurs », une cellule et la réponse « Le second est plus rapide. »
    Et un agent qui écrit « Je relis » en direct puis répond longuement de « Analyse détaillée » à « Fin de l'analyse. »
    Et l'interface ouverte sur la session
    Alors le fil montre mon message « Compare les deux parseurs »
    Et le fil montre la cellule 1 terminée
    Et le fil montre la réponse « Le second est plus rapide. »
    Et la session est de nouveau au repos
    Quand j'envoie le message « Et le premier ? »
    Alors le fil montre le texte en cours « Je relis »
    Quand l'agent finit le texte en cours
    Alors le fil ne montre plus de texte en cours
    Et le fil montre une seule réponse complète, de « Analyse détaillée » à « Fin de l'analyse. »
    Et le fil montre mon message « Compare les deux parseurs »
    Et le fil montre mon message « Et le premier ? »
    Et le fil montre la réponse « Le second est plus rapide. »
    Et le fil ne montre qu'une cellule
    Et la session est de nouveau au repos

  Scénario: la réflexion de l'agent arrive repliée, se déplie à la demande et ne survit pas au rechargement
    Étant donné un agent qui réfléchit « Je compare les deux parseurs » en direct, exécute une cellule puis répond « Le second. »
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Lequel ? »
    Alors le fil montre une réflexion en cours, repliée
    Et le fil n'affiche pas le texte « Je compare les deux parseurs »
    Quand je déplie la réflexion du fil
    Alors la réflexion du fil montre « Je compare les deux parseurs »
    Quand l'agent finit sa réflexion
    Alors le fil montre la réponse « Le second. »
    Et la réflexion du fil est terminée et précède la cellule 1
    Et la session est de nouveau au repos
    Quand je recharge la page du fil
    Alors le fil montre la réponse « Le second. »
    Et le fil montre la cellule 1 terminée
    Et le fil ne montre aucune réflexion

  Scénario: les cellules se rangent sous le nom de l'étape et les étapes se replient, pendant le tour puis à la fin
    Étant donné un agent qui avance par étapes puis répond « Tout passe. » :
      | étape                  | cellule           | échec                    |
      | Reading the parser     | read('parser.py') |                          |
      |                        | read('lexer.py')  |                          |
      | Comparing both parsers | compare()         |                          |
      | Running the tests      | pytest()          | AssertionError: 1 failed |
      | Fixing the lexer       | edit('lexer.py')  |                          |
      | Testing the fix        | pytest('-x')      |                          |
      | Checking types         | mypy()            |                          |
      | Running the full suite | check()           |                          |
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Répare le parseur »
    Alors les lignes de travail du fil sont, dans l'ordre :
      | 3 earlier cells        |
      | Running the tests      |
      | Fixing the lexer       |
      | Testing the fix        |
      | Checking types         |
      | Running the full suite |
    Et la ligne « Running the full suite » du fil est repliée
    Quand je déplie la ligne « Running the full suite » du fil
    Alors la cellule 8 du fil est en cours
    Et la cellule 8 du fil montre son code « check() »
    Quand je replie la ligne « Running the full suite » du fil
    Et l'agent finit sa dernière étape
    Alors le fil montre la réponse « Tout passe. »
    Et les lignes de travail du fil sont, dans l'ordre :
      | Worked for 1 s8 cells1 failed |
    Quand je déplie la ligne « Worked for » du fil
    Et je déplie la ligne « Reading the parser » du fil
    Alors la cellule 1 du fil est repliée
    Et la cellule 2 du fil est repliée
    Quand je déplie la ligne « Running the tests » du fil
    Alors la cellule 4 du fil est en erreur
    Et la cellule 4 du fil montre son code « pytest() »
    Quand je replie la ligne « Worked for » du fil
    Alors les lignes de travail du fil sont, dans l'ordre :
      | Worked for 1 s8 cells1 failed |

  Scénario: le fil ne saute pas quand des cellules courtes s'enchaînent
    Étant donné un agent qui enchaîne 20 étapes courtes, des réflexions et des textes puis répond « Tout passe. »
    Et l'interface ouverte sur la session
    Quand je surveille les lignes du fil
    Et j'envoie le message « Vérifie tout »
    Alors le fil montre la réponse « Tout passe. »
    Et aucune ligne du fil n'a sauté ni ne s'est ouverte toute seule

  Scénario: une réflexion que je lis reste ouverte quand elle nomme son étape
    Étant donné un agent qui réfléchit « Je compare les deux parseurs » en direct, nomme son étape « Comparing parsers » puis répond « Le second. »
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Lequel choisir ? »
    Et je déplie la réflexion du fil
    Alors la réflexion du fil montre « Je compare les deux parseurs »
    Quand l'agent finit sa réflexion
    Alors les lignes de travail du fil sont, dans l'ordre :
      | Comparing parsers |
    Et la réflexion du fil montre « Je compare les deux parseurs »

  Scénario: une image que l'agent montre au modèle se voit en miniature au bout de sa ligne
    Étant donné un agent qui avance par étapes puis répond « Le graphique est bon. » :
      | étape              | cellule                       | image     |
      | Drawing the chart  | draw()                        |           |
      | Checking the chart | await repl.image('chart.png') | chart.png |
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Vérifie le graphique »
    Alors la ligne « Checking the chart » du fil porte la miniature « chart.png »
    Et les lignes « Drawing the chart » et « Checking the chart » du fil ont la même hauteur
    Quand je survole la miniature « chart.png »
    Alors une carte montre l'image « chart.png » en plus grand, entière dans la page
    Quand j'agrandis la miniature « chart.png »
    Alors l'image « chart.png » est affichée en grand
    Quand l'agent finit sa dernière étape
    Alors le fil montre la réponse « Le graphique est bon. »
    Et l'image « chart.png » est affichée en grand
    Quand je ferme l'image avec Échap
    Et je déplie la ligne « Worked for » du fil
    Et je déplie la ligne « Checking the chart » du fil
    Alors la cellule 2 du fil porte la miniature « chart.png »

  Scénario: un groupe replié garde les miniatures de ses cellules, même après un rechargement
    Étant donné un agent qui avance par étapes puis répond « Tout est bon. » :
      | étape               | cellule                        | image      | échec                 |
      | Checking the chart  | await repl.image('chart.png')  | chart.png  | ValueError: illisible |
      | Checking the screen | await repl.image('screen.png') | screen.png |                       |
      | Running the tests   | pytest()                       |            |                       |
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Vérifie les captures »
    Alors la ligne « Checking the screen » du fil porte la miniature « screen.png »
    Quand l'agent finit sa dernière étape
    Alors la ligne « Worked for » du fil porte les miniatures « chart.png », « screen.png »
    Quand je recharge la page du fil
    Alors la ligne « Worked for » du fil porte les miniatures « chart.png », « screen.png »
    Quand la fenêtre passe à 300 pixels de large
    Alors la ligne « Worked for » du fil compte 1 autre image
    Et la ligne « Worked for » du fil reste sur une ligne, son nom lisible à côté de sa miniature

  Scénario: une cellule qui joint beaucoup d'images garde sa ligne lisible et les montre toutes une fois dépliée
    Étant donné un agent qui avance par étapes puis répond « Tout est bon. » :
      | étape                | cellule                                 | image                             |
      | Checking every state | for f in shots: await repl.image(f)     | 1.png, 2.png, 3.png, 4.png, 5.png |
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Vérifie les états »
    Alors la ligne « Checking every state » du fil porte les miniatures « 2.png », « 3.png », « 4.png », « 5.png »
    Et la ligne « Checking every state » du fil compte 1 autre image
    Quand je déplie la ligne « Checking every state » du fil
    Alors le détail de la cellule 1 du fil montre les miniatures « 1.png », « 2.png », « 3.png », « 4.png », « 5.png »
    Quand je replie la cellule 1 du fil
    Alors la cellule 1 du fil porte les miniatures « 2.png », « 3.png », « 4.png », « 5.png »
    Quand je replie la ligne « Checking every state » du fil
    Et la fenêtre passe à 400 pixels de large
    Alors la ligne « Checking every state » du fil compte 4 autres images
    Et la ligne « Checking every state » du fil reste sur une ligne, son nom lisible à côté de sa miniature

  Scénario: une étape que je lis reste ouverte quand le tour se termine
    Étant donné un agent qui avance par étapes puis répond « Tout passe. » :
      | étape              | cellule           | échec |
      | Reading the parser | read('parser.py') |       |
      | Running the tests  | pytest()          |       |
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Vérifie le parseur »
    Et je déplie la ligne « Reading the parser » du fil
    Alors la cellule 1 du fil montre son code « read('parser.py') »
    Quand l'agent finit sa dernière étape
    Alors le fil montre la réponse « Tout passe. »
    Et la cellule 1 du fil montre son code « read('parser.py') »

  Scénario: le nom des étapes revient quand je recharge la page, pendant le tour puis à la fin
    Étant donné un agent qui avance par étapes puis répond « Tout passe. » :
      | étape              | cellule           | échec |
      | Reading the parser | read('parser.py') |       |
      | Running the tests  | pytest()          |       |
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Vérifie le parseur »
    Alors les lignes de travail du fil sont, dans l'ordre :
      | Reading the parser |
      | Running the tests  |
    Quand je recharge la page pendant le tour
    Alors les lignes de travail du fil sont, dans l'ordre :
      | Reading the parser |
      | Running the tests  |
    Quand l'agent finit sa dernière étape
    Alors le fil montre la réponse « Tout passe. »
    Quand je recharge la page du fil
    Et je déplie la ligne « Worked for » du fil
    Et je déplie la ligne « Reading the parser » du fil
    Alors la cellule 1 du fil montre son code « read('parser.py') »

  Scénario: une cellule garde son code, son état et la sortie vue en direct
    Étant donné un tour passé avant l'ouverture qui a exécuté la cellule « print(open('elf.py').read()) »
    Et un agent qui exécute ses cellules puis répond « Fini. »
    Et sa cellule longue « x = 6 * 7 » qui affiche « 42 »
    Et sa cellule « import elf » qui échoue sur « ModuleNotFoundError: No module named 'elf' »
    Et sa cellule « descendre() » dont la trace de fin est trop volumineuse pour le direct
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Calcule »
    Alors la cellule 2 du fil est en cours
    Et la cellule 2 du fil est repliée
    Quand je déplie les cellules du fil
    Alors la cellule 2 du fil montre son code « x = 6 * 7 »
    Quand la cellule longue se termine
    Alors le fil montre la réponse « Fini. »
    Quand je déplie les cellules du fil
    Alors la cellule 1 du fil montre son code « print(open('elf.py').read()) »
    Et la cellule 1 du fil dit que sa sortie n'a pas été observée
    Et la cellule 2 du fil indique sa durée
    Et la cellule 2 du fil montre la sortie « 42 » sur « stdout »
    Et la cellule 3 du fil est en erreur
    Et la cellule 3 du fil montre la sortie « ModuleNotFoundError: No module named 'elf' » sur « error »
    Et la cellule 4 du fil est en erreur
    Et la cellule 4 du fil dit que sa sortie était trop volumineuse pour le direct, sans en inventer

  Scénario: une sortie trop longue pour le direct garde son début et sa fin
    Étant donné un agent qui exécute ses cellules puis répond « Fini. »
    Et sa cellule « tester() » qui affiche des milliers de lignes, de « debut des controles » à « FAILED controle_solde »
    Et sa cellule « descendre() » dont la pile d'erreur compte des milliers d'étapes
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Lance les contrôles »
    Alors le fil montre la réponse « Fini. »
    Quand je déplie les cellules du fil
    Alors la cellule 1 du fil montre le début « debut des controles » et la fin « FAILED controle_solde » sur « stdout », avec une marque entre les deux
    Et la cellule 2 du fil montre le début « RecursionError: maximum recursion depth exceeded » et la fin « RecursionError: fin de la pile » sur « error », avec une marque entre les deux

  Scénario: le code d'une cellule est coloré comme du Python
    Étant donné un agent qui exécute ses cellules puis répond « Fini. »
    Et sa cellule « for n in range(3): print(n, "ok")  # trois tours » qui affiche « 0 ok »
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Boucle »
    Alors le fil montre la réponse « Fini. »
    Quand je déplie les cellules du fil
    Alors le code de la cellule 1 du fil montre « for », « 3 », « "ok" » et « # trois tours » chacun dans sa couleur, lisible sur son fond

  Scénario: un tour en échec s'affiche une seule fois
    Étant donné un agent dont le premier tour échoue sur une longue raison, de « Accès au modèle refusé. » à « Fin du refus. », puis qui répond « De retour. »
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Bonjour »
    Alors le fil montre un seul échec, dont la raison va de « Accès au modèle refusé. » à « Fin du refus. »
    Et la session est de nouveau au repos
    Quand je recharge la page du fil
    Alors le fil montre un seul échec, dont la raison va de « Accès au modèle refusé. » à « Fin du refus. »
    Quand j'envoie le message « Réessaie »
    Alors le fil montre la réponse « De retour. »
    Et le fil montre un seul échec, dont la raison va de « Accès au modèle refusé. » à « Fin du refus. »
    Et la session est de nouveau au repos

  Scénario: le fil reprend après une coupure ou un rechargement sans rien doubler
    Étant donné une connexion entre la page et le moteur qui peut tomber
    Et un agent qui exécute une cellule affichant « bonjour » puis répond « Réponse à bonjour »
    Et l'interface ouverte sur la session
    Quand j'envoie le message « bonjour »
    Alors le fil montre la réponse « Réponse à bonjour »
    Quand la connexion au moteur tombe
    Alors le bandeau de connexion dit « Lost connection to the engine »
    Quand le moteur redevient joignable
    Alors le bandeau de connexion a disparu
    Quand je déplie les cellules du fil
    Alors le fil montre mon message « bonjour »
    Et le fil ne montre qu'une cellule
    Et la cellule 1 du fil montre la sortie « bonjour » sur « stdout »
    Et le fil montre la réponse « Réponse à bonjour »
    Quand je recharge la page du fil
    Et je déplie les cellules du fil
    Alors le fil montre mon message « bonjour »
    Et le fil ne montre qu'une cellule
    Et la cellule 1 du fil dit que sa sortie n'a pas été observée
    Et le fil montre la réponse « Réponse à bonjour »

  Scénario: le panneau Cells liste les cellules récentes et suit l'agent affiché
    Étant donné ces cellules déjà exécutées dans la session :
      | agent     | cellule          |
      | session   | lire les tests   |
      | relecteur | relire le module |
      | session   | conclure         |
    Et l'interface ouverte sur la session
    Quand j'ouvre la vue des cellules
    Alors le panneau Cells liste, de la plus récente à la plus ancienne :
      | conclure         |
      | relire le module |
      | lire les tests   |
    Quand j'ouvre l'agent « relecteur » dans le panneau Agents
    Et j'ouvre la vue des cellules
    Alors le panneau Cells liste, de la plus récente à la plus ancienne :
      | relire le module |
    Quand je choisis tous les agents dans le panneau Cells
    Et j'ouvre la vue des cellules
    Alors le panneau Cells liste, de la plus récente à la plus ancienne :
      | conclure         |
      | relire le module |
      | lire les tests   |

  Scénario: envoyer la cellule au second plan après dix secondes et suivre sa fin après reconnexion
    Étant donné une cellule Python qui attend mon passage en arrière-plan
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Lance le calcul »
    Alors la cellule 1 du fil est en cours
    Et le bouton Background apparaît après dix secondes dans le fil
    Quand j'ouvre la vue des cellules
    Et je clique sur Background dans le détail de la cellule
    Alors la cellule 1 du fil continue en arrière-plan
    Quand je recharge la page pendant le tour
    Alors la cellule 1 du fil continue en arrière-plan
    Quand la cellule longue se termine
    Alors le fil montre la réponse « Fini. »
    Quand je déplie les cellules du fil
    Alors le fil ne montre qu'une cellule
    Et la cellule 1 du fil montre la sortie « 42 » sur « stdout »
    Et la cellule 1 du fil indique sa durée

  Scénario: libérer le modèle depuis le fil sans arrêter le calcul
    Étant donné une cellule Python qui montre l'image « calcul.png » et attend mon passage en arrière-plan
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Lance le calcul »
    Et la fenêtre passe à 400 pixels de large
    Alors le bouton Background apparaît après dix secondes dans le fil
    Et la cellule 1 du fil reste sur une ligne, son nom lisible à côté de sa miniature
    Quand je clique sur Background dans le fil
    Alors la cellule 1 du fil continue en arrière-plan
    Quand la cellule longue se termine
    Alors le fil montre la réponse « Fini. »
    Et le fil ne montre qu'une cellule

  Scénario: un nouveau message interrompt une attente sans signaler une erreur Python
    Étant donné un agent qui exécute ses cellules puis répond « Tokyo »
    Et son attente interrompue par un nouveau message
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Attends le résultat »
    Alors le fil montre la réponse « Tokyo »
    Et la cellule 1 indique une attente interrompue sans erreur
    Quand j'ouvre la vue des cellules
    Alors le détail explique que mon message a interrompu l'attente sans erreur
    Quand je recharge la page du fil
    Alors la cellule 1 indique une attente interrompue sans erreur

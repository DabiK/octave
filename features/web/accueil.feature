# language: fr
# Accueil de la page et réouverture par l'adresse simple, tels que les voit la personne devant le navigateur.
Fonctionnalité: Accueil et réouverture de la page
  L'accueil, ouvert par « Nouvelle session », liste les dossiers déjà ouverts et les sessions de leurs journaux,
  titrées par leur premier message. Après un premier accès par le lien du lanceur, le même navigateur rouvre la page
  par son adresse simple tant que le lanceur et le moteur vivent. Chaque moteur a son propre droit de réouverture ;
  une autre origine, un autre profil, un moteur remplacé ou un lanceur redémarré n'en ont pas.

  Scénario: l'accueil liste les dossiers et les sessions récents tirés des journaux
    Étant donné le dossier « projet-a » ouvert, avec une session terminée commencée par « Compare les deux parseurs »
    Et le dossier « projet-b » ouvert ensuite, sans session
    Et l'interface ouverte sur la session
    Quand j'ouvre l'accueil
    Alors l'accueil liste ces dossiers récents :
      | dossier  | sessions  |
      | projet-b | 0 session |
      | projet-a | 1 session |
    Et l'accueil liste ces sessions récentes :
      | session                   | dossier  | état     |
      | Compare les deux parseurs | projet-a | terminée |

  Scénario: le même navigateur rouvre l'adresse simple de la page tant que le lanceur et le moteur vivent
    Étant donné l'interface ouverte sur la session
    Et j'envoie le message « Bonjour »
    Et le fil montre la réponse « Réponse à Bonjour »
    Quand je rouvre l'adresse simple de la page dans un nouvel onglet
    Alors l'onglet est en direct sur la session « Bonjour »
    Et le fil montre la réponse « Réponse à Bonjour »

  Scénario: le droit de réouverture ne vaut ni pour une autre origine ni pour le moteur d'une autre session
    Étant donné une autre session « Revue du parseur » servie par un second moteur du lanceur
    Et l'interface ouverte sur la session
    Quand j'ouvre l'adresse simple de la page sur l'autre origine locale
    Alors l'onglet dit que ce navigateur n'a pas encore accès à cette session
    Quand j'ouvre l'adresse simple de la session « Revue du parseur » dans un nouvel onglet
    Alors l'onglet dit que ce navigateur n'a pas encore accès à cette session

  Plan du scénario: le droit de réouverture tombe <quand>
    Étant donné l'interface ouverte sur la session
    Et je rouvre l'adresse simple de la page dans un nouvel onglet
    Et l'onglet est en direct sur la session « Nouvelle session »
    Quand <changement>
    Et je rouvre l'adresse simple de la page dans un nouvel onglet
    Alors l'onglet dit que ce navigateur n'a pas encore accès à cette session

    Exemples:
      | quand                             | changement                                    |
      | quand le lanceur redémarre        | le lanceur redémarre sur le même port         |
      | quand le moteur de la page change | un nouveau moteur remplace celui de la session |

  Scénario: chaque moteur garde son droit de réouverture, qu'un autre profil n'a pas
    Étant donné une autre session « Revue du parseur » servie par un second moteur du lanceur
    Et l'interface ouverte sur la session
    Et j'envoie le message « Bonjour »
    Et le fil montre la réponse « Réponse à Bonjour »
    Quand j'ouvre la session « Revue du parseur » dans la liste des sessions
    Alors l'onglet est en direct sur la session « Revue du parseur »
    Quand je reviens à l'adresse simple de la page dans le même onglet
    Alors l'onglet est en direct sur la session « Bonjour »
    Quand je reviens à l'adresse simple de la session « Revue du parseur » dans le même onglet
    Alors l'onglet est en direct sur la session « Revue du parseur »
    Quand j'ouvre l'adresse simple de la page dans un autre profil du navigateur
    Alors l'onglet dit que ce navigateur n'a pas encore accès à cette session

  Scénario: sans stockage, le lien du lanceur ouvre la page mais l'adresse simple ne la rouvre pas
    Étant donné un navigateur qui refuse le stockage local
    Et l'interface ouverte sur la session
    Quand je rouvre l'adresse simple de la page dans un nouvel onglet
    Alors l'onglet dit que ce navigateur n'a pas encore accès à cette session

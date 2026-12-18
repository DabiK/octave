# language: fr
# Accueil de la page et réouverture par l'adresse simple, tels que les voit la personne devant le navigateur.
Fonctionnalité: Accueil et réouverture de la page
  L'accueil, ouvert par « Nouvelle session », demande ce qu'on veut créer dans un dossier : celui de la page, un dossier
  récent de son menu, avec son nombre de sessions, ou celui choisi dans la fenêtre du système. Il annonce le modèle et
  l'effort que prendra une session lancée sans choix ; la nouvelle session s'ouvre sur ceux qu'on choisit. Après un premier accès
  par le lien du lanceur, le même navigateur rouvre la page par son adresse simple tant que le lanceur et le moteur vivent. Chaque moteur a son propre droit de réouverture ;
  une autre origine, un autre profil, un moteur remplacé ou un lanceur redémarré n'en ont pas.

  Scénario: l'accueil propose les dossiers récents tirés des journaux, et la barre latérale leurs sessions
    Étant donné le dossier « projet-a » ouvert, avec une session terminée commencée par « Compare les deux parseurs »
    Et le dossier « projet-b » ouvert ensuite, sans session
    Et l'interface ouverte sur la session
    Quand j'ouvre l'accueil
    Alors l'accueil propose de créer dans le dossier de la page
    Et la saisie de l'accueil s'écrit en 16 px
    Quand j'ouvre le menu du dossier de l'accueil
    Alors le menu du dossier de l'accueil liste ces dossiers récents :
      | dossier  | sessions  |
      | projet-b | 0 session |
      | projet-a | 1 session |
    Quand je choisis le dossier récent « projet-a » dans le menu de l'accueil
    Alors l'accueil propose de créer dans le dossier « projet-a »
    Quand je déplie le dossier « projet-a » dans la liste des sessions
    Alors la liste des sessions montre dans le dossier « projet-a » :
      | Compare les deux parseurs |

  Plan du scénario: une nouvelle session démarre sur le modèle et l'effort choisis, sinon sur ceux annoncés par défaut
    Étant donné un moteur réglé sur le modèle « openai/gpt-essai », avec ChatGPT et OpenCode Go connectés
    Et un lanceur qui annonce pour une nouvelle session le modèle « gpt-essai-pro » et l'effort « Élevé »
    Et la fenêtre de choix de dossier du système, où l'on choisira le dossier « site »
    Et l'interface ouverte sur la session
    Quand j'ouvre l'accueil
    Alors l'accueil annonce le modèle « Par défaut · gpt-essai-pro » et l'effort « Par défaut · Élevé »
    Quand je choisis un dossier dans la fenêtre du système depuis l'accueil
    Alors l'accueil propose de créer dans le dossier « site »
    Quand je choisis sur l'accueil le modèle « <modèle> » et l'effort « <effort> »
    Et je lance depuis l'accueil la session « Prépare le site »
    Alors l'onglet est en direct sur la session « Prépare le site »
    Et la zone de saisie montre le modèle « <modèle de la session> » et l'effort « <effort de la session> »
    Et le fil montre la réponse « Réponse à Prépare le site »
    Quand j'ouvre l'accueil
    Alors l'accueil propose de créer dans le dossier « site »

    Exemples:
      | modèle                     | effort             | modèle de la session | effort de la session |
      | gpt-essai                  | Faible             | gpt-essai            | Faible               |
      | Par défaut · gpt-essai-pro | Par défaut · Élevé | gpt-essai-pro        | Élevé                |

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

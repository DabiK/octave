# language: fr
# Accueil de la page et réouverture par l'adresse simple, tels que les voit la personne devant le navigateur.
Fonctionnalité: Accueil et réouverture de la page
  L'accueil, ouvert par « New session », demande ce qu'on veut créer dans un dossier : celui de la page, un dossier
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
      | dossier  | sessions   |
      | projet-b | 0 sessions |
      | projet-a | 1 session  |
    Quand je choisis le dossier récent « projet-a » dans le menu de l'accueil
    Alors l'accueil propose de créer dans le dossier « projet-a »
    Quand je déplie le dossier « projet-a » dans la liste des sessions
    Alors la liste des sessions montre dans le dossier « projet-a » :
      | Compare les deux parseurs |

  Plan du scénario: une nouvelle session démarre sur le modèle et l'effort choisis, sinon sur ceux annoncés par défaut
    Étant donné un moteur réglé sur le modèle « openai/gpt-essai », avec ChatGPT et OpenCode Go connectés
    Et un lanceur qui annonce pour une nouvelle session le modèle « gpt-essai-pro » et l'effort « High »
    Et la fenêtre de choix de dossier du système, où l'on choisira le dossier « site »
    Et l'interface ouverte sur la session
    Quand j'ouvre l'accueil
    Alors l'accueil annonce le modèle « Default · gpt-essai-pro » et l'effort « Default · High »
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
      | gpt-essai                  | Low                | gpt-essai            | Low                  |
      | Default · gpt-essai-pro    | Default · High     | gpt-essai-pro        | High                 |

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
    Alors la fenêtre annonce la perte d’accès et propose de relancer Octave
    Quand j'ouvre l'adresse simple de la session « Revue du parseur » dans un nouvel onglet
    Alors la fenêtre annonce la perte d’accès et propose de relancer Octave

  Plan du scénario: le droit de réouverture tombe <quand>
    Étant donné l'interface ouverte sur la session
    Et je rouvre l'adresse simple de la page dans un nouvel onglet
    Et l'onglet est en direct sur la session « New session »
    Quand <changement>
    Et je rouvre l'adresse simple de la page dans un nouvel onglet
    Alors la fenêtre annonce la perte d’accès et propose de relancer Octave

    Exemples:
      | quand                             | changement                                     |
      | quand le lanceur redémarre        | le lanceur redémarre sur le même port          |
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
    Alors la fenêtre annonce la perte d’accès et propose de relancer Octave

  Scénario: sans stockage, le lien du lanceur ouvre la page mais l'adresse simple ne la rouvre pas
    Étant donné un navigateur qui refuse le stockage local
    Et l'interface ouverte sur la session
    Quand je rouvre l'adresse simple de la page dans un nouvel onglet
    Alors la fenêtre annonce la perte d’accès et propose de relancer Octave

  Scénario: le texte saisi pendant la création reste un brouillon du nouveau fil
    Étant donné un lanceur qui attend avant de créer la session
    Et l'interface ouverte sur la session
    Quand j'ouvre l'accueil
    Et je lance depuis l'accueil la session « Analyse »
    Et je tape « Suite à vérifier » pendant le démarrage
    Et le lanceur termine la création
    Alors le fil montre la réponse « Réponse à Analyse »
    Et la zone de saisie contient « Suite à vérifier »
    Quand je reviens en arrière dans le navigateur
    Alors la saisie de l'accueil est vide
    Quand j'avance dans le navigateur
    Alors la zone de saisie contient « Suite à vérifier »
    Et le seul message envoyé dans le fil est « Analyse »

  Scénario: la création échoue après le début du brouillon suivant
    Étant donné un lanceur qui attend avant de créer la session
    Et l'interface ouverte sur la session
    Quand j'ouvre l'accueil
    Et je lance depuis l'accueil la session « Analyse »
    Et je tape « Suite à vérifier » pendant le démarrage
    Et le lanceur refuse la création
    Alors l'accueil garde « Analyse » puis « Suite à vérifier » sur deux lignes
    Quand je recharge l'accueil
    Alors l'accueil garde « Analyse » puis « Suite à vérifier » sur deux lignes

  Scénario: quitter l'accueil pendant la création ne mélange pas les brouillons
    Étant donné un lanceur qui attend avant de créer la session
    Et l'interface ouverte sur la session
    Quand je garde le brouillon « Ancien fil » dans la session
    Et j'ouvre l'accueil
    Et je lance depuis l'accueil la session « Analyse »
    Et je tape « Suite à vérifier » pendant le démarrage
    Et je reviens en arrière dans le navigateur
    Et le lanceur termine la création
    Alors la zone de saisie contient « Ancien fil »
    Quand j'avance dans le navigateur
    Alors l'accueil garde « Analyse » puis « Suite à vérifier » sur deux lignes

  Scénario: un démarrage sans premier message ne soumet pas le brouillon, même sans stockage local
    Étant donné un navigateur qui refuse le stockage local
    Et un lanceur qui attend avant de créer la session
    Et l'interface ouverte sur la session
    Quand j'ouvre l'accueil
    Et je crée une session sans premier message depuis l'accueil
    Et je tape « À relire » pendant le démarrage
    Et le lanceur termine la création
    Alors la zone de saisie contient « À relire »
    Quand je reviens en arrière dans le navigateur
    Alors la saisie de l'accueil est vide
    Quand j'avance dans le navigateur
    Alors la zone de saisie contient « À relire »
    Et le fil ne contient aucun message envoyé

  Scénario: le refus du premier message attend que je libère la saisie d'un aparté
    Étant donné un lanceur qui attend avant de créer la session
    Et l'interface ouverte sur la session
    Quand j'ouvre l'accueil
    Et je lance depuis l'accueil la session « /inconnu »
    Et je tape « /btw question » pendant le démarrage
    Et le lanceur termine la création
    Alors la première commande « /inconnu » est refusée
    Et la zone de saisie contient « /btw question »
    Quand je reviens en arrière dans le navigateur
    Alors la saisie de l'accueil est vide
    Quand j'avance dans le navigateur
    Alors la zone de saisie contient « /btw question »
    Quand je vide le brouillon de l'aparté
    Alors la zone de saisie contient « /inconnu »
    Et le fil ne contient aucun message envoyé

  Plan du scénario: après un échec et un rechargement seul le texte ordinaire est restauré
    Étant donné un lanceur qui attend avant de créer la session
    Et le dossier « corrigé » ouvert ensuite, sans session
    Et l'interface ouverte sur la session
    Quand j'ouvre l'accueil
    Et je lance depuis l'accueil la session « <premier> »
    Et je tape « <suite> » pendant le démarrage
    Et le lanceur refuse la création
    Alors l'accueil garde « <premier> » puis « <suite> » sur deux lignes
    Quand j'ouvre le menu du dossier de l'accueil
    Et je choisis le dossier récent « corrigé » dans le menu de l'accueil
    Et je recharge l'accueil
    Alors l'accueil propose de créer dans le dossier « corrigé »
    Et la saisie de l'accueil contient « Analyse »

    Exemples:
      | premier       | suite         |
      | /btw question | Analyse       |
      | Analyse       | /btw question |

# language: fr
Fonctionnalité: Ouvrir Octave sans projet
  Ouverte depuis le Finder ou le Dock, l'app ne connaît aucun dossier. La page en demande un avant la première session,
  et tout ce qui n'en dépend pas marche déjà : la bienvenue, la connexion et les réglages.

  Scénario: choisir un dossier récent, puis lancer la première session
    Étant donné Octave ouvert sans projet
    Et le dossier « projet-a » ouvert, avec une session terminée commencée par « Compare les deux parseurs »
    Quand j'ouvre l'interface sans projet
    Alors la page demande un dossier, avec ces dossiers récents :
      | projet-a | 1 session |
    Et la barre latérale ne montre aucune session en cours
    Quand je choisis le dossier récent « projet-a »
    Alors l'accueil propose de créer dans le dossier « projet-a »
    Quand je lance depuis l'accueil la session « Reprends le parseur »
    Alors le fil montre mon message « Reprends le parseur »

  Scénario: retrouver un dossier récent par son chemin et le choisir au clavier
    Étant donné Octave ouvert sans projet
    Et le dossier « équipe/atlas » ouvert ensuite, sans session
    Et le dossier « perso/notes » ouvert ensuite, sans session
    Quand j'ouvre l'interface sans projet
    Et je filtre les dossiers récents avec « EQUIPE »
    Alors la page demande un dossier, avec ces dossiers récents :
      | atlas | 0 sessions |
    Quand je valide le premier dossier au clavier
    Alors l'accueil propose de créer dans le dossier « atlas »
    Et le champ du premier message a le focus

  Scénario: effacer un filtre sans résultat pour retrouver les dossiers récents
    Étant donné Octave ouvert sans projet
    Et le dossier « atlas » ouvert ensuite, sans session
    Et le dossier « notes » ouvert ensuite, sans session
    Quand j'ouvre l'interface sans projet
    Et je filtre les dossiers récents avec « introuvable »
    Alors la page indique qu'aucun dossier récent ne correspond
    Quand j'efface le filtre des dossiers récents
    Alors la page demande un dossier, avec ces dossiers récents :
      | atlas | 0 sessions |
      | notes | 0 sessions |

  Scénario: distinguer les chemins de deux dossiers homonymes sur un téléphone
    Étant donné Octave ouvert sans projet
    Et une fenêtre étroite comme un téléphone
    Et le dossier « client-a/projets/application/packages/frontend » ouvert ensuite, sans session
    Et le dossier « client-b/projets/application/packages/frontend » ouvert ensuite, sans session
    Quand j'ouvre l'interface sans projet
    Alors les deux chemins des dossiers « frontend » sont lisibles en entier

  Scénario: saisir le chemin d'un dossier
    Étant donné Octave ouvert sans projet
    Quand j'ouvre l'interface sans projet
    Et je saisis le chemin du dossier « projet-b »
    Alors l'accueil propose de créer dans le dossier « projet-b »

  Scénario: la question du dossier occupe seule la page
    Étant donné Octave ouvert sans projet
    Quand j'ouvre l'interface sans projet
    Alors la page demande un dossier
    Et aucun encart n'accompagne la question du dossier
    Et le logo du fond bouge

  Scénario: choisir le dossier dans la fenêtre du système
    Étant donné Octave ouvert sans projet
    Et la fenêtre de choix de dossier du système, où l'on choisira le dossier « projet-c »
    Quand j'ouvre l'interface sans projet
    Et je demande la fenêtre de choix de dossier
    Alors l'accueil propose de créer dans le dossier « projet-c »

  Scénario: Entrée annonce le choix du dossier puis envoie le premier message une seule fois
    Étant donné un premier accueil connecté sans projet
    Et la fenêtre de choix de dossier du système, où l'on choisira le dossier « atlas »
    Quand j'ouvre l'interface sans projet
    Et je prépare sur l'accueil « Explique ce projet »
    Alors le bouton et la saisie annoncent le choix du dossier suivi de l'envoi
    Quand j'appuie sur Entrée dans le premier message
    Alors le seul message envoyé dans le fil est « Explique ce projet »
    Et une seule session a été lancée dans « atlas »

  Scénario: annuler le choix à l'envoi garde le brouillon et ses pièces, choisir ensuite par le bouton du dossier n'envoie rien
    Étant donné un premier accueil connecté sans projet
    Quand j'ouvre l'interface sans projet
    Et je prépare sur l'accueil « Compare ces fichiers »
    Et je joins les fichiers « a.txt » et « b.txt »
    Et je choisis sur l'accueil le modèle « gpt-essai-pro » et l'effort « High »
    Et je clique sur le choix du dossier avec envoi
    Alors le champ du premier message a le focus
    Et la saisie de l'accueil contient « Compare ces fichiers »
    Et je peux retirer la pièce jointe « a.txt »
    Et je peux retirer la pièce jointe « b.txt »
    Et l'accueil annonce le modèle « gpt-essai-pro » et l'effort « High »
    Quand je choisis « atlas » par le bouton du dossier seul
    Alors l'accueil propose de créer dans le dossier « atlas »
    Et la saisie de l'accueil contient « Compare ces fichiers »
    Et la barre latérale ne montre aucune session en cours

  Scénario: sans sélecteur, saisir un chemin puis confirmer l'envoi séparément
    Étant donné un premier accueil connecté sans projet
    Et une fenêtre de choix de dossier indisponible
    Quand j'ouvre l'interface sans projet
    Et je prépare sur l'accueil « Résume le projet »
    Et je clique sur le choix du dossier avec envoi
    Alors le champ du chemin reste ouvert
    Et la saisie de l'accueil contient « Résume le projet »
    Quand je choisis un dossier dans la fenêtre du système depuis l'accueil
    Alors le champ du chemin reste ouvert
    Quand je confirme le chemin manuel « atlas » au clavier
    Alors le champ du premier message a le focus
    Et l'accueil propose de créer dans le dossier « atlas »
    Et la barre latérale ne montre aucune session en cours
    Quand j'appuie sur Entrée dans le premier message
    Alors le seul message envoyé dans le fil est « Résume le projet »

  Scénario: la création refusée après le choix du dossier conserve la demande pour un nouvel essai
    Étant donné un premier accueil connecté sans projet
    Et la fenêtre de choix de dossier du système, où l'on choisira le dossier « atlas »
    Et un lanceur qui attend avant de créer la session
    Quand j'ouvre l'interface sans projet
    Et je prépare sur l'accueil « Relis mon travail »
    Et je clique sur le choix du dossier avec envoi
    Et le lanceur refuse la création
    Alors l'accueil propose de créer dans le dossier « atlas »
    Et la saisie de l'accueil contient « Relis mon travail »
    Et le champ du premier message a le focus

  Scénario: le premier message peut se préparer avant de choisir un dossier
    Étant donné Octave ouvert sans projet
    Et un moteur dont aucun fournisseur n'est connecté
    Quand j'ouvre l'interface sans projet
    Alors la bienvenue présente Octave
    Quand je commence la configuration
    Et je me connecte à ChatGPT depuis le premier lancement
    Et l'autorisation de ChatGPT aboutit
    Et je choisis la piste « Explain this project »
    Alors le premier message de l'accueil commence par « Read the README »
    Et le champ du premier message a le focus

  Scénario: la session d'attente reste cachée tant que le lanceur n'a pas répondu
    Étant donné Octave ouvert sans projet
    Et un lanceur qui lit encore les dossiers
    Quand j'ouvre l'interface sans projet
    Et la page est en direct avec son moteur
    Alors la page demande un dossier
    Et la barre latérale ne montre aucune session en cours

  Scénario: relire les dossiers récents après un échec du lanceur
    Étant donné Octave ouvert sans projet
    Et un lanceur qui n'arrive pas à lire les dossiers
    Et le dossier « projet-a » ouvert, avec une session terminée commencée par « Compare les deux parseurs »
    Quand j'ouvre l'interface sans projet
    Alors la page demande un dossier
    Et la page dit que les dossiers n'ont pas pu être lus
    Quand le lanceur peut de nouveau lire les dossiers
    Et je relance leur lecture
    Alors le dossier récent « projet-a » est proposé

  Scénario: une session passée évite de rejouer la bienvenue même sans accès
    Étant donné Octave ouvert sans projet
    Et un moteur dont aucun fournisseur n'est connecté
    Et le dossier « projet-a » ouvert, avec une session terminée commencée par « Compare les deux parseurs »
    Quand j'ouvre l'interface sans projet
    Alors la bienvenue ne revient pas
    Quand je choisis le dossier récent « projet-a »
    Et je lance la session depuis l'accueil
    Alors la session dit qu'il faut connecter un fournisseur
    Et la bienvenue ne revient pas

  Scénario: vider le chemin saisi laisse la saisie ouverte
    Étant donné Octave ouvert sans projet
    Quand j'ouvre l'interface sans projet
    Et je saisis le chemin du dossier « projet-b »
    Et je vide le chemin depuis le menu du dossier
    Alors le champ du chemin reste ouvert

  Scénario: aucune adresse ne mène à la session d'attente
    Étant donné Octave ouvert sans projet
    Quand j'ouvre l'interface sans projet
    Alors la page demande un dossier
    Quand j'ouvre l'adresse « / » dans le même onglet
    Alors la page demande un dossier
    Quand j'ouvre les réglages
    Et je reviens en arrière dans le navigateur
    Alors la page demande un dossier

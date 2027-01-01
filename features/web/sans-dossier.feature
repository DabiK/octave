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

# language: fr
# Serveurs : les préparer dans les réglages, puis y continuer une session depuis la pastille « Local ».
Fonctionnalité: Continuer une session sur un serveur
  La pastille « Local » de la saisie dit où tourne la session. Son menu la continue sur un serveur prêt.
  Les réglages vérifient un serveur par SSH et guident son installation : chaque commande s'ouvre dans le terminal de la personne.
  Rien ne part avant que la personne ait lu ce qui part et accepté.

  Scénario: préparer un serveur étape par étape
    Étant donné le serveur « vps » sans Octave
    Et l'interface ouverte sur la session
    Quand je choisis « Continue on a server… » dans le menu « Local »
    Et je vérifie le serveur « vps »
    Alors l'étape « Install Octave on the server » est « To do »
    Et le serveur « vps » n'est pas prêt
    Quand j'ouvre l'étape « Install Octave on the server » dans le terminal et qu'elle installe Octave sur « vps »
    Et je reviens dans l'app
    Alors l'étape « Install Octave on the server » est « Done »
    Et le serveur « vps » est prêt

  Scénario: un accès root mène au compte d'Octave
    Étant donné le serveur « vps » joint en root, avec Octave dans le compte « octave »
    Et l'interface ouverte sur la session
    Quand je choisis « Continue on a server… » dans le menu « Local »
    Et je vérifie le serveur « vps »
    Alors l'étape « Give Octave its own account » est « To do »
    Quand je passe au compte « octave@vps »
    Alors le serveur « octave@vps » est prêt

  Scénario: un serveur injoignable dit quoi essayer
    Étant donné le serveur « vps » prêt
    Et l'interface ouverte sur la session
    Quand je choisis « Manage servers » dans le menu « Local »
    Et je vérifie le serveur « absent »
    Alors l'étape « Connect over SSH » propose la commande « ssh absent »
    Et la liste des serveurs ne montre pas « absent »

  Scénario: continuer la session sur un serveur
    Étant donné le serveur « vps » prêt
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Range le garage »
    Et je choisis « Continue on vps » dans le menu « Local »
    Et je demande à voir ce qui part
    Alors la fenêtre montre ce qui part, et que « .env » reste ici
    Quand j'ajoute « .env » et j'accepte le déplacement
    Et je réduis la fenêtre du déplacement
    Alors l'envoi vers « vps » reste visible, sans annoncer de panne
    Quand le serveur a tout reçu
    Alors la fenêtre donne la commande pour continuer sur « vps »
    Et « .env » est parti avec la session
    Quand je ferme la fenêtre du déplacement
    Alors la session relue « Range le garage » dit qu'elle est sur « vps »

  Scénario: refuser le déplacement et rouvrir la session ici
    Étant donné le serveur « vps » prêt
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Range le garage »
    Et je choisis « Continue on vps » dans le menu « Local »
    Et je demande à voir ce qui part
    Et je garde la session ici puis je la rouvre
    Alors la session est de nouveau au repos
    Et le fil montre mon message « Range le garage »

  Scénario: un fichier qui a disparu ne bloque pas la fenêtre
    Étant donné le serveur « vps » prêt
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Range le garage »
    Et je choisis « Continue on vps » dans le menu « Local »
    Et je demande à voir ce qui part
    Et le fichier « .env » disparaît du projet
    Et j'ajoute « .env » et j'accepte le déplacement
    Alors la fenêtre du déplacement dit « .env does not exist. »
    Quand je garde la session ici puis je la rouvre
    Alors la session est de nouveau au repos

  Scénario: un dossier ajouté montre ce qu'il contient avant de partir
    Étant donné le serveur « vps » prêt
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Range le garage »
    Et je choisis « Continue on vps » dans le menu « Local »
    Et je demande à voir ce qui part
    Et j'ajoute « config/ » et j'accepte le déplacement d'un double-clic
    Alors la fenêtre du déplacement dit « config/prod.pem »
    Quand j'accepte le déplacement
    Et le serveur a tout reçu
    Alors la fenêtre donne la commande pour continuer sur « vps »

  Scénario: un échec survenu sans fenêtre attend la suivante
    Étant donné le serveur « vps » prêt
    Et un déplacement vers « vps » dont la fin s'est perdue
    Et l'interface ouverte sur la session
    Alors la fenêtre du déplacement dit « may already be there »
    Quand je ferme le résultat du déplacement
    Et je recharge l'onglet de la page
    Alors aucune fenêtre de déplacement ne revient

  Scénario: une session sans message n'a rien à déplacer
    Étant donné le serveur « vps » prêt
    Et l'interface ouverte sur la session
    Alors le menu « Local » demande d'abord un message avant de continuer sur « vps »

  Scénario: continuer une session passée depuis la barre latérale
    Étant donné le serveur « vps » prêt
    Et une session passée « Trie les photos » du dossier « photos », qui a répondu « Fait »
    Et l'interface ouverte sur la session
    Quand je déplie le dossier « photos » dans la liste des sessions
    Et je demande à continuer la session passée « Trie les photos » sur un serveur
    Et je demande à voir ce qui part
    Alors la fenêtre montre ce qui part, et que « .env » reste ici

  Scénario: le déplacement attend l’enregistrement d’un fichier en cours de saisie
    Étant donné un projet avec du code et un guide Markdown
    Et le serveur « vps » prêt
    Et la session de la page « Analyse du parseur »
    Et l'interface ouverte sur la session
    Quand j'ouvre l'explorateur de fichiers
    Et je sélectionne « guide.md » dans l'explorateur
    Et je saisis « brouillon local » dans le fichier sans enregistrer
    Alors le menu « Local » demande d’enregistrer les fichiers avant de continuer sur « vps »

  Scénario: la barre latérale ne déplace pas une session dont un fichier reste en cours de saisie
    Étant donné un projet avec du code et un guide Markdown
    Et le serveur « vps » prêt
    Et la session de la page « Analyse du parseur »
    Et une autre session « Revue du parseur » servie par un second moteur du lanceur
    Et l'interface ouverte sur la session
    Quand j'ouvre l'explorateur de fichiers
    Et je sélectionne « guide.md » dans l'explorateur
    Et je saisis « brouillon local » dans le fichier sans enregistrer
    Et j'ouvre la session « Revue du parseur » dans la liste des sessions
    Alors l'onglet est en direct sur la session « Revue du parseur »
    Quand je demande à continuer la session passée « Analyse du parseur » sur un serveur
    Et je demande à voir ce qui part
    Alors la fenêtre du déplacement dit « Save your file edits first. »

  Scénario: comprendre ce qui reste sur le serveur avant de choisir un worktree
    Étant donné le serveur « vps » prêt
    Et un retour de « vps » avec un conflit Git
    Et l'interface ouverte sur la session
    Alors la fenêtre du déplacement dit « Remote commits and staging stay on vps »
    Et la fenêtre du déplacement dit « The project copy on the server is kept »
    Et je peux choisir un worktree mais pas encore écraser le conflit

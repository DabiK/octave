# language: fr
# Bots persistants : la section de la barre latérale, la création, la conversation et le panneau de droite.
Fonctionnalité: Bots persistants
  Un bot est un agent qui dure : il a un nom, une mémoire et une conversation qui reprend où elle en était.
  Ses bots sont listés au-dessus des sessions, avec ce qui attend une décision. Ouvrir un bot montre sa conversation
  et, à droite, un panneau qui s'ouvre et se ferme sur sa mémoire, ses objectifs et ses réglages.

  Scénario: un nom suffit pour créer un premier bot
    Étant donné un service sans aucun bot
    Et l'interface ouverte sur la session
    Quand j'accepte l'invitation à créer un premier bot
    Et je crée le bot « Iris »
    Alors la conversation du bot « Iris » est ouverte
    Et le panneau du bot montre « Nothing remembered yet. »

  Scénario: choisir le modèle à la création, puis en changer dans les réglages
    Étant donné un service sans aucun bot
    Et l'interface ouverte sur la session
    Quand j'accepte l'invitation à créer un premier bot
    Et je propose le nom « Iris » pour ce bot
    Et je choisis le modèle « gpt-essai-pro » pour ce bot
    Et je valide la création du bot
    Et je passe l'étape du canal
    Et j'ouvre la vue « Settings » du bot
    Alors le bot tourne sur le modèle « gpt-essai-pro »
    Quand je choisis le modèle « gpt-essai » pour ce bot
    Alors le bot tourne sur le modèle « gpt-essai »
    Quand je recharge la page du bot
    Alors le bot tourne sur le modèle « gpt-essai »

  Scénario: un nom déjà pris est refusé sans perdre la saisie
    Étant donné le bot « Nestor » qui travaille depuis deux semaines
    Et l'interface ouverte sur la session
    Quand je demande un nouveau bot
    Et je propose le nom « Nestor » pour ce bot
    Alors la création répond « A bot is already named Nestor. »
    Et le nom saisi reste « Nestor »

  Scénario: la barre latérale dit ce que chaque bot attend
    Étant donné le bot « Nestor » qui travaille depuis deux semaines
    Et le bot « Iris » qui vient d'être créé
    Et l'interface ouverte sur la session
    Alors la ligne du bot « Nestor » porte « 4 decisions for you »
    Et la ligne du bot « Nestor » porte « 2 unread »
    Et la ligne du bot « Iris » dit « Idle »
    Quand le bot « Iris » se met au travail
    Alors la ligne du bot « Iris » dit « Working »

  Scénario: ouvrir un bot reprend sa conversation, avec sa mémoire à droite
    Étant donné le bot « Nestor » qui travaille depuis deux semaines
    Et l'interface ouverte sur la session
    Quand j'ouvre le bot « Nestor »
    Alors la conversation du bot « Nestor » est ouverte
    Et le fil montre mon message « Où en est la migration ? »
    Et le panneau du bot montre « 48 memories. »
    Quand j'envoie le message « Et demain ? »
    Alors le fil montre la réponse « Nestor a bien reçu : Et demain ? »

  Scénario: fermer le panneau laisse la conversation seule, le rouvrir revient à la même vue
    Étant donné le bot « Nestor » qui travaille depuis deux semaines
    Et l'interface ouverte sur la session
    Quand j'ouvre le bot « Nestor »
    Et j'ouvre la vue « Goals » du bot
    Et je ferme le panneau du bot par Échap
    Alors la conversation du bot « Nestor » est ouverte
    Et le panneau du bot est fermé
    Quand je rouvre le panneau du bot
    Alors la vue « Goals » du bot est affichée

  Scénario: l'en-tête d'un bot ne propose ni ses fichiers ni un panneau de session vide
    Étant donné le bot « Nestor » qui travaille depuis deux semaines
    Et l'interface ouverte sur la session
    Alors l'en-tête propose les fichiers et le panneau de session
    Quand j'ouvre le bot « Nestor »
    Alors la conversation du bot « Nestor » est ouverte
    Et l'en-tête ne propose ni les fichiers ni le panneau de session

  Scénario: un sous-agent lancé par le bot se retrouve depuis l'en-tête
    Étant donné le bot « Nestor » qui travaille depuis deux semaines
    Et l'interface ouverte sur la session
    Quand j'ouvre le bot « Nestor »
    Alors la conversation du bot « Nestor » est ouverte
    Quand le bot « Nestor » confie une vérification au sous-agent « Relecteur »
    Alors l'en-tête propose le panneau de session, sans les fichiers
    Quand j'ouvre le panneau de session
    Et je choisis la carte « Agents »
    Alors l'onglet actif du panneau est « Agents »
    Quand le sous-agent du bot « Nestor » a fini
    Et j'ouvre le bot « Nestor »
    Et je recharge la page du bot
    Alors l'en-tête propose le panneau de session, sans les fichiers

  Scénario: refermer le panneau de session d'un bot ne perd ni le focus ni un onglet ouvert
    Étant donné le bot « Nestor » qui travaille depuis deux semaines
    Et l'interface ouverte sur la session
    Quand j'ouvre le bot « Nestor »
    Alors la conversation du bot « Nestor » est ouverte
    Quand j'ouvre la vue « panel » de la conversation du bot « Nestor » par son adresse
    Et je ferme le panneau de session
    Alors l'en-tête ne propose ni les fichiers ni le panneau de session
    Et le bouton du panneau du bot a le focus
    Quand j'ouvre la vue « cells » de la conversation du bot « Nestor » par son adresse
    Et je ferme le panneau de session
    Alors l'en-tête propose le panneau de session, sans les fichiers

  Scénario: recharger la page garde le bot et la vue du panneau
    Étant donné le bot « Nestor » qui travaille depuis deux semaines
    Et l'interface ouverte sur la session
    Quand j'ouvre le bot « Nestor »
    Et j'ouvre la vue « Automations » du bot
    Et je recharge la page du bot
    Alors la conversation du bot « Nestor » est ouverte
    Et la vue « Automations » du bot est affichée

  Scénario: revenir à une session ordinaire referme le panneau du bot
    Étant donné le bot « Nestor » qui travaille depuis deux semaines
    Et l'interface ouverte sur la session
    Quand j'ouvre le bot « Nestor »
    Alors la conversation du bot « Nestor » est ouverte
    Quand je reviens en arrière dans le navigateur
    Alors le panneau du bot est fermé
    Et aucun bot n'est choisi dans la barre latérale

  Scénario: un bot arrêté attend qu'on le démarre
    Étant donné le bot « Nestor » qui travaille depuis deux semaines
    Et le bot « Nestor » est arrêté
    Et l'interface ouverte sur la session
    Quand j'ouvre le bot « Nestor »
    Alors la conversation est remplacée par « Nestor is stopped. »
    Et le panneau du bot montre « 48 memories. »
    Quand je choisis « Start Nestor » à la place de la conversation
    Alors la conversation du bot « Nestor » est ouverte

  Scénario: un bot en panne dit pourquoi et mène au choix du modèle
    Étant donné le bot « Nestor » qui travaille depuis deux semaines
    Et le bot « Nestor » n'a pas pu démarrer : « The model refused the connection. »
    Et l'interface ouverte sur la session
    Quand j'ouvre le bot « Nestor »
    Alors la conversation est remplacée par « The model refused the connection. »
    Quand je choisis « Choose a model » à la place de la conversation
    Alors la vue « Settings » du bot est affichée
    Quand je choisis « Try again » à la place de la conversation
    Alors la conversation est remplacée par « The model refused the connection. »
    Quand je choisis le modèle « gpt-essai-pro » pour ce bot
    Et je choisis « Try again » à la place de la conversation
    Alors la conversation du bot « Nestor » est ouverte

  Scénario: un bot dont les données ne se lisent plus se supprime sans être ouvert
    Étant donné le bot « Nestor » qui travaille depuis deux semaines
    Et le bot « Iris » qui vient d'être créé
    Et les données du bot « Nestor » ne se lisent plus
    Et l'interface ouverte sur la session
    Quand j'ouvre le bot « Nestor »
    Alors la conversation est remplacée par « This bot's data cannot be read. »
    Quand je choisis « Delete this bot » à la place de la conversation
    Et je choisis « Delete it » à la place de la conversation
    Alors le bot « Nestor » n'est plus dans la liste
    Et la ligne du bot « Iris » dit « Idle »

  Scénario: arrêter un bot depuis ses réglages ne le relance pas
    Étant donné le bot « Nestor » qui travaille depuis deux semaines
    Et l'interface ouverte sur la session
    Quand j'ouvre le bot « Nestor »
    Et j'ouvre la vue « Settings » du bot
    Et j'arrête le bot
    Alors la conversation est remplacée par « Nestor is stopped. »
    Et la vue « Settings » du bot est affichée
    Et la ligne du bot « Nestor » dit « Stopped »

  Scénario: un bot relancé rouvre sa conversation sans fermer le panneau
    Étant donné le bot « Nestor » qui travaille depuis deux semaines
    Et l'interface ouverte sur la session
    Quand j'ouvre le bot « Nestor »
    Alors la conversation du bot « Nestor » est ouverte
    Quand j'ouvre la vue « Goals » du bot
    Et le service relance le moteur du bot « Nestor »
    Alors la conversation du bot « Nestor » se rouvre sur une nouvelle session
    Et la vue « Goals » du bot est affichée

  Scénario: dans une fenêtre étroite, le panneau prend la place de la conversation
    Étant donné le bot « Nestor » qui travaille depuis deux semaines
    Et le bot « Iris » qui vient d'être créé
    Et l'interface ouverte sur la session
    Quand j'ouvre le bot « Nestor »
    Et la fenêtre passe à 720 pixels de large
    Alors le panneau du bot cache la conversation
    Quand je ferme le panneau du bot par Échap
    Alors la conversation du bot « Nestor » est ouverte
    Quand je passe au bot « Iris » depuis le nom du bot
    Alors la conversation du bot « Iris » est ouverte
    Et la page elle-même ne défile pas : rien ne dépasse de la fenêtre

  Scénario: ouvrir un bot depuis l'accueil, sans projet choisi
    Étant donné l'app ouverte sans projet, avec le bot « Nestor » qui travaille depuis deux semaines
    Quand j'ouvre le bot « Nestor »
    Alors la conversation du bot « Nestor » est ouverte
    Et le panneau du bot montre « 48 memories. »

  Scénario: la page attend la liste des bots, puis la montre
    Étant donné le bot « Nestor » qui travaille depuis deux semaines
    Et un service des bots qui tarde à répondre
    Et l'interface ouverte sur la session
    Alors la section des bots dit « Reading… »
    Quand le service des bots répond
    Alors la ligne du bot « Nestor » dit « Nestor »

  Scénario: un service d'une version sans bots n'en parle pas
    Étant donné un service d'une version sans bots
    Et l'interface ouverte sur la session
    Alors la barre latérale ne parle pas de bots

  Scénario: l'adresse d'un bot supprimé n'ouvre rien
    Étant donné le bot « Nestor » qui travaille depuis deux semaines
    Et l'interface ouverte sur la session
    Quand j'ouvre l'adresse d'un bot qui n'existe plus
    Alors la page dit que cette adresse est inconnue

  Scénario: un nom pris ne se distingue ni par la casse ni par les espaces
    Étant donné le bot « Nestor » qui travaille depuis deux semaines
    Et l'interface ouverte sur la session
    Quand je demande un nouveau bot
    Et je propose le nom « nestor  » pour ce bot
    Alors la création répond « A bot is already named nestor. »

  Scénario: sans aucun bot, la page ne garde pas de connexion
    Étant donné un service sans aucun bot
    Et l'interface ouverte sur la session
    Alors la page interroge le service des bots sans rien laisser en attente
    Quand j'accepte l'invitation à créer un premier bot
    Et je crée le bot « Iris »
    Alors la page attend le prochain changement auprès du service des bots

  Scénario: un message en cours de saisie suit le bot quand son moteur redémarre
    Étant donné le bot « Nestor » qui travaille depuis deux semaines
    Et l'interface ouverte sur la session
    Quand j'ouvre le bot « Nestor »
    Alors la conversation du bot « Nestor » est ouverte
    Quand je garde le brouillon « Prépare la liste des hôtes. » dans la session
    Et le service relance le moteur du bot « Nestor »
    Alors la conversation du bot « Nestor » se rouvre sur une nouvelle session
    Et la zone de saisie contient « Prépare la liste des hôtes. »
    Quand je recharge la page du bot
    Alors la zone de saisie contient « Prépare la liste des hôtes. »

  Scénario: ouvrir un autre bot pendant qu'un premier redémarre ne ramène pas au premier
    Étant donné le bot « Nestor » qui travaille depuis deux semaines
    Et le bot « Iris » qui vient d'être créé
    Et le bot « Iris » est arrêté
    Et l'interface ouverte sur la session
    Quand j'ouvre le bot « Nestor »
    Alors la conversation du bot « Nestor » est ouverte
    Quand j'ouvre le bot « Iris » pendant que celui du bot « Nestor » redémarre
    Alors la conversation est remplacée par « Iris is stopped. »
    Et la page n'a pas rouvert le bot « Nestor » d'elle-même
    Et la conversation est remplacée par « Iris is stopped. »

  Scénario: dans une fenêtre étroite, une session ordinaire mène aux bots
    Étant donné le bot « Nestor » qui travaille depuis deux semaines
    Et l'interface ouverte sur la session
    Et la fenêtre passe à 420 pixels de large
    Quand je choisis le bot « Nestor » dans l'en-tête de la session
    Alors la conversation du bot « Nestor » est ouverte
    Quand je reviens en arrière dans le navigateur
    Et je demande un nouveau bot dans l'en-tête de la session
    Et je crée le bot « Iris »
    Alors la conversation du bot « Iris » est ouverte
    Et la page elle-même ne défile pas : rien ne dépasse de la fenêtre

  Scénario: sur un téléphone, les bots s'ouvrent même sans projet
    Étant donné l'app ouverte sans projet, avec le bot « Nestor » qui travaille depuis deux semaines
    Et la fenêtre passe à 420 pixels de large
    Quand je choisis le bot « Nestor » dans l'en-tête de la session
    Alors la conversation du bot « Nestor » est ouverte

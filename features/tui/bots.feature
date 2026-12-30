# language: fr
Fonctionnalité: Bots au terminal
  Sur un serveur, il n'y a ni page ni fenêtre. La commande octave bot et l'écran /bots montrent les bots du service, les mêmes
  que dans l'app, et permettent de les créer, de leur parler, de leur répondre et de les supprimer.

  Scénario: un bot se crée, s'ouvre, s'arrête et se supprime au terminal, et l'app voit le même
    Étant donné un ordinateur où Octave ne tourne pas
    Quand la personne liste ses bots
    Alors rien ne démarre, et le terminal dit comment lancer Octave
    Quand elle crée un bot, puis ouvre sa conversation
    Alors il répond, et l'app montre le même bot
    Et l'arrêter ou le démarrer au terminal se voit dans l'app
    Et le supprimer demande une confirmation, puis efface son dossier

  Scénario: l'écran /bots crée un bot, ouvre sa conversation, répond à ses demandes et le supprime
    Étant donné une session ouverte au terminal
    Quand la personne tape /bots et nomme un nouveau bot
    Alors sa conversation s'ouvre
    Et un message à envoyer se lit en entier, avec l'avis qu'il suit un texte extérieur, avant d'être accepté ou refusé
    Et une touche Entrée de trop n'envoie rien
    Et un objectif proposé se lance de la même façon
    Et supprimer le bot affiché rend la main sans proposer d'y revenir

  Scénario: un bot se relie à Telegram au terminal, y répond, obéit aux commandes et se déconnecte
    Étant donné un bot créé au terminal, et le jeton donné par BotFather
    Quand la personne le relie à Telegram
    Alors le terminal affiche un lien et un code, sans jamais montrer le jeton
    Quand elle envoie ce code depuis Telegram
    Alors le bot lui répond là-bas, avec la même conversation que dans Octave
    Et les commandes montrent son état, arrêtent un tour, résument ou recommencent la conversation
    Quand elle le déconnecte
    Alors plus rien n'y est relié

  Scénario: l'écran /bots relie Telegram, attend le code, puis le retire
    Étant donné la conversation d'un bot ouverte au terminal
    Quand la personne ouvre /bots, puis Connections, et colle son jeton
    Alors le jeton ne s'affiche pas, et l'écran attend le code
    Quand le code arrive depuis Telegram
    Alors l'écran le dit, et ce qu'elle écrit depuis Telegram paraît aussi dans la conversation
    Et la même liste permet de déconnecter le bot

  Scénario: les réglages d'un bot se changent tous au terminal, et un refus garde la saisie
    Étant donné un bot créé au terminal
    Quand la personne ouvre /bots, puis Settings
    Alors elle change son identité, son dossier, son modèle, ses heures, ses webhooks et ses notifications
    Et une valeur refusée revient à corriger, avec la raison
    Et Échap ne perd pas un long texte du premier coup

  Scénario: l'écran ouvert sur un bot le suit quand un réglage le redémarre, puis dans son nouveau dossier
    Étant donné la conversation d'un bot ouverte au terminal
    Quand un réglage changé dans l'app le redémarre
    Alors l'écran rouvre la même conversation
    Quand il change de dossier pendant qu'une liste est ouverte
    Alors la liste reste en place, puis l'écran montre la nouvelle conversation

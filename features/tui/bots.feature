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

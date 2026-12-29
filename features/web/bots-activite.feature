# language: fr
# Activité : ce que le bot veut envoyer, ce qu'il a à dire, ce qui entre et ce qui sort.
Fonctionnalité: Activité d'un bot
  Rien ne part vers l'extérieur sans mon accord. Les notifications non lues se voient, et chacune mène à ce dont elle parle.

  Contexte:
    Étant donné le bot « Nestor » qui travaille depuis deux semaines

  Scénario: approuver un envoi
    Étant donné la vue « Activity » du bot « Nestor » ouverte
    Quand je réponds « Send » à « Bonjour, c’est noté : votre séjour passe du 4 au 11 janvier, sans frais. »
    Alors le panneau du bot montre « Nothing to approve. »
    Et la ligne « Bonjour, c’est noté » du trafic dit « Sent »

  Scénario: refuser un envoi
    Étant donné la vue « Activity » du bot « Nestor » ouverte
    Quand je réponds « Reject » à « Bonjour, c’est noté : votre séjour passe du 4 au 11 janvier, sans frais. »
    Alors le panneau confirme « Rejected. Nothing left. »
    Et la ligne « Bonjour, c’est noté » du trafic dit « Rejected »

  Scénario: un envoi déjà traité ailleurs le dit
    Étant donné un service qui refuse de décider d'un envoi : « This message is no longer waiting. »
    Et la vue « Activity » du bot « Nestor » ouverte
    Quand je réponds « Send » à « Bonjour, c’est noté : votre séjour passe du 4 au 11 janvier, sans frais. »
    Alors le panneau refuse avec « This message is no longer waiting. »

  Scénario: une notification mène à ce dont elle parle
    Étant donné la vue « Activity » du bot « Nestor » ouverte
    Quand j'ouvre la notification « Goal finished, says Nestor »
    Alors la vue « Goals » du bot est affichée
    Et « Passer l’acompte à 30 % partout » montre « Reste la vérification en production. »
    Et la ligne du bot « Nestor » porte « 1 unread »

  Scénario: tout marquer comme lu
    Étant donné la vue « Activity » du bot « Nestor » ouverte
    Quand je choisis « Mark all as read » dans le panneau
    Alors la ligne du bot « Nestor » n'a plus de non-lu

  Scénario: lire ce qui est entré et ce qui n'est pas parti
    Étant donné la vue « Activity » du bot « Nestor » ouverte
    Alors la ligne « Demande de l’auberge des Pins » du trafic dit « From Hook · Support desk »
    Et la ligne « Bilan du matin. » du trafic dit « The address answered 503. »

  Scénario: une nouvelle s'affiche dans le système quand la fenêtre n'est pas regardée
    Étant donné une fenêtre qui n'est pas regardée, avec les notifications du système permises
    Et l'interface ouverte sur la session
    Quand le bot « Nestor » annonce « Migration finished »
    Alors le système affiche la notification « Migration finished »
    Quand j'ouvre la notification du système
    Alors la vue « Goals » du bot est affichée

  Scénario: remonter jusqu'aux plus anciennes nouvelles
    Étant donné le bot « Nestor » a gardé 120 vieilles nouvelles et autant de vieilles demandes
    Et la vue « Activity » du bot « Nestor » ouverte
    Quand je remonte ses notifications et son trafic jusqu'au début
    Alors le panneau liste 124 notifications et 127 lignes de trafic

  Scénario: un onglet masqué ne garde pas de connexion, et ses notifications arrivent quand même
    Étant donné une fenêtre qui n'est pas regardée, avec les notifications du système permises
    Et l'interface ouverte sur la session
    Alors la page attend le prochain changement auprès du service des bots
    Quand l'onglet est masqué
    Alors la page interroge le service des bots sans rien laisser en attente
    Quand le bot « Nestor » annonce « Migration finished »
    Alors le système affiche la notification « Migration finished »
    Quand l'onglet est de nouveau affiché
    Alors la page attend le prochain changement auprès du service des bots

  Scénario: une notification arrivée pendant une panne du service s'affiche à son retour
    Étant donné une fenêtre qui n'est pas regardée, avec les notifications du système permises
    Et l'interface ouverte sur la session
    Alors la page attend le prochain changement auprès du service des bots
    Quand le service des bots tombe
    Et le bot « Nestor » annonce « Migration finished »
    Et le service des bots revient
    Alors le système affiche la notification « Migration finished »

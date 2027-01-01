# language: fr
# Ce que la page montre quand sa connexion au moteur tombe, revient, perd un envoi ou ne peut plus reprendre.
Fonctionnalité: Connexion au moteur, coupures et reprise
  La page suit son moteur par une connexion directe. Quand elle tombe, un bandeau le dit et la page se reconnecte
  seule : le fil reprend là où il s'était arrêté, sans trou ni doublon. Un message écrit hors ligne attend la
  reconnexion pour partir. Un message dont l'arrivée n'a pas été confirmée n'est jamais renvoyé d'office : la page
  le montre arrivé si le moteur l'a reçu, sinon il revient dans la saisie. Un moteur d'une autre version ou arrêté
  met fin aux essais, avec une raison lisible.

  Contexte:
    Étant donné une connexion entre la page et le moteur qui peut tomber

  Scénario: un message écrit hors ligne part à la reconnexion
    Étant donné l'interface ouverte sur la session
    Quand la connexion au moteur tombe
    Alors le bandeau de connexion dit « Lost connection to the engine »
    Quand j'envoie le message « Bonjour »
    Alors la saisie hors ligne dit « Your message is saved as a draft and will be sent when you reconnect. »
    Et le fil n'a pas reçu mon message « Bonjour »
    Quand le moteur redevient joignable
    Alors le bandeau de connexion a disparu
    Et le fil montre mon message « Bonjour »
    Et le fil montre la réponse « Réponse à Bonjour »
    Et la session est de nouveau au repos

  Scénario: hors ligne, le tour en cours ne peut être ni réorienté ni arrêté
    Étant donné un agent qui exécute une cellule affichant « 1 » puis attend la suite de son tour
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Compte »
    Alors le fil montre la cellule 1 terminée
    Et la saisie propose de réorienter et d'arrêter le tour
    Quand la connexion au moteur tombe
    Alors la saisie hors ligne n'offre ni réorientation ni arrêt du tour

  Scénario: le fil reprend après une coupure sans trou ni doublon
    Étant donné un agent qui exécute une cellule affichant « 1 » puis attend la suite de son tour
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Compte »
    Alors le fil montre la cellule 1 terminée
    Quand la connexion au moteur tombe
    Alors le bandeau de connexion dit « Lost connection to the engine »
    Quand pendant la coupure, l'agent exécute une cellule affichant « 2 » et répond « Fini. »
    Et le moteur redevient joignable
    Alors le bandeau de connexion a disparu
    Et le fil montre mon message « Compte »
    Et le fil montre la réponse « Fini. »
    Quand je déplie les groupes du fil
    Alors le fil montre la cellule 1 terminée
    Et le fil montre la cellule 2 terminée
    Et le fil compte 2 cellules
    Et la session est de nouveau au repos

  Scénario: un message arrivé au moteur dont l'accusé s'est perdu est confirmé au retour
    Étant donné que la connexion tombera juste après l'arrivée de mon prochain message au moteur
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Lance les tests »
    Alors le fil montre mon message « Lance les tests »
    Et le fil montre la réponse « Réponse à Lance les tests »
    Et la saisie est vide et n'avertit de rien

  Scénario: un message perdu en route revient dans la saisie sans être renvoyé
    Étant donné que la connexion tombera pendant l'envoi de mon prochain message, avant son arrivée au moteur
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Lance les tests »
    Alors la saisie contient de nouveau « Lance les tests »
    Et la saisie avertit que l'envoi n'est pas confirmé : « The engine did not confirm delivery. Check the thread before sending again. »
    Et le fil n'a pas reçu mon message « Lance les tests »
    Quand je renvoie le message revenu dans la saisie
    Alors le fil montre mon message « Lance les tests »
    Et le fil montre la réponse « Réponse à Lance les tests »

  Scénario: des données illisibles venues du moteur ne cassent pas la page
    Étant donné l'interface ouverte sur la session
    Quand le moteur envoie à la page des données illisibles ou d'un genre inconnu
    Et j'envoie le message « Toujours là ? »
    Alors le fil montre mon message « Toujours là ? »
    Et le fil montre la réponse « Réponse à Toujours là ? »
    Et aucune vue de la page n'est en panne
    Et le bandeau de connexion a disparu

  Scénario: un moteur d'une autre version arrête la page sans nouvel essai
    Étant donné l'interface ouverte sur la session
    Quand le moteur revient d'une coupure dans une autre version du protocole
    Alors le bandeau de connexion dit « The engine protocol version is incompatible with this interface. »
    Et le bandeau de connexion ne propose aucun nouvel essai
    Et la saisie est fermée avec l'invite « Engine stopped »

  Scénario: l'arrêt du moteur met fin aux essais
    Étant donné l'interface ouverte sur la session
    Quand le moteur s'arrête
    Alors le bandeau de connexion dit « The engine stopped »
    Et le bandeau de connexion dit « Run npm run gui again to resume the session. »
    Et le bandeau de connexion ne propose aucun nouvel essai
    Et la saisie est fermée avec l'invite « Session closed. Run npm run gui again to continue »

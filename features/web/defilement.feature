# language: fr
# La page tient dans la fenêtre : seules ses zones défilent, jamais la page elle-même.
Fonctionnalité: Défilement de la page
  La page tient dans la fenêtre. Quand un contenu est plus haut que sa place, c'est sa zone qui défile : le fil,
  la question en attente, les réglages, le premier lancement ou l'accueil. La page elle-même ne défile pas : on ne
  peut pas la faire défiler dans le vide sous l'interface.

  Scénario: un fil plus haut que la fenêtre défile seul, sans faire défiler la page
    Étant donné un agent qui écrit « Je relis » en direct puis répond longuement de « Analyse détaillée » à « Fin de l'analyse. »
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Et le premier ? »
    Et l'agent finit le texte en cours
    Alors le fil montre une seule réponse complète, de « Analyse détaillée » à « Fin de l'analyse. »
    Et le fil dépasse de sa zone, qui défile
    Et la page elle-même ne défile pas : rien ne dépasse de la fenêtre
    Quand je remonte en haut du fil
    Alors la page elle-même ne défile pas : rien ne dépasse de la fenêtre

  Scénario: une longue question en attente défile dans son panneau, sans faire défiler la page
    Étant donné un agent qui demande « Quel rapport garder ? » parmi 12 longues options, puis attend la fin de son tour
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Range le dossier »
    Alors le panneau des questions dit « Pending question »
    Et la question en attente dépasse de sa zone, qui défile
    Et la page elle-même ne défile pas : rien ne dépasse de la fenêtre

  Scénario: dans une fenêtre très basse, les réglages défilent sans faire défiler la page
    Étant donné un moteur réglé sur le modèle « openai/gpt-essai », avec ChatGPT connecté et OpenCode Go encore à connecter
    Et l'interface ouverte sur la session
    Quand la fenêtre passe à 180 pixels de haut
    Et j'ouvre les réglages des fournisseurs
    Alors les réglages montrent OpenCode Go « Not connected »
    Et les réglages dépassent de leur zone, qui défile
    Et la page elle-même ne défile pas : rien ne dépasse de la fenêtre

  Scénario: dans une fenêtre très basse, le premier lancement défile sans faire défiler la page
    Étant donné un moteur dont aucun fournisseur n'est connecté
    Quand j'ouvre l'interface pour un premier lancement
    Et je commence la configuration
    Et la fenêtre passe à 180 pixels de haut
    Alors le premier lancement propose ChatGPT, Claude et OpenCode Go, tous « Not connected »
    Et le premier lancement dépasse de sa zone, qui défile
    Et la page elle-même ne défile pas : rien ne dépasse de la fenêtre

  Scénario: dans une fenêtre très basse, l'accueil défile sans faire défiler la page
    Étant donné le dossier « projet-a » ouvert, avec une session terminée commencée par « Compare les deux parseurs »
    Et l'interface ouverte sur la session
    Quand la fenêtre passe à 180 pixels de haut
    Et j'ouvre l'accueil
    Alors l'accueil dépasse de sa zone, qui défile
    Et la page elle-même ne défile pas : rien ne dépasse de la fenêtre

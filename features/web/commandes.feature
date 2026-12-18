# language: fr
# Commandes de la zone de saisie : /compact, /context et /help, proposées dès qu'on tape « / ».
Fonctionnalité: Commandes de la zone de saisie
  Un message qui commence par une commande ne part pas à l'agent : la page l'exécute. Taper « / » propose les
  commandes avec ce qu'elles font. /compact demande au principal de résumer son contexte, avec une consigne
  facultative sur ce qu'il faut garder : la synthèse a lieu au prochain appel du modèle, et le fil dit ce qu'elle a
  donné. /context ouvre la répartition du contexte. Un texte qui commence par un chemin, comme « /usr/bin », part
  comme un message ; pour un chemin court qui ressemble à une commande, l'avis offre de l'envoyer tel quel.

  Scénario: taper « / » propose les commandes ; Tab complète, Entrée exécute, Échap ferme la liste
    Étant donné un principal dont le fournisseur a mesuré le contexte à 117 900 jetons sur 400 000
    Et l'interface ouverte sur la session
    Quand je tape « / » dans la zone de saisie
    Alors la zone de saisie propose les commandes « /compact », « /context » et « /help »
    Quand je ferme la liste des commandes par Échap
    Alors la zone de saisie ne propose plus de commande
    Quand je tape « /co » dans la zone de saisie
    Alors la zone de saisie propose les commandes « /compact » et « /context »
    Quand je complète par Tab la commande qui suit la première
    Alors la zone de saisie contient « /context »
    Et la zone de saisie ne propose plus de commande
    Quand je tape « /cont » dans la zone de saisie
    Et je valide par Entrée la commande proposée
    Alors le panneau du contexte donne le total « 117,9 k / 400 k jetons · 29 % », « mesuré par le fournisseur »
    Et la zone de saisie est vide

  Scénario: au repos, /compact demande une synthèse pour le prochain message, et le fil montre ce qu'elle a donné
    Étant donné un principal dont le fournisseur a mesuré le contexte à 117 900 jetons sur 400 000
    Et un moteur dont la compaction ramène le contexte à 21 400 jetons
    Et l'interface ouverte sur la session
    Quand j'envoie le message « /compact garde les chemins et les résultats vérifiés »
    Alors la zone de saisie dit « Compaction demandée : elle aura lieu avant la réponse à ton prochain message. »
    Et la zone de saisie est vide
    Et le fil ne montre aucun message
    Quand j'envoie le message « Continue »
    Alors le fil dit « Contexte compacté à ta demande, avec ta consigne · 117,9 k → 21,4 k jetons »
    Et le fil montre la réponse « Réponse à Continue »
    Et le fil ne montre que mon message « Continue »
    Et l'indicateur de contexte affiche « 21,4 k / 400 k · 5 % »

  Scénario: pendant un tour, /compact ne réoriente pas l'agent
    Étant donné un moteur dont la compaction ramène le contexte à 21 400 jetons
    Et un agent dont le tour attend sa prochaine décision
    Et l'interface ouverte sur la session
    Et j'envoie le message « Relis la MR »
    Et la page montre le tour en cours
    Quand j'envoie le message « /compact »
    Alors la zone de saisie dit « Compaction demandée : elle aura lieu au prochain appel du modèle. »
    Et le fil ne montre plus de réorientation en attente
    Quand l'agent termine son tour sans lire d'autre réorientation
    Alors le fil dit « Contexte compacté à ta demande · 21,4 k jetons »
    Et le fil ne montre que mon message « Relis la MR »
    Et la session est de nouveau au repos

  Scénario: une compaction refusée le dit dans le fil
    Étant donné un moteur dont la compaction est refusée faute d'historique
    Et l'interface ouverte sur la session
    Quand j'envoie le message « /compact »
    Alors la zone de saisie dit « Compaction demandée : elle aura lieu avant la réponse à ton prochain message. »
    Quand j'envoie le message « Continue »
    Alors le fil dit « Compaction refusée : historique trop court. »

  Scénario: un moteur sans compaction refuse /compact et garde la saisie
    Étant donné un moteur dont la session n'a pas de compaction
    Et l'interface ouverte sur la session
    Quand j'envoie le message « /compact garde tout »
    Alors la zone de saisie signale « Compaction désactivée pour cette session. »
    Et la zone de saisie contient « /compact garde tout »
    Et le fil ne montre aucun message

  Scénario: hors ligne, /compact n'attend pas la reconnexion et ne part jamais comme message
    Étant donné une connexion entre la page et le moteur qui peut tomber
    Et un moteur dont la compaction ramène le contexte à 21 400 jetons
    Et l'interface ouverte sur la session
    Quand la connexion au moteur tombe
    Et j'envoie le message « /compact »
    Alors la zone de saisie signale « Hors ligne : la commande n’a pas été envoyée. »
    Et la zone de saisie contient « /compact »
    Quand le moteur redevient joignable
    Alors le bandeau de connexion a disparu
    Quand j'envoie le message « Bonjour »
    Alors le fil montre la réponse « Réponse à Bonjour »
    Et le fil ne montre que mon message « Bonjour »
    Et le fil ne dit pas « Contexte compacté à ta demande · 21,4 k jetons »

  Scénario: /compact status ouvre la répartition du contexte, comme dans le chat du terminal
    Étant donné un principal dont le fournisseur a mesuré le contexte à 117 900 jetons sur 400 000
    Et un moteur dont la compaction ramène le contexte à 21 400 jetons
    Et l'interface ouverte sur la session
    Quand j'envoie le message « /compact status »
    Alors le panneau du contexte donne le total « 117,9 k / 400 k jetons · 29 % », « mesuré par le fournisseur »
    Et la zone de saisie est vide
    Quand j'envoie le message « Continue »
    Alors le fil montre la réponse « Réponse à Continue »
    Et le fil ne dit pas « Contexte compacté à ta demande, avec ta consigne · 117,9 k → 21,4 k jetons »

  Scénario: /help propose la liste des commandes
    Étant donné l'interface ouverte sur la session
    Quand j'envoie le message « /help »
    Alors la zone de saisie propose les commandes « /compact », « /context » et « /help »

  Scénario: une commande inconnue reste dans la saisie, et l'avis offre de l'envoyer comme message
    Étant donné l'interface ouverte sur la session
    Quand j'envoie le message « /compcat »
    Alors la zone de saisie signale « Commande inconnue : /compcat. Tape / pour voir les commandes. »
    Et la zone de saisie contient « /compcat »
    Et le fil ne montre aucun message
    Quand j'envoie le message « /tmp est plein »
    Alors la zone de saisie signale « Commande inconnue : /tmp. Tape / pour voir les commandes. »
    Quand je tape « /compact garde tout » dans la zone de saisie
    Alors l'avis n'offre plus d'envoyer ma saisie comme message
    Quand je tape « /tmp est plein » dans la zone de saisie
    Et j'envoie quand même ma saisie comme message
    Alors le fil montre mon message « /tmp est plein »
    Quand j'envoie le message « /usr/bin est en lecture seule »
    Alors le fil montre mon message « /usr/bin est en lecture seule »

  Scénario: une commande tapée à l'accueil s'exécute dans la session au lieu de partir à l'agent
    Étant donné la fenêtre de choix de dossier du système, où l'on choisira le dossier « site »
    Et l'interface ouverte sur la session
    Quand j'ouvre l'accueil
    Et je choisis un dossier dans la fenêtre du système depuis l'accueil
    Et je lance depuis l'accueil la session « /compcat »
    Alors la zone de saisie signale « Commande inconnue : /compcat. Tape / pour voir les commandes. »
    Et la zone de saisie contient « /compcat »
    Et le fil ne montre aucun message

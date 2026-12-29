# language: fr
# Particules de la page : le logo d'Octave dessiné en points derrière la session, et les grains lâchés par un geste.
Fonctionnalité: Particules de la page
  Le logo d'Octave, fait de points, bouge doucement derrière la page et s'écarte sous la souris. Pendant un tour, il pâlit et
  ralentit sans se figer. Aucun point ne reçoit de clic. En mouvement réduit, rien ne bouge ; en contraste forcé, rien n'est dessiné.

  Scénario: pendant un tour, le logo du fond bouge encore et s'écarte sous la souris
    Étant donné un agent qui écrit « Je relis » en direct puis répond longuement de « Analyse détaillée » à « Fin de l'analyse. »
    Et l'interface ouverte sur la session
    Alors le logo du fond bouge
    Et le logo du fond s'écarte sous la souris
    Quand j'envoie le message « Lequel ? »
    Alors le fil montre le texte en cours « Je relis »
    Quand le logo du fond a eu le temps de ralentir
    Alors le logo du fond bouge
    Et le logo du fond s'écarte sous la souris
    Quand l'agent finit le texte en cours
    Alors la session est de nouveau au repos

  Scénario: le petit logo d'attente s'anime à vue d'œil
    Étant donné un agent dont le tour attend sa prochaine décision
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Lequel ? »
    Alors le petit logo d'attente s'anime à vue d'œil

  Scénario: un clic lâche des grains qui ne prennent aucun clic et disparaissent
    Étant donné un agent qui exécute une cellule affichant « 42 » puis répond « La réponse est 42. »
    Et l'interface ouverte sur la session
    Quand je clique dans la zone de saisie
    Alors moins de 10 grains apparaissent, sans prendre aucun clic
    Et les grains disparaissent

  Scénario: en mouvement réduit, le logo reste dessiné sans bouger et un clic ne lâche rien
    Étant donné une personne qui demande moins d'animations
    Et l'interface ouverte sur la session
    Alors le logo du fond reste dessiné sans bouger
    Quand je clique dans la zone de saisie
    Alors aucun grain n'apparaît

  Scénario: en contraste forcé, la page ne dessine aucune particule
    Étant donné un agent dont le tour attend sa prochaine décision
    Et l'interface ouverte sur la session
    Alors le logo du fond bouge
    Quand j'envoie le message « Lequel ? »
    Et le système impose ses couleurs en contraste forcé
    Alors la page ne dessine aucune particule
    Et le texte d'attente du fil reste lisible

  Scénario: le premier lancement dessine le logo à côté du titre
    Étant donné un moteur dont aucun fournisseur n'est connecté
    Quand j'ouvre l'interface pour un premier lancement
    Alors le logo est dessiné en points clairs

  Scénario: une page laissée sans geste cesse de dessiner, même sous la souris
    Étant donné une page dont on peut avancer l'horloge
    Et l'interface ouverte sur la session
    Alors le logo du fond bouge
    Quand je laisse la souris sur la page pendant deux minutes
    Alors la page ne redessine plus rien
    Quand je bouge la souris
    Alors le logo du fond bouge

  Scénario: le logo de l'accueil reste au-dessus de la question quand la page bouge
    Étant donné l'interface ouverte sur la session
    Quand j'ouvre l'accueil
    Alors le logo est centré au-dessus de la question de l'accueil
    Quand je replie la barre des conversations
    Alors le logo est centré au-dessus de la question de l'accueil
    Quand j'écris un premier message de six lignes dans une fenêtre haute
    Alors le logo est centré au-dessus de la question de l'accueil
    Quand je fais défiler l'accueil dans une fenêtre basse
    Alors le logo est centré au-dessus de la question de l'accueil

  Scénario: mon message lâche des grains, pas celui d'une autre fenêtre
    Étant donné l'interface ouverte sur la session
    Quand les grains de l'ouverture sont retombés
    Et j'envoie le message « Lequel ? »
    Alors le fil montre mon message « Lequel ? »
    Et plus de 30 grains apparaissent
    Et la session est de nouveau au repos
    Quand un message « Bonjour » arrive d'une autre fenêtre
    Alors le fil montre mon message « Bonjour »
    Et aucun grain n'apparaît

  Scénario: les réglages s'ouvrent sans rien faire voler
    Étant donné l'interface ouverte sur la session
    Quand les grains de l'ouverture sont retombés
    Et j'ouvre les réglages en regardant le logo du fond
    Alors le logo du fond s'est éteint sur place avant de se rallumer
    Et moins de 10 grains apparaissent, sans prendre aucun clic

  Scénario: une coupure de connexion ne lâche aucun grain
    Étant donné une connexion entre la page et le moteur qui peut tomber
    Et l'interface ouverte sur la session
    Quand les grains de l'ouverture sont retombés
    Et la connexion au moteur tombe
    Alors le bandeau de connexion dit « Lost connection to the engine »
    Quand le moteur redevient joignable et relit lentement la session
    Alors le bandeau de connexion a disparu
    Et la session est de nouveau au repos
    Et aucun grain n'apparaît

  Scénario: en mouvement réduit, la pastille d'une session en cours est dessinée quand la barre se redéplie
    Étant donné une personne qui demande moins d'animations
    Et un agent dont le tour attend sa prochaine décision
    Et l'interface ouverte sur la session
    Quand je replie la barre des conversations
    Et j'envoie le message « Lequel ? »
    Alors le fil montre mon message « Lequel ? »
    Quand je redéplie la barre des conversations au clavier
    Alors la pastille de la session en cours est dessinée

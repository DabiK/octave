# language: fr
Fonctionnalité: Questions de l'agent pendant le tour
  Pendant un tour, une question de l'agent s'affiche au-dessus de la zone de saisie, avec ses options et une réponse libre,
  même quand le fil défile. Les flèches passent d'une question à l'autre sans perdre le brouillon. Une fois répondue
  ou expirée, la question quitte ce panneau et son issue reste dans le fil.

  Scénario: une question à options reçoit l'option choisie puis se clôt
    Étant donné un agent qui demande « Quelle version ? » avec les options « V2 » et « V3 », puis répond « Version choisie : » suivi de l'option reçue
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Prépare la publication »
    Alors le panneau des questions montre « Quelle version ? » avec les options « V2 » et « V3 »
    Et la question « Quelle version ? » s'écrit en 16 px
    Quand je choisis l'option « V3 »
    Alors le panneau des questions est fermé
    Et le fil garde la question « Quelle version ? » répondue
    Et le fil montre la réponse « Version choisie : V3 »
    Et la session est de nouveau au repos

  Scénario: une question restée sans réponse expire avec la fin du tour
    Étant donné un agent qui demande « Supprimer la copie ? », puis attend la fin de son tour
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Range le dossier »
    Alors le panneau des questions montre « Supprimer la copie ? »
    Quand l'agent termine son tour sans attendre la réponse à sa question
    Alors le panneau des questions est fermé
    Et le fil garde la question « Supprimer la copie ? » expirée
    Et la session est de nouveau au repos

  Scénario: les questions restent au-dessus de la saisie quand le fil défile
    Étant donné un agent qui demande « Version ? » avec les options « V2 » et « V3 », puis « Dossier ? », puis publie 60 messages d'avancement
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Prépare la publication »
    Alors le fil montre le message d'avancement « Étape 60 » mais plus « Étape 1 » à l'écran
    Et le panneau des questions est à l'écran et dit « Question en attente · 1 sur 2 »
    Et le panneau des questions montre « Version ? » avec les options « V2 » et « V3 »
    Quand j'écris la réponse libre « la V4 » sans l'envoyer
    Et je passe à la question suivante
    Alors le panneau des questions dit « Question en attente · 2 sur 2 »
    Et le panneau des questions montre « Dossier ? »
    Quand je réponds librement « dist/ »
    Alors le panneau des questions dit « Question en attente »
    Et le panneau des questions montre « Version ? » avec les options « V2 » et « V3 »
    Et la réponse libre contient encore « la V4 »
    Et le fil garde la question « Dossier ? » répondue

  Scénario: après une coupure, seules les questions encore ouvertes reviennent dans le panneau
    Étant donné une connexion entre la page et le moteur qui peut tomber
    Et un agent qui demande « Version ? » avec les options « V2 » et « V3 », puis « Dossier ? »
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Prépare la publication »
    Alors le panneau des questions dit « Question en attente · 1 sur 2 »
    Quand j'écris la réponse libre « la V4 » sans l'envoyer
    Et la connexion au moteur tombe
    Alors le bandeau de connexion dit « Connexion au moteur perdue »
    Quand la question « Dossier ? » reçoit une réponse d'un autre client du moteur
    Et le moteur redevient joignable
    Alors le bandeau de connexion a disparu
    Et le panneau des questions dit « Question en attente »
    Et le panneau des questions montre « Version ? » avec les options « V2 » et « V3 »
    Et la réponse libre contient encore « la V4 »
    Et le fil garde la question « Dossier ? » close pendant la coupure

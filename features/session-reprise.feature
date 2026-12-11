# language: fr
Fonctionnalité: Une erreur ou un arrêt ne ferme plus la conversation (lots C1 et C2)
  Dans le chat, un tour qui échoue (erreur fournisseur) ou que l'utilisateur arrête rend la main
  sans fermer la session : même kernel Python, même historique, message suivant possible.
  Seuls un kernel Python inutilisable ou une demande de sortie ferment la session.

  Scénario: une clé expirée n'arrête que le tour
    Étant donné une session dont le flux modèle répond 401 au deuxième tour
    Quand le deuxième tour échoue
    Alors l'erreur est remontée à l'appelant
    Et le kernel Python a le même PID qu'avant l'erreur et garde les variables du premier tour
    Et un troisième tour réussit dans la même session

  Scénario: un quota dépassé ou une erreur 5xx n'arrête que le tour
    Étant donné une session dont le flux modèle répond 429 puis 503
    Quand ces deux tours échouent
    Alors la session reste utilisable avec le même PID Python
    Et le journal marque ces tours turn_settled avec reusable à vrai

  Scénario: un kernel Python mort ferme toujours la session
    Étant donné une session dont le kernel Python a été tué pendant un tour
    Quand le tour se termine
    Alors la session est fermée et le message dit que Python est indisponible

  Scénario: arrêter un tour pendant une longue cellule Python garde le contexte
    Étant donné un tour dont la cellule Python dort 60 secondes
    Quand l'utilisateur arrête le tour
    Alors le tour se termine en moins de 5 secondes
    Et le kernel Python a le même PID et garde les variables définies avant
    Et l'historique de la conversation garde les messages précédents
    Et un tour suivant réussit

  Scénario: arrêter un tour pendant qu'un worker travaille annule le worker et garde le principal
    Étant donné un tour dont le principal attend un worker occupé
    Quand l'utilisateur arrête le tour
    Alors le tour se termine en moins de 5 secondes, le worker est annulé et son kernel fermé
    Et le kernel du principal garde le même PID

  Scénario: Ctrl+C arrête le tour, un second Ctrl+C rapproché quitte
    Étant donné le chat dans un terminal pendant un tour
    Quand l'utilisateur presse Ctrl+C une fois
    Alors le tour s'arrête, une note l'indique et l'invite revient
    Quand l'utilisateur presse Ctrl+C deux fois en moins de 2 secondes au repos
    Alors le chat se ferme avec le code 130

  Scénario: le journal distingue l'arrêt du tour de l'annulation de la session
    Quand l'utilisateur arrête un tour puis envoie un autre message
    Alors le journal contient turn_interrupted pour ce tour et aucun session_cancelled
    Et la session reste à l'état idle après le tour arrêté

# language: fr
Fonctionnalité: Corriger et observer les travaux en cours

  Scénario: Une correction du moteur précède la remise sans ouvrir un deuxième tour
    Quand une correction arrive avant la remise
    Alors seul le résultat révisé est accepté

  Scénario: La TUI locale corrige le travail sans interrompre la cellule
    Quand je corrige une demande pendant une cellule
    Alors la prochaine décision tient compte du message et retrouve les variables

  Scénario: La TUI attachée transmet une correction au moteur actif
    Quand je saisis une correction dans un client attaché
    Alors le moteur la reçoit pendant le même tour

  Scénario: Une capture est transmise une seule fois sans recopier ses pixels dans les traces
    Quand le Python joint une capture
    Alors seul le prochain appel de cet agent reçoit les pixels

  Scénario: Un modèle texte et un fichier invalide produisent une erreur récupérable
    Quand une image ne peut pas être transmise
    Alors le modèle reçoit une erreur explicite et peut poursuivre

  Scénario: Un processus traverse les cellules et notifie sa fin une seule fois
    Quand le modèle travaille pendant une commande puis attend son résultat
    Alors il reçoit le statut de sortie et un avis unique

  Scénario: La fermeture du Python arrête une commande encore active
    Quand une session avec une commande en cours est fermée
    Alors le processus lancé ne survit pas

  Scénario: Un parent réoriente et arrête ses workers dans des dossiers distincts
    Quand un worker utilise un autre répertoire et reçoit une correction
    Alors il charge les consignes locales et le parent peut arrêter l’autre worker

  Scénario: Une relance explicite retrouve le Python du worker pendant la demande
    Quand le parent relance un worker conservé après remise
    Alors le worker récupère ses variables et répond à la nouvelle consigne

  Scénario: La capture reste visible si une correction coïncide avec une compaction
    Quand le principal reçoit une correction et une capture près d’une synthèse
    Alors la synthèse laisse la capture à la prochaine décision du principal

  Scénario: L’arrêt attend les descendants qui ignorent le premier signal
    Quand la commande rend la main avec un descendant encore actif
    Alors son arrêt attend aussi la fin du groupe

  Scénario: La délégation par task conserve le statut de mission dans la liste et la remise
    Quand un worker termine sur un blocage
    Alors le parent voit le blocage dans la liste, la collecte et la remise avant suppression

  Scénario: Une question reste disponible pendant les autres travaux et les attentes se composent
    Quand le principal attend une question, un processus ou un worker
    Alors la première réponse disponible est rendue et les autres travaux restent actifs

  Scénario: La TUI locale répond pendant la cellule sans démarrer un nouveau tour
    Quand je réponds par numéro à une question du principal
    Alors le Python reçoit le libellé pendant la même cellule

  Scénario: Le moteur redonne la question en attente à la reconnexion et accepte une seule réponse
    Quand un autre client rejoint un tour avec une question en attente
    Alors il peut répondre une seule fois et la réponse reste hors du journal de dialogue

  Scénario: Interrompre une attente ferme la question et laisse le Python réutilisable
    Quand j’interromps un tour qui attend ma réponse
    Alors une réponse tardive est refusée et le prochain tour peut travailler

  Scénario: En entrée séquentielle une notification arrive et une question échoue sans attendre
    Quand le principal travaille sans interface de réponse
    Alors il peut informer et obtient une erreur immédiate s’il pose une question

  Scénario: La recherche web fournit des liens directs et la lecture extrait le texte visible
    Quand le Python recherche une page et lit son HTML
    Alors il obtient son titre, son texte et ses liens sans exécuter de script

  Scénario: Une réponse reçue pendant la dernière décision précède la remise
    Quand je réponds pendant que le principal prépare sa dernière réponse
    Alors il reçoit un avis avant de terminer si son budget le permet

  Scénario: Le client ligne transmet une réponse saisie avant la connexion
    Quand le client attaché reçoit une réponse sur son entrée avant le passage en direct
    Alors il la transmet au moteur dès la connexion pendant le tour actif

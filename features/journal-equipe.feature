# language: fr
Fonctionnalité: Journal complet d'une session d'équipe (lot D4)
  Le journal events.jsonl (schemaVersion 1) enregistre tout ce qu'il faut pour redessiner une session d'équipe :
  messages d'équipe, consignes d'équipe, avis, tailles des espaces partagés, cellule de chaque dépôt,
  usage de la compaction et noms des variables d'un worker à sa fin. Jamais de valeur Python, de valeur
  d'espace partagé ni de secret : seulement des noms, tailles, compteurs et extraits bornés.

  Contexte:
    Étant donné une session d'équipe hors réseau, au flux modèle scripté, journalisée par SessionLog
    Et un principal qui lance deux workers « alpha » et « beta » avec un team_brief chacun

  Scénario: chaque message d'équipe est journalisé à l'envoi
    Quand alpha envoie deux messages à beta avec team.send
    Alors le journal contient deux événements team_message_sent avec seq, from, to et un extrait borné du texte
    Et un texte contenant une clé secrète connue apparaît masqué dans l'extrait

  Scénario: chaque message d'équipe est journalisé à la livraison
    Quand beta lit ses messages avec team.messages
    Alors le journal contient un événement team_message_delivered par message remis, avec seq et le lecteur
    Et un message jamais lu n'a pas d'événement team_message_delivered

  Scénario: le team_brief et les avis d'équipe sont journalisés
    Alors l'événement worker_created de alpha porte un extrait borné de son team_brief
    Et chaque avis d'équipe remis à un agent (arrivée, rappel, fin) donne un événement team_notice avec kind et pending

  Scénario: un dépôt dans un espace partagé donne sa cellule et la taille de chaque espace
    Quand alpha publie dans l'espace partagé « tasks » depuis une cellule Python
    Alors l'événement shared_commit porte le cellId de cette cellule
    Et il porte la taille en octets de chaque espace publié, sans aucune valeur de l'espace

  Scénario: la compaction journalise son usage ou son refus
    Quand une compaction réussit puis une autre est refusée
    Alors le journal contient compaction_finished avec durée et usage (tokens et coût)
    Et compaction_refused avec sa raison

  Scénario: un worker qui se termine laisse les noms de ses variables
    Quand alpha se termine avec des variables Python définies
    Alors le journal contient worker_variables pour alpha avec les noms de ses variables, triés et bornés en nombre
    Et aucune valeur de variable n'apparaît dans le journal

  Scénario: une session d'équipe complète a cent pour cent de ses événements au journal
    Quand la session d'équipe scriptée se termine
    Alors chaque envoi, livraison, avis, dépôt, compaction et fin de worker observé pendant la session a son événement dans events.jsonl
    Et un ancien lecteur du journal (inspectSession) lit toujours la session sans erreur

  Scénario: la fenêtre du modèle est journalisée avec sa configuration
    Quand l'agent principal est configuré
    Alors agent_configured porte la fenêtre de contexte du modèle

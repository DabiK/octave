# language: fr
# Premier lancement et réglages du modèle depuis la page : connexion d'un fournisseur, modèle et effort, refus hors ligne.
Fonctionnalité: Fournisseurs, modèle et effort depuis la page
  Quand aucun fournisseur n'est connecté, la page s'ouvre sur un premier lancement : connecter un fournisseur, puis
  choisir le modèle et l'effort par défaut. Ensuite, la zone de saisie et les réglages changent le modèle, l'effort et
  les connexions de la session. Un réglage ne part qu'en direct : hors ligne, la page le refuse au lieu de le garder.

  Scénario: la page propose la connexion quand aucun fournisseur n'est connecté
    Étant donné un moteur dont aucun fournisseur n'est connecté
    Quand j'ouvre l'interface pour un premier lancement
    Alors le premier lancement propose ChatGPT, Claude et OpenCode Go, tous « Not connected »
    Et le premier lancement ne permet pas encore de continuer
    Quand je me connecte à ChatGPT depuis le premier lancement
    Alors le premier lancement donne le lien d'autorisation « https://auth.exemple.test/autoriser »
    Quand l'autorisation de ChatGPT aboutit
    Alors le premier lancement montre ChatGPT « Connected »
    Quand je continue vers le choix du modèle par défaut
    Et je choisis le modèle par défaut « openai/gpt-essai-pro » et l'effort « High »
    Alors le premier lancement montre comme choix le modèle « openai/gpt-essai-pro » et l'effort « High »
    Et Discover annonce son modèle local facultatif avant toute activation
    Quand je termine le premier lancement
    Alors la zone de saisie montre le modèle « gpt-essai-pro » et l'effort « High »
    Quand je rouvre la page après le premier lancement
    Alors la zone de saisie montre le modèle « gpt-essai-pro » et l'effort « High »

  Scénario: une clé collée au premier lancement donne accès aux modèles Claude
    Étant donné un moteur dont aucun fournisseur n'est connecté
    Quand j'ouvre l'interface pour un premier lancement
    Alors le premier lancement demande une clé « ANTHROPIC_API_KEY » pour Claude
    Et le premier lancement demande une clé « OPENCODE_GO_API_KEY » pour OpenCode Go
    Quand je colle une clé pour Claude et je la fais vérifier
    Alors le premier lancement montre Claude « Key saved »
    Quand je continue vers le choix du modèle par défaut
    Et je choisis le modèle par défaut « anthropic/claude-essai » et l'effort « High »
    Et je termine le premier lancement
    Alors la zone de saisie montre le modèle « claude-essai » et l'effort « High »

  Scénario: les réglages ne partent qu'en direct
    Étant donné un moteur réglé sur le modèle « openai/gpt-essai », avec ChatGPT et OpenCode Go connectés
    Et une connexion entre la page et le moteur qui peut tomber
    Et l'interface ouverte sur la session
    Quand je choisis le modèle « deepseek-v4.1-flash » dans la zone de saisie
    Alors l'indicateur du fournisseur affiche « OpenCode Go »
    Quand la connexion au moteur tombe
    Alors la zone de saisie ne permet plus de changer le modèle ni l'effort
    Quand j'ouvre les réglages des fournisseurs
    Et je clique sur « Disconnect » pour ChatGPT dans les réglages
    Alors les réglages refusent pour ChatGPT : « Offline. The command was not sent. »
    Quand le moteur redevient joignable
    Alors le bandeau de connexion a disparu
    # Une déconnexion gardée en attente partirait au retour du direct, avant celle-ci.
    Quand je clique sur « Remove » pour OpenCode Go dans les réglages
    Alors les réglages montrent OpenCode Go « Not connected »
    Et les réglages montrent ChatGPT « Connected »

  Scénario: les réglages ne règlent que les défauts des prochaines sessions
    Étant donné un moteur réglé sur le modèle « openai/gpt-essai », avec ChatGPT et OpenCode Go connectés
    Et un moteur qui compacte automatiquement la session à 300 000 jetons
    Et l'interface ouverte sur la session
    Quand j'ouvre les réglages du modèle
    Alors les réglages du modèle proposent seulement « Default model », « Default effort » et « Default threshold »
    Et les réglages du modèle renvoient à la zone de saisie pour régler la session

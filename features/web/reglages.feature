# language: fr
# Premier lancement et réglages du modèle depuis la page : connexion d'un fournisseur, modèle et effort, refus hors ligne.
Fonctionnalité: Fournisseurs, modèle et effort depuis la page
  Quand aucun fournisseur n'est connecté, la page s'ouvre sur un premier lancement : connecter un fournisseur, puis
  choisir le modèle et l'effort par défaut. Ensuite, la zone de saisie et les réglages changent le modèle, l'effort et
  les connexions de la session. Un réglage ne part qu'en direct : hors ligne, la page le refuse au lieu de le garder.

  Scénario: la page propose la connexion quand aucun fournisseur n'est connecté
    Étant donné un moteur dont aucun fournisseur n'est connecté
    Quand j'ouvre l'interface pour un premier lancement
    Alors le premier lancement propose ChatGPT et OpenCode Go, tous deux « Non connecté »
    Et le premier lancement ne permet pas encore de continuer
    Quand je me connecte à ChatGPT depuis le premier lancement
    Alors le premier lancement donne le lien d'autorisation « https://auth.exemple.test/autoriser »
    Quand l'autorisation de ChatGPT aboutit
    Alors le premier lancement montre ChatGPT « Connecté »
    Quand je continue vers le choix du modèle par défaut
    Et je choisis le modèle par défaut « openai/gpt-essai-pro » et l'effort « Élevé »
    Alors le premier lancement montre comme choix le modèle « openai/gpt-essai-pro » et l'effort « Élevé »
    Quand je termine le premier lancement
    Alors la zone de saisie montre le modèle « gpt-essai-pro » et l'effort « Élevé »
    Quand je rouvre la page après le premier lancement
    Alors la zone de saisie montre le modèle « gpt-essai-pro » et l'effort « Élevé »

  Scénario: les réglages ne partent qu'en direct
    Étant donné un moteur réglé sur le modèle « openai/gpt-essai », avec ChatGPT et OpenCode Go connectés
    Et une connexion entre la page et le moteur qui peut tomber
    Et l'interface ouverte sur la session
    Quand je choisis le modèle « deepseek-v4.1-flash » dans la zone de saisie
    Alors l'indicateur du fournisseur affiche « OpenCode Go »
    Quand la connexion au moteur tombe
    Alors la zone de saisie ne permet plus de changer le modèle ni l'effort
    Quand j'ouvre les réglages des fournisseurs
    Et je clique sur « Déconnecter » pour ChatGPT dans les réglages
    Alors les réglages refusent pour ChatGPT : « Hors ligne : la commande n’a pas été envoyée. »
    Quand le moteur redevient joignable
    Alors le bandeau de connexion a disparu
    # Une déconnexion gardée en attente partirait au retour du direct, avant celle-ci.
    Quand je clique sur « Retirer » pour OpenCode Go dans les réglages
    Alors les réglages montrent OpenCode Go « Non connecté »
    Et les réglages montrent ChatGPT « Connecté »

  Scénario: les réglages ne règlent que les défauts des prochaines sessions
    Étant donné un moteur réglé sur le modèle « openai/gpt-essai », avec ChatGPT et OpenCode Go connectés
    Et un moteur qui compacte automatiquement la session à 300 000 jetons
    Et l'interface ouverte sur la session
    Quand j'ouvre les réglages du modèle
    Alors les réglages du modèle proposent seulement « Modèle par défaut », « Effort par défaut » et « Seuil par défaut »
    Et les réglages du modèle renvoient à la zone de saisie pour régler la session

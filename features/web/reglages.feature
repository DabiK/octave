# language: fr
# Réglages du modèle depuis la page : connexions, modèle et effort, refus hors ligne. Le premier lancement a son fichier.
Fonctionnalité: Fournisseurs, modèle et effort depuis la page
  La zone de saisie et les réglages changent le modèle, l'effort et les connexions de la session. Un réglage ne part
  qu'en direct : hors ligne, la page le refuse au lieu de le garder.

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

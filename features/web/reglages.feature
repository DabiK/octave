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
    Quand je clique sur « Sign in » pour GitHub Copilot dans les réglages
    Alors les réglages refusent pour GitHub Copilot : « Offline. The command was not sent. »
    # La tuile entière est un bouton : sa raison d'échec reste un texte à lire, pas une relance.
    Et la raison du refus pour GitHub Copilot ne relance pas la connexion
    Quand le moteur redevient joignable
    Alors le bandeau de connexion a disparu
    # Une déconnexion gardée en attente partirait au retour du direct, avant celle-ci.
    Quand je clique sur « Remove » pour OpenCode Go dans les réglages
    Alors les réglages montrent OpenCode Go « Not connected »
    Et les réglages montrent ChatGPT « Connected »

  Scénario: un fournisseur ajouté rejoint ceux qui sont connectés
    Étant donné un moteur réglé sur le modèle « openai/gpt-essai », avec ChatGPT connecté et OpenCode Go encore à connecter
    Et un navigateur qui retire le focus à un élément déplacé
    Et l'interface ouverte sur la session
    Quand j'ouvre les réglages des fournisseurs
    Alors les réglages rangent les fournisseurs, chacun avec son logo :
      | Connected      | ChatGPT                                                                |
      | Add a provider | GitHub Copilot, Claude, OpenCode Go, OpenRouter, Gemini, Grok, Mistral |
    Quand j'ajoute la clé de OpenCode Go dans les réglages
    Alors les réglages montrent OpenCode Go « Key saved »
    Et les réglages rangent les fournisseurs, chacun avec son logo :
      | Connected      | ChatGPT, OpenCode Go                                      |
      | Add a provider | GitHub Copilot, Claude, OpenRouter, Gemini, Grok, Mistral |
    # La ligne change de place : le focus clavier la suit.
    Et le bouton « Replace key » de OpenCode Go a le focus dans les réglages
    Quand je clique sur « Remove » pour OpenCode Go dans les réglages
    Alors les réglages montrent OpenCode Go « Not connected »
    Et le bouton « Add a key » de OpenCode Go a le focus dans les réglages

  Scénario: après une connexion par abonnement, le clavier reste chez le fournisseur connecté
    Étant donné un moteur réglé sur le modèle « openai/gpt-essai », avec ChatGPT connecté et OpenCode Go encore à connecter
    Et un navigateur qui retire le focus à un élément déplacé
    Et l'interface ouverte sur la session
    Quand j'ouvre les réglages des fournisseurs
    Et je clique sur « Sign in » pour GitHub Copilot dans les réglages
    Alors le bouton « Cancel » de GitHub Copilot a le focus dans les réglages
    Quand l'autorisation de GitHub Copilot aboutit
    Alors les réglages montrent GitHub Copilot « Connected »
    Et le bouton « Disconnect » de GitHub Copilot a le focus dans les réglages
    # La connexion aboutie ne doit pas revenir comme une connexion en cours.
    Quand je clique sur « Disconnect » pour GitHub Copilot dans les réglages
    Alors les réglages montrent GitHub Copilot « Not connected »
    Et le bouton « Sign in » de GitHub Copilot a le focus dans les réglages

  Scénario: un double-clic lance la connexion sans l'annuler
    Étant donné un moteur réglé sur le modèle « openai/gpt-essai », avec ChatGPT connecté et OpenCode Go encore à connecter
    Et l'interface ouverte sur la session
    Quand j'ouvre les réglages des fournisseurs
    Et je double-clique sur « Sign in » pour GitHub Copilot dans les réglages
    Et l'autorisation de GitHub Copilot aboutit
    Alors les réglages montrent GitHub Copilot « Connected »

  Scénario: les réglages ne règlent que les défauts des prochaines sessions
    Étant donné un moteur réglé sur le modèle « openai/gpt-essai », avec ChatGPT et OpenCode Go connectés
    Et un moteur qui compacte automatiquement la session à 300 000 jetons
    Et l'interface ouverte sur la session
    Quand j'ouvre les réglages du modèle
    Alors les réglages du modèle proposent seulement « Default model », « Default effort » et « Default threshold »
    Et les réglages du modèle renvoient à la zone de saisie pour régler la session

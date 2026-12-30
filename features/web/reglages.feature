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
      | Connected      | ChatGPT                                                                        |
      | Add a provider | GitHub Copilot, Claude, OpenCode Go, OpenRouter, Gemini, Grok, Mistral, Ollama |
    Quand j'ajoute la clé de OpenCode Go dans les réglages
    Alors les réglages montrent OpenCode Go « Key saved »
    Et les réglages rangent les fournisseurs, chacun avec son logo :
      | Connected      | ChatGPT, OpenCode Go                                              |
      | Add a provider | GitHub Copilot, Claude, OpenRouter, Gemini, Grok, Mistral, Ollama |
    # La ligne change de place : le focus clavier la suit.
    Et le bouton « Replace key » de OpenCode Go a le focus dans les réglages
    Quand je clique sur « Remove » pour OpenCode Go dans les réglages
    Alors les réglages montrent OpenCode Go « Not connected »
    Et le bouton « Add a key » de OpenCode Go a le focus dans les réglages

  Scénario: les fournisseurs moins courants se déplient, et la recherche les retrouve
    Étant donné un moteur réglé sur le modèle « openai/gpt-essai », avec ChatGPT connecté et OpenCode Go encore à connecter
    Et un navigateur qui retire le focus à un élément déplacé
    Et l'interface ouverte sur la session
    Quand j'ouvre les réglages des fournisseurs
    Et je déplie les 12 autres fournisseurs dans les réglages
    Alors les réglages rangent les fournisseurs, chacun avec son logo :
      | Connected      | ChatGPT                                                                                                                                                                                                                      |
      | Add a provider | GitHub Copilot, Claude, OpenCode Go, OpenRouter, Gemini, Grok, Mistral, DeepSeek, Groq, Cerebras, Fireworks, Hugging Face, Vercel AI Gateway, Moonshot AI, Kimi For Coding, MiniMax, Z.AI, Xiaomi MiMo, OpenCode Zen, Ollama |
    Quand je replie les autres fournisseurs dans les réglages
    Alors les réglages rangent les fournisseurs, chacun avec son logo :
      | Connected      | ChatGPT                                                                        |
      | Add a provider | GitHub Copilot, Claude, OpenCode Go, OpenRouter, Gemini, Grok, Mistral, Ollama |
    # La recherche parcourt aussi les fournisseurs repliés, par leur nom ou par ce que dit leur tuile.
    Quand je cherche le fournisseur « glm » dans les réglages
    Alors les réglages rangent les fournisseurs, chacun avec son logo :
      | Connected      | ChatGPT |
      | Add a provider | Z.AI    |
    Quand je cherche le fournisseur « groq » dans les réglages
    Et j'ajoute la clé de Groq dans les réglages
    Alors les réglages montrent Groq « Key saved »
    Et le bouton « Replace key » de Groq a le focus dans les réglages
    Et les réglages disent qu'aucun fournisseur à ajouter ne correspond à « groq »
    # Une fois connecté, il reste visible, recherche vidée et liste repliée.
    Quand je cherche le fournisseur «  » dans les réglages
    Alors les réglages rangent les fournisseurs, chacun avec son logo :
      | Connected      | ChatGPT, Groq                                                                  |
      | Add a provider | GitHub Copilot, Claude, OpenCode Go, OpenRouter, Gemini, Grok, Mistral, Ollama |

  Scénario: un fournisseur moins courant qu'on déconnecte reste visible, avec le clavier
    Étant donné un moteur réglé sur le modèle « openai/gpt-essai », avec ChatGPT connecté et OpenCode Go encore à connecter
    Et un navigateur qui retire le focus à un élément déplacé
    Et l'interface ouverte sur la session
    Quand j'ouvre les réglages des fournisseurs
    Et je déplie les 12 autres fournisseurs dans les réglages
    Et j'ajoute la clé de Groq dans les réglages
    Et je replie les autres fournisseurs dans les réglages
    Et je clique sur « Remove » pour Groq dans les réglages
    Alors le bouton « Add a key » de Groq a le focus dans les réglages
    Et les réglages montrent Groq « Not connected »
    Et les réglages rangent les fournisseurs, chacun avec son logo :
      | Connected      | ChatGPT                                                                              |
      | Add a provider | GitHub Copilot, Claude, OpenCode Go, OpenRouter, Gemini, Grok, Mistral, Groq, Ollama |
    # Les onze autres restent repliés.
    Quand je déplie les 11 autres fournisseurs dans les réglages
    Et je replie les autres fournisseurs dans les réglages
    Alors les réglages rangent les fournisseurs, chacun avec son logo :
      | Connected      | ChatGPT                                                                        |
      | Add a provider | GitHub Copilot, Claude, OpenCode Go, OpenRouter, Gemini, Grok, Mistral, Ollama |

  Scénario: un fournisseur déconnecté pendant une recherche reste visible, avec le clavier
    Étant donné un moteur réglé sur le modèle « openai/gpt-essai », avec ChatGPT et OpenCode Go connectés
    Et un navigateur qui retire le focus à un élément déplacé
    Et l'interface ouverte sur la session
    Quand j'ouvre les réglages des fournisseurs
    Et je cherche le fournisseur « groq » dans les réglages
    Et je clique sur « Remove » pour OpenCode Go dans les réglages
    Alors le bouton « Add a key » de OpenCode Go a le focus dans les réglages
    Et les réglages annoncent « 2 providers »
    # La recherche suivante l'écarte comme les autres.
    Quand je cherche le fournisseur « glm » dans les réglages
    Alors les réglages rangent les fournisseurs, chacun avec son logo :
      | Connected      | ChatGPT |
      | Add a provider | Z.AI    |

  Scénario: une clé en cours de saisie survit à une recherche
    Étant donné un moteur réglé sur le modèle « openai/gpt-essai », avec ChatGPT connecté et OpenCode Go encore à connecter
    Et l'interface ouverte sur la session
    Quand j'ouvre les réglages des fournisseurs
    Et je commence à saisir une clé pour OpenCode Go dans les réglages
    Et je cherche le fournisseur « groq » dans les réglages
    Et je cherche le fournisseur «  » dans les réglages
    Alors la clé commencée pour OpenCode Go est toujours là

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

  Scénario: Ollama se connecte et se déconnecte sans clé ni page à ouvrir
    Étant donné un moteur réglé sur le modèle « openai/gpt-essai », avec ChatGPT connecté et OpenCode Go encore à connecter
    Et un navigateur qui retire le focus à un élément déplacé
    Et l'interface ouverte sur la session
    Quand j'ouvre les réglages des fournisseurs
    Et je clique sur « Connect » pour Ollama dans les réglages
    Alors les réglages montrent Ollama « Connected »
    Et le bouton « Disconnect » de Ollama a le focus dans les réglages
    Quand je clique sur « Disconnect » pour Ollama dans les réglages
    Alors les réglages montrent Ollama « Not connected »
    Et le bouton « Connect » de Ollama a le focus dans les réglages

  Scénario: un Ollama donné par l'environnement ne se déconnecte pas depuis la page
    Étant donné un moteur réglé sur le modèle « ollama/qwen-essai:27b », avec Ollama donné par l'environnement
    Et l'interface ouverte sur la session
    Quand j'ouvre les réglages des fournisseurs
    Alors les réglages montrent Ollama « Address from environment »
    Et les réglages ne proposent ni de connecter ni de déconnecter Ollama

  Scénario: démarrer Ollama rend la session utilisable au retour sur la page
    Étant donné un moteur réglé sur le modèle « ollama/qwen-essai:27b », avec Ollama connecté mais éteint
    Et l'interface ouverte sur la session
    Alors la session dit qu'Ollama ne répond pas
    Quand Ollama démarre
    Et je reviens à la fenêtre d'Octave
    Alors la session ne signale plus d'accès manquant

  Scénario: revenir sur la page à l'instant où elle signale l'accès manquant le relit
    Étant donné un moteur réglé sur le modèle « ollama/qwen-essai:27b », avec Ollama connecté mais éteint
    Et Ollama qui démarre dès que la page a reçu ses réglages
    Et un retour à la fenêtre d'Octave à l'instant où la session signale l'accès manquant
    Et l'interface ouverte sur la session
    Alors la session a signalé l'accès manquant
    Et la session ne signale plus d'accès manquant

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
    Alors les réglages du modèle proposent seulement « Default model », « Default effort », « Default advisor » et « Default threshold »
    Et les réglages du modèle renvoient à la zone de saisie pour régler la session

  Scénario: l'advisor par défaut se choisit, se coupe et revient au réglage d'origine
    Étant donné un moteur réglé sur le modèle « openai/gpt-essai », avec ChatGPT et OpenCode Go connectés
    Et l'interface ouverte sur la session
    Quand j'ouvre les réglages du modèle
    Alors l'advisor par défaut affiché est « Original setting (Essai pro) »
    Quand je choisis « deepseek-v4.1-flash » comme advisor par défaut
    Alors le moteur a enregistré l'advisor par défaut « opencode-go/deepseek-v4.1-flash »
    Et l'advisor par défaut affiché est « deepseek-v4.1-flash »
    Quand je choisis « Off » comme advisor par défaut
    Alors le moteur a enregistré l'advisor par défaut « off »
    Et l'advisor par défaut affiché est « Off »
    Quand je choisis « Original setting (Essai pro) » comme advisor par défaut
    Alors le moteur n'a plus d'advisor par défaut enregistré
    Et l'advisor par défaut affiché est « Original setting (Essai pro) »

  Scénario: un advisor par défaut sans connexion reste affiché
    Étant donné un moteur réglé sur le modèle « openai/gpt-essai », avec ChatGPT connecté et OpenCode Go encore à connecter
    Et l'advisor par défaut « opencode-go/deepseek-v4.1-flash » déjà enregistré
    Et l'interface ouverte sur la session
    Quand j'ouvre les réglages du modèle
    Alors l'advisor par défaut affiché est « deepseek-v4.1-flash (not connected) »

  Scénario: un advisor par défaut absent du catalogue est signalé
    Étant donné un moteur réglé sur le modèle « openai/gpt-essai », avec ChatGPT et OpenCode Go connectés
    Et l'advisor par défaut « openai/gpt-retire » déjà enregistré
    Et l'interface ouverte sur la session
    Quand j'ouvre les réglages du modèle
    Alors l'advisor par défaut affiché est « gpt-retire (unavailable) »

  Scénario: un moteur qui ne sait pas enregistrer l'advisor par défaut ne le propose pas
    Étant donné un moteur réglé sur le modèle « openai/gpt-essai », avec ChatGPT et OpenCode Go connectés
    Et un moteur plus ancien, sans advisor par défaut
    Et l'interface ouverte sur la session
    Quand j'ouvre les réglages du modèle
    Alors les réglages du modèle proposent « Default effort » mais pas « Default advisor »
    Quand j'ouvre les réglages
    Alors Setup dit « Change it with /advisor in a session. » pour « Ask for a second opinion »

# language: fr
Fonctionnalité: Premier lancement d'Octave
  Après la bienvenue, seule la connexion est nécessaire. Le choix de la tuile détermine le fournisseur,
  le moteur propose un modèle accessible et l'accueil permet de le changer avant l'envoi.

  Scénario: la connexion mène directement au premier message, sans autres réglages
    Étant donné un moteur réglé sur le modèle « opencode-go/deepseek-v4.1-flash », sans aucun fournisseur connecté
    Et une sandbox locale dont l'image Alpine manque
    Quand j'ouvre l'interface pour un premier lancement
    Alors la bienvenue présente Octave
    Quand je commence la configuration
    Alors le premier lancement propose ChatGPT, Claude et OpenCode Go, tous « Not connected »
    Et la connexion ne demande aucune validation supplémentaire
    Quand je me connecte à ChatGPT depuis le premier lancement
    Alors le premier lancement donne le lien d'autorisation « https://auth.exemple.test/autoriser »
    Quand l'autorisation de ChatGPT aboutit
    Alors l'accueil propose de créer dans le dossier de la page
    Et le modèle « openai/gpt-essai » est réglé pour cette session et les suivantes
    Et l'accueil affiche le modèle modifiable, le quota et les droits locaux
    Quand je reviens à la session de la page
    Et je rouvre la page après le premier lancement
    Alors la zone de saisie montre le modèle « gpt-essai » et l'effort « Medium »

  Scénario: quitter la visite rend la bienvenue et le clavier
    Étant donné un moteur dont aucun fournisseur n'est connecté
    Quand j'ouvre l'interface pour un premier lancement
    Et je demande comment Octave travaille
    Et je ferme l'introduction
    Alors le titre de bienvenue a le focus

  Scénario: aucun modèle utilisable ne fait pas basculer sur une autre clé
    Étant donné un moteur réglé sur le modèle « opencode-go/deepseek-v4.1-flash », avec seulement HF_TOKEN dans l'environnement
    Quand j'ouvre l'interface pour un premier lancement
    Et je commence la configuration
    Et j'ajoute une clé Groq depuis le premier lancement
    Alors la connexion signale qu'aucun modèle n'est accessible sans changer les réglages

  Scénario: un HF_TOKEN trouvé dans l'environnement n'empêche pas l'accueil, et reste utilisable
    # Cette variable sert souvent à télécharger des modèles : la trouver n'est pas un choix de fournisseur.
    Étant donné un moteur réglé sur le modèle « opencode-go/deepseek-v4.1-flash », avec seulement HF_TOKEN dans l'environnement
    Quand j'ouvre l'interface pour un premier lancement
    Et je commence la configuration
    Alors le premier lancement montre Hugging Face « Key from environment »
    Quand j'utilise explicitement la clé d'environnement de Hugging Face
    Alors le modèle « huggingface/gpt-essai-1 » est réglé pour cette session et les suivantes

  Scénario: ajouter une clé OpenCode Go garde le modèle déjà réglé
    Étant donné un moteur réglé sur le modèle « opencode-go/deepseek-v4.1-flash », sans aucun fournisseur connecté
    Quand j'ouvre l'interface pour un premier lancement
    Et je commence la configuration
    Quand j'ajoute une clé OpenCode Go depuis le premier lancement
    Alors le modèle « opencode-go/deepseek-v4.1-flash » est réglé pour cette session et les suivantes

  Scénario: ajouter une clé Claude propose un modèle Claude
    Étant donné un moteur réglé sur le modèle « opencode-go/deepseek-v4.1-flash », sans aucun fournisseur connecté
    Quand j'ouvre l'interface pour un premier lancement
    Et je commence la configuration
    Et j'ouvre le champ de clé de Claude depuis le premier lancement
    Alors le premier lancement demande une clé « ANTHROPIC_API_KEY » pour Claude
    Et le champ de clé de Claude a le focus
    Quand je colle une clé pour Claude et je la fais vérifier
    Alors le modèle « anthropic/claude-essai » est réglé pour cette session et les suivantes

  Scénario: chaque fournisseur à clé nomme la clé qu'il attend
    Étant donné un moteur dont aucun fournisseur n'est connecté
    Quand j'ouvre l'interface pour un premier lancement
    Et je commence la configuration
    Alors le premier lancement demande sa clé à chaque fournisseur :
      | fournisseur       | clé                  |
      | Claude            | ANTHROPIC_API_KEY    |
      | OpenCode Go       | OPENCODE_GO_API_KEY  |
      | OpenRouter        | OPENROUTER_API_KEY   |
      | Gemini            | GEMINI_API_KEY       |
      | Grok              | XAI_API_KEY          |
      | Mistral           | MISTRAL_API_KEY      |
      | DeepSeek          | DEEPSEEK_API_KEY     |
      | Groq              | GROQ_API_KEY         |
      | Cerebras          | CEREBRAS_API_KEY     |
      | Fireworks         | FIREWORKS_API_KEY    |
      | Hugging Face      | HF_TOKEN             |
      | Vercel AI Gateway | AI_GATEWAY_API_KEY   |
      | Moonshot AI       | MOONSHOT_API_KEY     |
      | Kimi For Coding   | KIMI_API_KEY         |
      | MiniMax           | MINIMAX_API_KEY      |
      | Z.AI              | ZAI_API_KEY          |
      | Xiaomi MiMo       | XIAOMI_API_KEY       |
      | OpenCode Zen      | OPENCODE_ZEN_API_KEY |

  Scénario: une clé OpenRouter ouvre un modèle dont l'identifiant garde la marque
    Étant donné un moteur réglé sur le modèle « opencode-go/deepseek-v4.1-flash », sans aucun fournisseur connecté
    Quand j'ouvre l'interface pour un premier lancement
    Et je commence la configuration
    Et j'ajoute une clé OpenRouter depuis le premier lancement
    Alors le modèle « openrouter/anthropic/claude-essai » est réglé pour cette session et les suivantes

  Scénario: chaque fournisseur montre son logo, les abonnements, puis les clés, puis les modèles locaux
    Étant donné un moteur dont aucun fournisseur n'est connecté
    Quand j'ouvre l'interface pour un premier lancement
    Et je commence la configuration
    Alors le premier lancement range les fournisseurs, chacun avec son logo :
      | Sign in with a subscription you have | ChatGPT, GitHub Copilot                                                                                                                                                                              |
      | Or use an API key                    | Claude, OpenCode Go, OpenRouter, Gemini, Grok, Mistral, DeepSeek, Groq, Cerebras, Fireworks, Hugging Face, Vercel AI Gateway, Moonshot AI, Kimi For Coding, MiniMax, Z.AI, Xiaomi MiMo, OpenCode Zen |
      | Or run models on your computer       | Ollama                                                                                                                                                                                               |
    Quand j'ouvre le champ de clé de Claude depuis le premier lancement
    Alors le premier lancement propose de créer une clé Claude sur « https://platform.claude.com/settings/keys »
    # Toute la tuile s'ouvre, pas seulement son bouton.
    Quand je clique sur le logo de Gemini depuis le premier lancement
    Alors le champ de clé de Gemini a le focus

  Scénario: GitHub Copilot se connecte avec un code à recopier chez GitHub
    Étant donné un moteur dont aucun fournisseur n'est connecté
    Et un modèle GitHub Copilot disponible
    Quand j'ouvre l'interface pour un premier lancement
    Et je commence la configuration
    Et je me connecte à GitHub Copilot depuis le premier lancement
    Alors le premier lancement demande de recopier le code « ABCD-1234 » sur « https://auth.exemple.test/autoriser »
    Quand l'autorisation de GitHub Copilot aboutit, mais que les réglages tardent
    Alors le premier lancement attend encore GitHub Copilot, sans proposer de se reconnecter
    Quand les réglages arrivent
    Alors le modèle « github-copilot/gpt-essai-1 » est réglé pour cette session et les suivantes

  Scénario: connecter Ollama suffit pour commencer, une fois Ollama démarré
    Étant donné un moteur réglé sur le modèle « opencode-go/deepseek-v4.1-flash », sans aucun fournisseur connecté
    Et Ollama éteint
    Quand j'ouvre l'interface pour un premier lancement
    Et je commence la configuration
    Et je clique sur « Connect » pour Ollama depuis le premier lancement
    Alors le premier lancement dit qu'Ollama ne répond pas
    Quand Ollama démarre
    Et je clique sur « Try again » pour Ollama depuis le premier lancement
    Alors le modèle « ollama/qwen-essai:27b » est réglé pour cette session et les suivantes

  Scénario: dans une fenêtre étroite, le champ garde la largeur d'une clé
    Étant donné un moteur dont aucun fournisseur n'est connecté
    Et une fenêtre étroite comme un téléphone
    Quand j'ouvre l'interface pour un premier lancement
    Et je commence la configuration
    Et j'ouvre le champ de clé de Claude depuis le premier lancement
    Alors le champ de clé de Claude occupe toute la largeur de sa carte

  Scénario: remettre la connexion à plus tard, puis la reprendre sans repasser par la bienvenue
    Étant donné un moteur dont aucun fournisseur n'est connecté
    Quand j'ouvre l'interface pour un premier lancement
    Et je commence la configuration
    Et je remets la connexion à plus tard
    Alors la session dit qu'il faut connecter un fournisseur
    Quand je rouvre la page après le premier lancement
    Alors la session dit qu'il faut connecter un fournisseur
    Quand je reprends la connexion depuis la session
    Alors le premier lancement propose ChatGPT, Claude et OpenCode Go, tous « Not connected »

  Scénario: sans lanceur, le premier lancement finit dans la session
    Étant donné un moteur dont aucun fournisseur n'est connecté
    Et une page ouverte sans le lanceur
    Quand j'ouvre l'interface pour un premier lancement
    Et je termine le premier lancement avec ChatGPT
    Alors la zone de saisie montre le modèle « gpt-essai » et l'effort « Max »

  Scénario: les pistes de l'accueil remplissent le premier message sans l'envoyer
    Étant donné un moteur réglé sur le modèle « openai/gpt-essai », avec ChatGPT et OpenCode Go connectés
    Et l'interface ouverte sur la session
    Quand j'ouvre l'accueil
    Alors l'accueil propose ces pistes :
      | Explain this project           |
      | Rank the files by size         |
      | Run the tests while it reads   |
    Quand je choisis la piste « Explain this project »
    Alors le premier message de l'accueil commence par « Read the README »
    Et la piste « Explain this project » est la seule choisie
    Quand je lance la session depuis l'accueil
    Alors le fil montre un message commençant par « Read the README »

  Scénario: l'accueil n'a plus de pistes quand on a déjà travaillé avec Octave
    Étant donné un moteur réglé sur le modèle « openai/gpt-essai », avec ChatGPT et OpenCode Go connectés
    Et le dossier « projet-a » ouvert, avec une session terminée commencée par « Compare les deux parseurs »
    Et l'interface ouverte sur la session
    Quand j'ouvre l'accueil
    Alors l'accueil ne propose aucune piste

  Scénario: remplacer une clé d’environnement ne choisit pas celle qu’on vient d’écarter
    Étant donné un moteur réglé sur le modèle « opencode-go/deepseek-v4.1-flash », avec seulement HF_TOKEN dans l'environnement
    Et une clé qui sera refusée après vérification
    Quand j'ouvre l'interface pour un premier lancement
    Et je commence la configuration
    Et j'ajoute une clé Hugging Face depuis le premier lancement
    Alors la vérification en cours ne permet pas une fausse annulation
    Quand la vérification refuse la clé
    Alors le premier lancement garde la clé d’environnement sans la sélectionner

  Scénario: une erreur d’écriture n’empêche pas de passer la connexion
    Étant donné un moteur dont aucun fournisseur n'est connecté
    Et un profil qui refuse de mémoriser le premier lancement
    Quand j'ouvre l'interface pour un premier lancement
    Et je commence la configuration
    Et je remets la connexion à plus tard
    Alors la session dit qu'il faut connecter un fournisseur

  Scénario: le premier brouillon garde son modèle au retour des réglages
    Étant donné un moteur dont aucun fournisseur n'est connecté
    Quand j'ouvre l'interface pour un premier lancement
    Et je commence la configuration
    Et je me connecte à ChatGPT depuis le premier lancement
    Et l'autorisation de ChatGPT aboutit
    Et je choisis la piste « Explain this project »
    Et je choisis sur l'accueil le modèle « gpt-essai-pro » et l'effort « High »
    Et j'ouvre les réglages
    Et j'ouvre l'accueil
    Alors l'accueil annonce le modèle « gpt-essai-pro » et l'effort « High »
    Et le premier message de l'accueil commence par « Read the README »

  Scénario: revenir des réglages après déconnexion ne reporte pas le modèle de l’abonnement sur la clé
    Étant donné un moteur dont aucun fournisseur n'est connecté
    Et une clé d'environnement OpenAI qui reprend la main à la déconnexion de ChatGPT
    Quand j'ouvre l'interface pour un premier lancement
    Et je termine le premier lancement avec ChatGPT
    Et je choisis la piste « Explain this project »
    Et j'ouvre les réglages des fournisseurs
    Et je clique sur « Disconnect » pour ChatGPT dans les réglages
    Alors les réglages montrent ChatGPT « Key from environment »
    Quand j'ouvre l'accueil
    Alors l'accueil annonce le modèle « gpt-essai-pro » et l'effort « Default · Medium »
    Et le premier message de l'accueil commence par « Read the README »
    Quand je lance la session depuis l'accueil
    Alors la zone de saisie montre le modèle « gpt-essai-pro » et l'effort « Medium »
    Et le fil montre un message commençant par « Read the README »

  Scénario: recharger un brouillon ne fige pas une présélection automatique sur un autre accès
    Étant donné un moteur dont aucun fournisseur n'est connecté
    Quand j'ouvre l'interface pour un premier lancement
    Et je termine le premier lancement avec ChatGPT
    Et je choisis la piste « Explain this project »
    Et un lanceur qui annonce pour une nouvelle session le modèle « gpt-essai-pro » et l'effort « Medium »
    Et je recharge l'accueil
    Alors l'accueil annonce le modèle « Default · gpt-essai-pro » et l'effort « Default · Medium »
    Et le premier message de l'accueil commence par « Read the README »

  Scénario: recharger le premier brouillon garde le modèle de la connexion
    Étant donné un moteur dont aucun fournisseur n'est connecté
    Quand j'ouvre l'interface pour un premier lancement
    Et je commence la configuration
    Et je me connecte à ChatGPT depuis le premier lancement
    Et l'autorisation de ChatGPT aboutit
    Et je choisis la piste « Explain this project »
    Et je recharge l'accueil
    Alors l'accueil affiche le modèle modifiable, le quota et les droits locaux
    Et le premier message de l'accueil commence par « Read the README »

  Scénario: le choix du modèle précède parfois les premiers mots
    Étant donné un moteur dont aucun fournisseur n'est connecté
    Quand j'ouvre l'interface pour un premier lancement
    Et je commence la configuration
    Et je me connecte à ChatGPT depuis le premier lancement
    Et l'autorisation de ChatGPT aboutit
    Et je choisis sur l'accueil le modèle « gpt-essai-pro » et l'effort « High »
    Et j'ouvre les réglages
    Et j'ouvre l'accueil
    Alors l'accueil annonce le modèle « gpt-essai-pro » et l'effort « High »

  Scénario: un accès refusé sur un profil existant se corrige sans rejouer la bienvenue
    Étant donné un moteur réglé sur le modèle « anthropic/claude-essai », dont Claude refuse la clé
    Et le dossier « projet-a » ouvert, avec une session terminée commencée par « Compare les deux parseurs »
    Et un lanceur qui annonce pour une nouvelle session le modèle « claude-essai » et l'effort « High »
    Et l'interface ouverte sur la session
    Quand j'ouvre l'accueil
    Alors l'accueil signale « Access denied for anthropic. » et permet de reprendre la connexion
    Quand je reprends la connexion depuis la session
    Alors le premier lancement montre Claude « Key saved »

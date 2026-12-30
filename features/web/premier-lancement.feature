# language: fr
# Premier lancement : de la bienvenue au premier message, pour une personne qui n'a encore rien connecté.
Fonctionnalité: Premier lancement d'Octave
  Quand aucun fournisseur n'est connecté, la page s'ouvre sur une bienvenue, puis sur trois étapes : connecter un
  fournisseur, choisir le modèle par défaut, régler les options facultatives. La quatrième est l'accueil, avec des
  exemples de premier message. Le modèle proposé vient d'un fournisseur connecté : il se voit et se change. Rien
  n'oblige à finir : on peut remettre la connexion à plus tard et la reprendre depuis la session.

  Scénario: se connecter à ChatGPT, choisir son modèle et arriver sur l'accueil
    Étant donné un moteur dont aucun fournisseur n'est connecté
    Quand j'ouvre l'interface pour un premier lancement
    Alors la bienvenue présente Octave
    Quand je commence la configuration
    Alors le premier lancement propose ChatGPT, Claude et OpenCode Go, tous « Not connected »
    Et le premier lancement dit qu'un seul suffit pour commencer
    Et le premier lancement ne permet pas encore de continuer
    Quand je me connecte à ChatGPT depuis le premier lancement
    Alors le premier lancement donne le lien d'autorisation « https://auth.exemple.test/autoriser »
    Quand l'autorisation de ChatGPT aboutit
    Alors le premier lancement montre ChatGPT « Connected »
    Quand je continue vers le choix du modèle par défaut
    Et je choisis le modèle par défaut « openai/gpt-essai-pro » et l'effort « High »
    Alors le premier lancement montre comme choix le modèle « openai/gpt-essai-pro » et l'effort « High »
    Quand je continue vers les options
    Alors Discover annonce son modèle local facultatif avant toute activation
    Quand je termine le premier lancement
    Alors l'accueil propose de créer dans le dossier de la page
    Et l'accueil dit qu'il ne reste que le dossier et le premier message
    Quand je reviens à la session de la page
    Alors la zone de saisie montre le modèle « gpt-essai-pro » et l'effort « High »
    Quand je rouvre la page après le premier lancement
    Alors la zone de saisie montre le modèle « gpt-essai-pro » et l'effort « High »

  Scénario: un modèle inaccessible laisse la place à celui du fournisseur qu'on vient de connecter
    Étant donné un moteur réglé sur le modèle « opencode-go/deepseek-v4.1-flash », sans aucun fournisseur connecté
    Quand j'ouvre l'interface pour un premier lancement
    Et je commence la configuration
    Et je me connecte à ChatGPT depuis le premier lancement
    Et l'autorisation de ChatGPT aboutit
    Et je continue vers le choix du modèle par défaut
    Alors le premier lancement montre comme choix le modèle « openai/gpt-essai » et l'effort « Max »
    Et le premier lancement dit avoir choisi « Essai » chez ChatGPT
    Et le modèle « openai/gpt-essai » est réglé pour cette session et les suivantes
    Et le premier lancement permet de continuer

  Scénario: un HF_TOKEN trouvé dans l'environnement n'empêche pas l'accueil, et reste utilisable
    # Cette variable sert souvent à télécharger des modèles : la trouver n'est pas un choix de fournisseur.
    Étant donné un moteur réglé sur le modèle « opencode-go/deepseek-v4.1-flash », avec seulement HF_TOKEN dans l'environnement
    Quand j'ouvre l'interface pour un premier lancement
    Et je commence la configuration
    Alors le premier lancement montre Hugging Face « Key from environment »
    Et le premier lancement permet de continuer
    Quand je continue vers le choix du modèle par défaut
    Alors le premier lancement dit avoir choisi « Essai 1 » chez Hugging Face, trouvé dans l'environnement
    Et le modèle « huggingface/gpt-essai-1 » est réglé pour cette session et les suivantes

  Scénario: ajouter une clé OpenCode Go garde le modèle déjà réglé et ouvre les décisions typées
    Étant donné un moteur réglé sur le modèle « opencode-go/deepseek-v4.1-flash », sans aucun fournisseur connecté
    Quand j'ouvre l'interface pour un premier lancement
    Et je commence la configuration
    Alors le premier lancement dit que les décisions typées demandent une clé OpenCode Go
    Quand j'ajoute une clé OpenCode Go depuis le premier lancement
    Alors le premier lancement montre OpenCode Go « Key saved »
    Et le premier lancement dit que tout peut être demandé dès maintenant
    Quand je continue vers le choix du modèle par défaut
    Alors le premier lancement montre comme choix le modèle « opencode-go/deepseek-v4.1-flash » et l'effort « Max »
    Et le premier lancement ne dit pas avoir choisi de modèle
    Et le premier lancement attribue les rôles :
      | rôle       | modèle         |
      | Main agent | DeepSeek Flash |
      | Workers    | Chosen per task |
      | Advisor    | Needs ChatGPT  |
      | Decisions  | Jev Essai      |

  Scénario: ajouter une clé Claude propose un modèle Claude et dit ce qui demande un autre fournisseur
    Étant donné un moteur réglé sur le modèle « opencode-go/deepseek-v4.1-flash », sans aucun fournisseur connecté
    Quand j'ouvre l'interface pour un premier lancement
    Et je commence la configuration
    Et j'ouvre le champ de clé de Claude depuis le premier lancement
    Alors le premier lancement demande une clé « ANTHROPIC_API_KEY » pour Claude
    Et le champ de clé de Claude a le focus
    Quand je colle une clé pour Claude et je la fais vérifier
    Alors le premier lancement montre Claude « Key saved »
    Et le bouton « Replace key » de Claude a le focus
    Et le premier lancement dit que les décisions typées demandent une clé OpenCode Go
    Quand je continue vers le choix du modèle par défaut
    Alors le premier lancement montre comme choix le modèle « anthropic/claude-essai » et l'effort « Max »
    Et le premier lancement dit avoir choisi « Claude Essai » chez Claude
    Et le modèle « anthropic/claude-essai » est réglé pour cette session et les suivantes
    Et le premier lancement attribue les rôles :
      | rôle       | modèle            |
      | Main agent | Claude Essai      |
      | Workers    | Claude Essai      |
      | Advisor    | Needs ChatGPT     |
      | Decisions  | Needs OpenCode Go |

  Scénario: chaque fournisseur à clé nomme la clé qu'il attend
    Étant donné un moteur dont aucun fournisseur n'est connecté
    Quand j'ouvre l'interface pour un premier lancement
    Et je commence la configuration
    Et je déplie les 12 autres fournisseurs depuis le premier lancement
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
    Alors le premier lancement montre OpenRouter « Key saved »
    Quand je continue vers le choix du modèle par défaut
    Alors le premier lancement montre comme choix le modèle « openrouter/anthropic/claude-essai » et l'effort « Max »
    Et le premier lancement dit avoir choisi « Anthropic: Claude Essai » chez OpenRouter
    Et le modèle « openrouter/anthropic/claude-essai » est réglé pour cette session et les suivantes

  Scénario: un fournisseur moins courant ajouté puis retiré au premier lancement reste visible, avec le clavier
    Étant donné un moteur dont aucun fournisseur n'est connecté
    Quand j'ouvre l'interface pour un premier lancement
    Et je commence la configuration
    Et je déplie les 12 autres fournisseurs depuis le premier lancement
    Et j'ajoute une clé Groq depuis le premier lancement
    Et je replie les autres fournisseurs depuis le premier lancement
    Et je retire la clé de Groq depuis le premier lancement
    Alors le bouton « Add a key » de Groq a le focus depuis le premier lancement

  Scénario: chaque fournisseur montre son logo, les abonnements, puis les clés, puis les modèles locaux
    Étant donné un moteur dont aucun fournisseur n'est connecté
    Quand j'ouvre l'interface pour un premier lancement
    Et je commence la configuration
    Alors le premier lancement range les fournisseurs, chacun avec son logo :
      | Sign in with a subscription you have | ChatGPT, GitHub Copilot                                |
      | Or use an API key                    | Claude, OpenCode Go, OpenRouter, Gemini, Grok, Mistral |
      | Or run models on your computer       | Ollama                                                 |
    Quand je déplie les 12 autres fournisseurs depuis le premier lancement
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
    Quand j'ouvre l'interface pour un premier lancement
    Et je commence la configuration
    Et je me connecte à GitHub Copilot depuis le premier lancement
    Alors le premier lancement demande de recopier le code « ABCD-1234 » sur « https://auth.exemple.test/autoriser »
    Quand l'autorisation de GitHub Copilot aboutit, mais que les réglages tardent
    Alors le premier lancement attend encore GitHub Copilot, sans proposer de se reconnecter
    Quand les réglages arrivent
    Alors le premier lancement montre GitHub Copilot « Connected »

  Scénario: connecter Ollama suffit pour commencer, une fois Ollama démarré
    Étant donné un moteur réglé sur le modèle « opencode-go/deepseek-v4.1-flash », sans aucun fournisseur connecté
    Et Ollama éteint
    Quand j'ouvre l'interface pour un premier lancement
    Et je commence la configuration
    Et je clique sur « Connect » pour Ollama depuis le premier lancement
    Alors le premier lancement dit qu'Ollama ne répond pas
    Et le premier lancement ne permet pas encore de continuer
    Quand Ollama démarre
    Et je clique sur « Try again » pour Ollama depuis le premier lancement
    Alors le premier lancement montre Ollama « Connected »
    Quand je continue vers le choix du modèle par défaut
    Alors le premier lancement montre comme choix le modèle « ollama/qwen-essai:27b » et l'effort « Max »
    Et le premier lancement dit avoir choisi « qwen-essai:27b » chez Ollama
    Et le modèle « ollama/qwen-essai:27b » est réglé pour cette session et les suivantes

  Scénario: dans une fenêtre étroite, le champ garde la largeur d'une clé
    Étant donné un moteur dont aucun fournisseur n'est connecté
    Et une fenêtre étroite comme un téléphone
    Quand j'ouvre l'interface pour un premier lancement
    Et je commence la configuration
    Et j'ouvre le champ de clé de Claude depuis le premier lancement
    Alors le champ de clé de Claude occupe toute la largeur de sa carte

  Scénario: une longue liste de modèles reste courte, par version décroissante, jusqu'à ce qu'on la déplie
    Étant donné un moteur dont aucun fournisseur n'est connecté
    Et un catalogue ChatGPT de 9 modèles
    Quand j'ouvre l'interface pour un premier lancement
    Et je commence la configuration
    Et je me connecte à ChatGPT depuis le premier lancement
    Et l'autorisation de ChatGPT aboutit
    Et je continue vers le choix du modèle par défaut
    Alors le premier lancement liste dans cet ordre :
      | openai/gpt-essai   |
      | openai/gpt-essai-9 |
      | openai/gpt-essai-8 |
    Quand je déplie les 9 modèles
    Et je choisis le modèle par défaut « openai/gpt-essai-4 » et l'effort « Low »
    Et je replie la liste des modèles
    Alors le premier lancement liste 4 modèles
    Et le premier lancement montre comme choix le modèle « openai/gpt-essai-4 » et l'effort « Low »

  Scénario: le modèle choisi ne revient pas en arrière sur une machine chargée
    Étant donné un moteur dont aucun fournisseur n'est connecté
    Et une page qui ne se redessine que toutes les 400 millisecondes
    Quand j'ouvre l'interface pour un premier lancement
    Et je commence la configuration
    Et je me connecte à ChatGPT depuis le premier lancement
    Et l'autorisation de ChatGPT aboutit
    Et je continue vers le choix du modèle par défaut
    Et je choisis le modèle par défaut « openai/gpt-essai-pro » en notant ce que la liste montre
    Alors la liste n'a montré que « openai/gpt-essai-pro » après le clic
    Et le modèle « openai/gpt-essai-pro » est réglé pour cette session et les suivantes

  Scénario: deux choix rapprochés enregistrent le dernier, même si le premier est plus long à vérifier
    Étant donné un moteur réglé sur le modèle « openai/gpt-essai », sans aucun fournisseur connecté
    Et un modèle « openai/gpt-essai-pro » long à vérifier
    Quand j'ouvre l'interface pour un premier lancement
    Et je commence la configuration
    Et je me connecte à ChatGPT depuis le premier lancement
    Et l'autorisation de ChatGPT aboutit
    Et je continue vers le choix du modèle par défaut
    Et je choisis coup sur coup les modèles « openai/gpt-essai-pro » et « openai/gpt-essai »
    Alors le dernier modèle enregistré par défaut est « openai/gpt-essai »
    Et le modèle « openai/gpt-essai » est réglé pour cette session et les suivantes
    Et le premier lancement permet de continuer

  Scénario: préparer la VM avant d'en faire la sandbox par défaut
    Étant donné un moteur dont aucun fournisseur n'est connecté
    Et une sandbox locale dont l'image Alpine manque
    Quand j'ouvre l'interface pour un premier lancement
    Et je vais jusqu'aux options avec ChatGPT
    Et je choisis « Gondolin VM » pour les workers
    Alors le prérequis « Alpine image » est signalé manquant
    Et la sandbox enregistrée par défaut reste « None (local) »
    Quand je prépare la VM depuis le premier lancement
    Et le téléchargement de l'image se termine
    Alors la préparation indique « Setup complete. »
    Et la sandbox enregistrée par défaut devient « Gondolin VM »
    Et le premier lancement dit que les workers n'atteignent que le dossier du projet et le web public

  Scénario: revenir en arrière pendant la préparation garde le choix de la VM
    Étant donné un moteur dont aucun fournisseur n'est connecté
    Et une sandbox locale dont l'image Alpine manque
    Quand j'ouvre l'interface pour un premier lancement
    Et je vais jusqu'aux options avec ChatGPT
    Et je choisis « Gondolin VM » pour les workers
    Et je prépare la VM depuis le premier lancement
    Et je reviens au choix du modèle, puis aux options
    Alors « Gondolin VM » reste choisi pour les workers
    Et la préparation peut être annulée
    Quand le téléchargement de l'image se termine
    Alors la sandbox enregistrée par défaut devient « Gondolin VM »

  Scénario: sans uv, une VM déjà prête se choisit quand même
    Étant donné un moteur dont aucun fournisseur n'est connecté
    Et une VM prête sur une machine sans uv
    Quand j'ouvre l'interface pour un premier lancement
    Et je vais jusqu'aux options avec ChatGPT
    Et je choisis « Gondolin VM » pour les workers
    Alors la sandbox enregistrée par défaut devient « Gondolin VM »

  Scénario: une sandbox choisie sur un autre écran n'est pas remplacée par la page
    Étant donné un moteur dont aucun fournisseur n'est connecté
    Et une VM prête sur une machine sans uv
    Quand j'ouvre l'interface pour un premier lancement
    Et je vais jusqu'aux options avec ChatGPT
    Et un autre écran choisit « Gondolin VM » par défaut
    Alors « Gondolin VM » reste choisi pour les workers
    Et la sandbox enregistrée par défaut reste « Gondolin VM »

  Scénario: passer les options ne change aucun réglage
    Étant donné un moteur dont aucun fournisseur n'est connecté
    Et une sandbox locale dont l'image Alpine manque
    Quand j'ouvre l'interface pour un premier lancement
    Et je vais jusqu'aux options avec ChatGPT
    Et je choisis « Gondolin VM » pour les workers
    Et je termine le premier lancement
    Alors l'accueil propose de créer dans le dossier de la page
    Et la sandbox enregistrée par défaut reste « None (local) »

  Scénario: remettre la connexion à plus tard, puis la reprendre sans repasser par la bienvenue
    Étant donné un moteur dont aucun fournisseur n'est connecté
    Quand j'ouvre l'interface pour un premier lancement
    Et je commence la configuration
    Et je remets la connexion à plus tard
    Alors la session dit qu'il faut connecter un fournisseur
    Quand je reprends la connexion depuis la session
    Alors le premier lancement propose ChatGPT, Claude et OpenCode Go, tous « Not connected »

  Scénario: revenir en arrière garde ce qui est déjà fait
    Étant donné un moteur dont aucun fournisseur n'est connecté
    Quand j'ouvre l'interface pour un premier lancement
    Et je vais jusqu'aux options avec ChatGPT
    Et je reviens deux étapes en arrière
    Alors le premier lancement montre ChatGPT « Connected »

  Scénario: sans lanceur, le premier lancement finit dans la session
    Étant donné un moteur dont aucun fournisseur n'est connecté
    Et une page ouverte sans le lanceur
    Quand j'ouvre l'interface pour un premier lancement
    Et je vais jusqu'aux options avec ChatGPT
    Et je termine le premier lancement
    Alors la zone de saisie montre le modèle « gpt-essai » et l'effort « Max »

  Scénario: les pistes de l'accueil remplissent le premier message sans l'envoyer
    Étant donné un moteur réglé sur le modèle « openai/gpt-essai », avec ChatGPT et OpenCode Go connectés
    Et l'interface ouverte sur la session
    Quand j'ouvre l'accueil
    Alors l'accueil propose ces pistes :
      | Rank the files by size         |
      | Run the tests while it reads   |
      | Send two workers               |
    Quand je choisis la piste « Send two workers »
    Alors le premier message de l'accueil commence par « Start two workers: »
    Et la piste « Send two workers » est la seule choisie
    Quand je lance la session depuis l'accueil
    Alors le fil montre un message commençant par « Start two workers: »

  Scénario: l'accueil n'a plus de pistes quand on a déjà travaillé avec Octave
    Étant donné un moteur réglé sur le modèle « openai/gpt-essai », avec ChatGPT et OpenCode Go connectés
    Et le dossier « projet-a » ouvert, avec une session terminée commencée par « Compare les deux parseurs »
    Et l'interface ouverte sur la session
    Quand j'ouvre l'accueil
    Alors l'accueil ne propose aucune piste

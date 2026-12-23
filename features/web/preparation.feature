# language: fr
Fonctionnalité: Savoir ce qui est prêt dans Octave et activer le reste
  Settings s'ouvre sur Setup : une ligne par capacité, son état, et le geste qui manque pour l'activer.

  Scénario: Setup dit ce qui marche et ce qui reste éteint
    Étant donné un moteur réglé sur le modèle « openai/gpt-essai », avec ChatGPT seul connecté
    Et une sandbox locale dont l'image Alpine manque
    Et l'interface ouverte sur la session
    Quand j'ouvre les réglages
    Alors les réglages sont ouverts sur la section « Setup »
    Et Setup annonce « Octave is ready to use. Three optional capabilities are off. »
    Et Setup montre ces capacités :
      | capacité                           | état | détail                                    |
      | Run the agent and its workers      | On   | Essai through ChatGPT, at Max effort.     |
      | Ask for a second opinion           | On   | It consults Essai pro.                    |
      | Take small typed decisions in code | Off  | Needs your OpenCode Go API key.           |
      | Limit what a worker can reach      | Off  | Missing: Alpine image.                    |
      | Find a tool from a description     | Off  | Ollama must be running.                   |

  Scénario: ajouter la clé qui manque aux décisions typées
    Étant donné un moteur réglé sur le modèle « openai/gpt-essai », avec ChatGPT seul connecté
    Et l'interface ouverte sur la session
    Quand j'ouvre les réglages
    Et je clique sur « Add a key » pour « Take small typed decisions in code »
    Alors les réglages sont ouverts sur la section « Providers »

  Scénario: préparer la VM puis en faire la sandbox par défaut
    Étant donné un moteur réglé sur le modèle « openai/gpt-essai », avec ChatGPT seul connecté
    Et une sandbox locale dont l'image Alpine manque
    Et l'interface ouverte sur la session
    Quand j'ouvre les réglages
    Et je clique sur « Prepare » pour « Limit what a worker can reach »
    Alors Setup dit « Alpine image… » pour « Limit what a worker can reach »
    Quand le téléchargement de l'image se termine
    Alors Setup montre « Limit what a worker can reach » éteint
    Quand je clique sur « Use by default » pour « Limit what a worker can reach »
    Alors Setup montre « Limit what a worker can reach » actif
    Et la sandbox enregistrée par défaut devient « Gondolin VM »

  Scénario: une préparation de la VM qui échoue dit pourquoi
    Étant donné un moteur réglé sur le modèle « openai/gpt-essai », avec ChatGPT seul connecté
    Et une sandbox locale dont l'image Alpine manque
    Et un téléchargement d'image qui échouera avec « Alpine image: network unreachable »
    Et l'interface ouverte sur la session
    Quand j'ouvre les réglages
    Et je clique sur « Prepare » pour « Limit what a worker can reach »
    Et le téléchargement de l'image se termine
    Alors Setup dit « Alpine image: network unreachable » pour « Limit what a worker can reach »
    Et Setup montre « Limit what a worker can reach » éteint

  Scénario: annuler la préparation de la VM n'est pas une erreur
    Étant donné un moteur réglé sur le modèle « openai/gpt-essai », avec ChatGPT seul connecté
    Et une sandbox locale dont l'image Alpine manque
    Et l'interface ouverte sur la session
    Quand j'ouvre les réglages
    Et je clique sur « Prepare » pour « Limit what a worker can reach »
    Et je clique sur « Cancel » pour « Limit what a worker can reach »
    Et le téléchargement de l'image se termine
    Alors Setup propose « Prepare » pour « Limit what a worker can reach »
    Et Setup ne signale aucune erreur

  Scénario: une sandbox imposée par l'environnement ne propose pas un réglage sans effet
    Étant donné un moteur réglé sur le modèle « openai/gpt-essai », avec ChatGPT seul connecté
    Et une VM prête, mais des workers que OCTAVE_CHILD_SANDBOX garde sur cette machine
    Et l'interface ouverte sur la session
    Quand j'ouvre les réglages
    Alors Setup dit « OCTAVE_CHILD_SANDBOX forces “None (local)” while this variable is set. » pour « Limit what a worker can reach »
    Et Setup ne propose pas « Use by default » pour « Limit what a worker can reach »

  Scénario: une clé refusée se remplace depuis Setup, qui ne propose aucun autre modèle de ce fournisseur
    Étant donné un moteur réglé sur le modèle « anthropic/claude-essai », dont Claude refuse la clé
    Et l'interface ouverte sur la session
    Quand j'ouvre les réglages
    Alors Setup dit « Access denied for anthropic. » pour « Run the agent and its workers »
    Et Setup ne propose pas « Use Claude Essai 1 by default » pour « Run the agent and its workers »
    Quand je clique sur « Check Claude » pour « Run the agent and its workers »
    Alors les réglages sont ouverts sur la section « Providers »
    Quand je remplace la clé de Claude dans les réglages
    Et je reviens à la section « Setup »
    Alors Setup montre « Run the agent and its workers » actif

  Scénario: avec une clé refusée, le modèle d'un autre fournisseur connecté dépanne
    Étant donné un moteur réglé sur le modèle « anthropic/claude-essai », dont Claude refuse la clé
    Et ChatGPT connecté lui aussi
    Et l'interface ouverte sur la session
    Quand j'ouvre les réglages
    Et je clique sur « Use Essai by default » pour « Run the agent and its workers »
    Alors le modèle « openai/gpt-essai » est réglé pour cette session et les suivantes
    Et Setup montre « Run the agent and its workers » actif

  Scénario: depuis la session, une clé refusée mène aux fournisseurs
    Étant donné un moteur réglé sur le modèle « anthropic/claude-essai », dont Claude refuse la clé
    Et l'interface ouverte sur la session
    Quand je clique sur « Open settings » dans l'avis d'accès de la session
    Alors les réglages sont ouverts sur la section « Providers »

  Scénario: remplacer un modèle par défaut devenu inaccessible
    Étant donné un moteur réglé sur le modèle « opencode-go/deepseek-v4.1-flash », avec ChatGPT seul connecté
    Et l'interface ouverte sur la session
    Quand j'ouvre les réglages
    Alors Setup annonce « Octave needs a model before it can work. »
    Et Setup dit « DeepSeek Flash needs OpenCode Go, which is not connected. » pour « Run the agent and its workers »
    Quand je clique sur « Use Essai by default » pour « Run the agent and its workers »
    Alors le modèle « openai/gpt-essai » est réglé pour cette session et les suivantes
    Et Setup montre « Run the agent and its workers » actif

  Scénario: changer de modèle depuis la session sans toucher au réglage par défaut
    Étant donné un moteur réglé sur le modèle « opencode-go/deepseek-v4.1-flash », avec ChatGPT seul connecté
    Et l'interface ouverte sur la session
    Quand je clique sur « Use Essai » dans l'avis d'accès de la session
    Alors la session n'affiche plus d'avis d'accès
    Et seul le modèle de cette session devient « openai/gpt-essai »

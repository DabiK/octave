# Guide d’Octave

[Présentation](../README.fr.md) · [Exemples](exemples.md) · [Installation](#démarrage) · [Modèles](#modèles-et-accès) · [Moteur détaché](#moteur-détaché) · [Terminal](#dans-le-terminal) · [Python et délégation](#sous-le-capot) · [Rappels](#rappels-programmables) · [Dépannage](#dépannage) · [Développement](#développer-et-explorer)

Les commandes de lancement s’exécutent à la racine du dépôt Octave, sauf indication contraire.

## Démarrage

Installez **Node.js 24 ou plus récent**, npm, [uv](https://docs.astral.sh/uv/) et Bash. Dans un terminal macOS ou Linux, vérifiez que `node -v`, `npm -v`, `uv --version` et `bash --version` fonctionnent.

```sh
git clone https://github.com/DabiK/octave.git
cd octave
npm ci
npm run setup:python
npm run setup:browser  # facultatif pour les missions sans navigateur
npm run chatgpt
```

`setup:python` recrée le dossier `.venv/` d’Octave avec CPython 3.14.2 et installe `dill==0.4.1` pour les copies d’état ; il garde le Python invité de Gondolin (`.venv/guest`). Réservez ce dossier à Octave.

### Première connexion ChatGPT

1. Dans la TUI, tapez `/login openai` si votre compte n’est pas encore connecté.
2. **Ctrl+O** ouvre le lien. **Ctrl+Y** le copie. Autorisez la connexion dans le navigateur. Si le retour automatique échoue, collez l’URL de retour dans la saisie dédiée. **Échap** ou `/cancel` annule la connexion.
3. `npm run chatgpt` conserve votre modèle OpenAI enregistré ou celui de la reprise. Sans choix, la première connexion ChatGPT directe privilégie **Astra 6.3** si le catalogue du compte le référence, sinon **Sol 6.2**. Une connexion déjà présente ne déclenche pas cette vérification au démarrage. Pour choisir Astra, tapez `/model openai/gpt-6.3-astra`. Utilisez `/model` pour parcourir le catalogue et `/effort` pour vérifier l’effort effectif. Les droits et quotas de votre compte s’appliquent.

Le catalogue est fourni par Pi. Après une mise à jour d’Octave, lancez `npm ci` puis redémarrez le chat pour retrouver les nouveaux modèles.

Ce lancement utilise les connexions ChatGPT d’Octave. Il ignore les clés API enregistrées ou exportées, `PI_MODEL` et le fichier `.env.local`. Il ne lit aucune connexion globale de Pi ou de Codex. L’autre connexion ChatGPT est disponible via `/login openai-codex`. Pour déconnecter un fournisseur, utilisez `/logout openai` ou `/logout openai-codex`.

**Premier essai** — envoyez ces deux messages successivement, en attendant la réponse entre les deux.

```text
Sans modifier de fichier, trouve les dix plus gros fichiers TypeScript suivis par Git. Garde le résultat dans une variable Python nommée fichiers.
À partir de fichiers, donne le total et les trois plus gros chemins, sans refaire le parcours.
```

Le résultat apparaît sous la cellule. **Ctrl+T** déplie le code et **Ctrl+O** ouvre le détail. Revenez au fil avec **Échap**, puis tapez `/vars fichiers` pour inspecter la variable. **F1** ouvre l’aide. Fermez avec `/exit`, puis reprenez dans le même dossier avec `npm run chatgpt -- --resume`.

> Python et Bash disposent des droits de votre utilisateur. Travaillez dans un dossier de confiance. Les demandes, les workers et les synthèses peuvent consommer le quota du compte.

### Autres fournisseurs et clés API

`npm run chat` conserve le lancement général. Il accepte aussi les connexions ChatGPT et GitHub Copilot, et les [modèles locaux d’Ollama](#modèles-locaux-avec-ollama). Pour utiliser une clé, copiez [`.env.example`](../.env.example) dans `.env.local` et renseignez le fournisseur choisi. Après `/logout`, une clé d’environnement peut redevenir active dans ce mode.

```sh
npm run chat
npm --silent start -- "Présente la structure de ce dépôt et ses points d’entrée."
```

## Modèles et accès

Avec `npm run chat`, `npm run serve` ou `npm start`, `PI_MODEL` choisit explicitement le fournisseur et le modèle. Le défaut reste **`opencode-go/deepseek-v4.1-flash`**, même si seule une clé OpenAI est présente.

Avec `npm run chat` et `npm run serve`, `--model fournisseur/modèle` et `--effort niveau` choisissent le modèle et l’effort de la session au lancement. Ils passent avant `PI_MODEL`, la reprise et les préférences. Un modèle donné par `--model` et absent du catalogue arrête le lancement. `--model` ne s’utilise pas avec `--chatgpt`.

| Sélecteur | Accès utilisé |
| :--- | :--- |
| `opencode-go/<modèle>` | `OPENCODE_GO_API_KEY`, sinon `OPENCODE_API_KEY` |
| `anthropic/<modèle>` | Clé enregistrée depuis la page, sinon `ANTHROPIC_API_KEY` |
| `openrouter/<marque>/<modèle>` | Clé enregistrée depuis la page, sinon `OPENROUTER_API_KEY` |
| `google/<modèle>` | Clé enregistrée depuis la page, sinon `GEMINI_API_KEY` |
| `xai/<modèle>` | Clé enregistrée depuis la page, sinon `XAI_API_KEY` |
| `mistral/<modèle>` | Clé enregistrée depuis la page, sinon `MISTRAL_API_KEY` |
| `deepseek/<modèle>` | Clé enregistrée depuis la page, sinon `DEEPSEEK_API_KEY` |
| `groq/<modèle>` | Clé enregistrée depuis la page, sinon `GROQ_API_KEY` |
| `cerebras/<modèle>` | Clé enregistrée depuis la page, sinon `CEREBRAS_API_KEY` |
| `fireworks/<modèle>` | Clé enregistrée depuis la page, sinon `FIREWORKS_API_KEY` |
| `huggingface/<marque>/<modèle>` | Clé enregistrée depuis la page, sinon `HF_TOKEN` |
| `vercel-ai-gateway/<marque>/<modèle>` | Clé enregistrée depuis la page, sinon `AI_GATEWAY_API_KEY` |
| `moonshotai/<modèle>` | Clé enregistrée depuis la page, sinon `MOONSHOT_API_KEY` |
| `kimi-coding/<modèle>` | Clé enregistrée depuis la page, sinon `KIMI_API_KEY` |
| `minimax/<modèle>` | Clé enregistrée depuis la page, sinon `MINIMAX_API_KEY` |
| `zai/<modèle>` | Clé enregistrée depuis la page, sinon `ZAI_API_KEY` |
| `xiaomi/<modèle>` | Clé enregistrée depuis la page, sinon `XIAOMI_API_KEY` |
| `opencode/<modèle>` | Clé enregistrée depuis la page, sinon `OPENCODE_ZEN_API_KEY` |
| `openai/<modèle>` | Connexion `/login openai`, sinon `OPENAI_API_KEY` |
| `openai-codex/<modèle>` | Connexion `/login openai-codex` |
| `github-copilot/<modèle>` | Connexion `/login github-copilot`, ou depuis la page |
| `ollama/<modèle>` | Connexion `/login ollama` ou depuis la page, sinon `OLLAMA_HOST` |

```sh
# Catalogue local, sans appel fournisseur
npm --silent start -- --models

# Exemple de sélection explicite avec une clé OpenAI configurée
PI_MODEL=openai/gpt-4.1-mini npm --silent start -- "Explique ce projet en quelques lignes."
```

- `opencode/…` désigne OpenCode Zen, payé à l’usage. Pi lit `OPENCODE_API_KEY` pour Zen comme pour Go. Octave réserve ce nom à Go : une clé posée pour Go n’ouvre donc pas Zen.
- Ces trois commandes chargent `.env.local`. Une variable déjà exportée garde priorité pour le même nom ; la clé Go spécifique reste prioritaire sur son alias.
- Les connexions sont conservées dans `~/.harness/` par défaut. Pour changer le dossier, donnez un chemin absolu dans `HARNESS_AUTH_DIR`. Le dossier doit être privé (`0700`) et les fichiers en `0600`. Une connexion enregistrée prime sur la clé d'environnement du même fournisseur.
- Si le dossier de connexion est trop permissif, le lancement général peut utiliser les clés de l’environnement. Le mode `npm run chatgpt` les ignore toujours. `/login` et `/logout` restent indisponibles pendant ce lancement.
- `OPENAI_CUSTOM_HEADERS`, `OPENAI_ORG_ID` et `OPENAI_PROJECT_ID` ne s’ajoutent qu’aux appels des modèles `openai/…`, et `ANTHROPIC_CUSTOM_HEADERS` qu’à ceux des modèles `anthropic/…`. `GOOGLE_GENAI_USE_VERTEXAI` et `GOOGLE_GENAI_USE_ENTERPRISE` sont ignorées : `google/…` appelle toujours l’API Gemini.
- Aucun repli automatique vers un autre fournisseur ou vers une clé payante n'est effectué en cas d'échec de connexion.
- Le raisonnement demandé est `medium` par défaut. Pi l'adapte aux capacités du modèle. `/effort` permet de le modifier dans le chat. Les prochains workers héritent du réglage. Un spawn peut demander un autre niveau, par exemple `thinking='low'`, que Pi adapte de la même façon au modèle du worker.

Au démarrage du chat interactif ou du moteur, Octave vérifie l’accès du principal sans inférence. Avec une clé API, il demande le catalogue distant du fournisseur sélectionné, ou la description de la clé chez OpenRouter et du compte chez Hugging Face, dont les catalogues sont publics. Avec une connexion ChatGPT ou GitHub Copilot, Pi renouvelle le jeton s’il arrive à expiration. Une réponse favorable affiche « ready ». En cas de refus, l’état « access denied » est accompagné de la clé à vérifier ou de la commande `/login` à relancer. Si le réseau est indisponible, si le fournisseur ne répond pas au contrôle ou si Pi n’a pas eu besoin de renouveler le jeton, l’état est « ready (access unverified) ». Le contrôle porte sur l'accès fournisseur. Les droits et quotas du modèle s’appliquent à l’inférence.

### Modèles locaux avec Ollama

Démarrez [Ollama](https://ollama.com), installez un modèle qui sait appeler des outils, puis connectez-le depuis le terminal ou depuis **Settings → Providers** :

```sh
ollama pull qwen3.8:27b
npm run chat
# puis /login ollama, et /model ollama/qwen3.8:27b
```

- **Modèles proposés** : ceux qu’Ollama déclare capables d’appeler des outils. Octave passe tout par `python_repl` : sans cette capacité, un modèle ne peut rien faire. Les autres restent cachés, et les choisir en donne la raison. Un modèle installé pendant une session apparaît à la prochaine lecture des réglages.
- **Fenêtre de contexte** : Octave demande 65 536 jetons à Ollama, ou la limite du modèle si elle est plus basse. `OCTAVE_OLLAMA_CONTEXT` la change, à partir de 8 192. Une fenêtre plus grande occupe plus de mémoire. Si le modèle déborde de la carte graphique, `ollama ps` l’indique et les réponses ralentissent beaucoup : baissez cette valeur.
- **Dépassement** : Ollama refuse une conversation trop longue au lieu d’en retirer le début, et Octave la compacte. Une réponse qui atteint la fin de la fenêtre s’arrête là, sans oublier ce qui précède. C’est la raison du passage par son API native : son API compatible OpenAI ignore la fenêtre demandée et coupe sans prévenir.
- **Raisonnement** : `/effort` propose les niveaux que le modèle déclare. Le défaut `medium` donne par exemple `high` sur DeepSeek V4.1 Flash et `off` sur un modèle sans raisonnement. `max` reste disponible sur les modèles compatibles.
- **Adresse** : `OLLAMA_HOST` désigne un autre port ou une autre machine, et connecte Ollama sans `/login`. Une valeur d’écoute comme `0.0.0.0` désigne cette machine. Octave n’envoie aucune clé.
- **Ollama éteint** : le modèle choisi reste choisi, et les messages sont refusés avec la raison. Octave ne passe jamais à un autre fournisseur. Démarrez Ollama, puis renvoyez le message. Un [bot](bots.md) lancé avant Ollama doit être redémarré.
- **Workers** : ils héritent du modèle local. Ollama traite leurs appels en parallèle ou les met en file selon ses propres réglages. Le choix automatique du modèle d’un worker compare des prix : il ne propose pas un modèle local, qui n’en a pas. Nommez-le avec `model='ollama/…'` si le principal utilise un autre fournisseur.
- **Modèles « cloud »** : Ollama peut servir un modèle qui s’exécute sur ses serveurs. Son nom porte alors « runs on ollama.com », et la conversation quitte la machine.

### Erreurs du fournisseur et nouveaux essais

Octave coordonne les essais du principal, des workers, des branches et de la compaction pour chaque fournisseur dans une session. Un appel logique peut comporter plusieurs tentatives. Chaque tentative envoyée au transport produit un événement `model_attempt`. Les essais internes du transport sont désactivés dans cette boucle. L’ancien réglage `OCTAVE_PROVIDER_RETRIES` y est ignoré.

| Réglage | Comportement par défaut |
| --- | --- |
| `--model-retries N`, `OCTAVE_MODEL_RETRIES`, préférence `modelRetries` | 3 nouveaux essais pour les erreurs passagères. Les appels simultanés se partagent ce budget supplémentaire. Un appel réussi le rétablit. Valeurs de 0 à 10. |
| `--model-retry-max-wait S`, `OCTAVE_MODEL_RETRY_MAX_WAIT`, préférence `modelRetryMaxWait` | 60 s au maximum entre deux essais. Attentes progressives de 2, 4 et 8 s, réduites aléatoirement de 0 à 20 %. |
| `OCTAVE_MODEL_TIMEOUT` | 1 800 s au total par appel logique, attentes comprises. |
| `OCTAVE_MODEL_IDLE_TIMEOUT` | 900 s sans événement pendant une tentative. |

Octave respecte la date ou le délai annoncé par `Retry-After` dès les en-têtes d’une réponse transitoire. Si ce délai dépasse le budget, l’appel échoue et indique quand réessayer. Les autres agents de la session respectent aussi cette date. Après plusieurs essais infructueux, un seul appel vérifie le retour du service. Les autres attendent qu’il reçoive un début de réponse, puis partent ; si le service refuse encore, ils échouent sans rien envoyer. Il n’y a aucun changement automatique de fournisseur. Ces délais et compteurs restent en mémoire et repartent à zéro au redémarrage du moteur. Ceux d’un fournisseur repartent aussi à zéro quand vous vous y connectez, vous en déconnectez ou changez sa clé, même depuis une autre session. Un appel qui attendait déjà va au bout de son attente.

L’option l’emporte sur la variable d’environnement, qui l’emporte sur la préférence de `preferences.json` (lue par le chat et le moteur). Les deux options se placent avant la demande.

Ne sont jamais relancés par l’appel : une clé refusée (401, 403), un quota ou une limite d’abonnement épuisés, une requête refusée (tout autre 4xx que 408 et 429, dont le modèle inconnu et les conflits 409), un contexte trop long, une erreur sans indice fiable de panne passagère. Un statut 5xx ne déclenche un nouvel essai que pour les codes 500, 502, 503, 504, 520, 522, 524, 525 et 529. L’échec est alors immédiat et dit sa catégorie : « Échec du fournisseur : accès refusé (401). ». Après des essais épuisés : « Échec du fournisseur après 3 nouveaux essais : limite de débit (429). ».

L’arrêt du tour coupe aussitôt une attente. Avant toute sortie, une interruption de transport reconnue peut relancer le même appel modèle, jamais le tour ni les cellules précédentes. Dès qu’une réponse ou un appel d’outil a commencé, Octave signale l’interruption sans relancer l’appel. Vérifiez les actions déjà effectuées avant de poursuivre. Le diagnostic peut préciser un statut HTTP ou un code connu, jamais le message brut du fournisseur. Un appel relancé compte une seule fois dans le plafond d’appels modèle d’un agent ; chaque essai compte en revanche dans la consommation affichée du fournisseur.

Un worker dont l’appel échoue encore après ses essais se termine en `error`. `r.error` donne la catégorie et rappelle que son Python est fermé : `task.follow_up` est refusé, le parent décide de relancer ou non une délégation. Octave ne relance aucun worker de lui-même.

## Moteur détaché

Lancez le moteur dans un terminal et rejoignez-le depuis un autre.

```sh
npm run serve
node src/cli.ts --attach
```

Le moteur écoute sur `127.0.0.1` avec un port choisi par le système. `npm run serve -- --port 49152 --allow-origin http://localhost:5173` fixe le port et ajoute une origine autorisée. La commande directe est `node src/cli.ts --serve`. Le moteur affiche son adresse et le chemin du fichier privé `engine.json`, qui contient le jeton de connexion. Ce moteur ne donne pas à l’agent les widgets, que seule une page web affiche : `--widgets on` ou `OCTAVE_WIDGETS=on` les lui donne.

`--attach` choisit la session la plus récemment démarrée parmi celles dont le moteur tourne encore. Vous pouvez fournir le dossier en argument avec `node src/cli.ts --attach ./chemin/vers/la/session`. Avec une entrée et une sortie dans un terminal, le client ouvre la TUI plein écran. Elle affiche l’historique de la conversation, puis les messages, agents et cellules en direct, y compris les tours lancés par un autre client. Avec une entrée ou une sortie redirigée, le client ligne envoie les lignes saisies et affiche les réponses complètes et les remises structurées du principal.

Après une coupure, le client tente jusqu’à trois reconnexions à partir du dernier événement reçu. **Ctrl+C** interrompt le tour et deux pressions rapprochées au repos quittent le client. Dans la TUI, `/exit` quitte aussi le client et `/help` liste les commandes disponibles. Le modèle, l’effort, les connexions et les branches se règlent aussi depuis cette TUI, donc [sur un serveur sans écran](tui.md#travailler-sur-un-serveur). SIGTERM et SIGHUP ferment la TUI en restaurant le terminal. Le moteur conserve Python et l’historique quand le client se déconnecte. [TUI attachée](tui.md#rejoindre-un-moteur-détaché).

`npm run gui` reconstruit l’interface, lance le moteur et ouvre la [fenêtre Octave](app-bureau.md) avec Electron.

Si l’accès au modèle manque ou est refusé, tapez `/login` dans la TUI attachée : le moteur l’utilise sans redémarrer. Pour arrêter le moteur v1, utilisez **Ctrl+C** dans son terminal ou envoyez SIGTERM au `pid` d’`engine.json` avec `kill`. L’arrêt normal supprime ce fichier. [Protocole WebSocket v1](protocole-moteur.md).

## Dans le terminal

**F1** ouvre l’aide sans effacer le brouillon. **PgUp/PgDn** font défiler le fil ou le panneau ouvert. **Ctrl+L** revient au direct, **Échap** ferme le panneau. **↑/↓** parcourent les saisies précédentes.

**Entrée** envoie au principal, **Alt+Entrée** ajoute une ligne, **Ctrl+O** ouvre les cellules pendant le travail. **Ctrl+G** mène à une commande, un agent ou une cellule. Pendant une réponse, **Entrée** envoie une correction, comme `/steer conserve aussi les cas historiques`. Le principal la reçoit après le lot de cellules en cours. S’il attend ses workers (`task.wait`, `task.run` ou `wait_any` avec un worker), l’attente s’interrompt pour qu’il lise la correction, et les workers continuent. `bash()`, l’attente d’un processus seul et une attente lancée par une cellule précédente vont à leur terme. Les entrées redirigées restent séquentielles.

À la fin de chaque tour, le [bilan des tokens](tui.md#lire-le-bilan-des-tokens) tient en une ligne, sous-agents et synthèses compris. `/context` donne le cumul de session et le détail. L’entrée inclut le cache. Le symbole ≈ signale un coût estimé.

Dans la TUI, **Ctrl+C** arrête le tour en cours et deux pressions au repos à moins de deux secondes d’intervalle quittent le chat. Une erreur fournisseur s’affiche en note et rend l’invite avec le même historique et les mêmes variables Python.

L’en-tête donne le sujet et l’état de la session. La ligne au-dessus de la saisie affiche ce que fait l’agent et le temps du tour. Après 10 secondes sans événement, elle indique le temps écoulé depuis le dernier signal. Le fil identifie les cellules par leur premier commentaire ou, à défaut, la première ligne d’instruction. Voir le [guide du terminal](tui.md).

| Commande | Usage |
| :--- | :--- |
| `/help` | Commandes et raccourcis disponibles |
| `/answer q1 texte` | Répondre en cours de tour par un texte libre ou le numéro d’une option, en TUI locale ou attachée |
| `/steer consigne` | Réorienter le principal pendant le tour en cours, en TUI locale ou attachée |
| `/login` · `/logout` | Connecter ou retirer un fournisseur, par abonnement ou clé API |
| `/advisor` | Au repos, consulter ou changer le modèle auquel les agents demandent conseil avec `/advisor provider/modèle`, ou le couper avec `/advisor off`. |
| `/model` · `/effort` | Au repos, ouvrir le sélecteur ou choisir directement avec `/model provider/modèle`. Consulter l’effort avec `/effort` ou choisir un niveau affiché avec `/effort niveau`. |
| `/agents` · `/agent nom` | Naviguer entre le principal et les workers |
| `/cells` · `/vars` | Parcourir les cellules et inspecter un Python au repos |
| `/context` | Voir la place occupée, les limites du compte et le cumul de session |
| `/lots` · `/branches` | Suivre les tâches partagées, relire puis fusionner ou jeter les changements des workers |
| `/session` | Afficher l’identifiant et le chemin du journal local |
| `/compact status` | Afficher l’occupation, l’état de publication et l’usage de la dernière synthèse |
| `/compact [consigne]` | Demander une synthèse avant le prochain appel du principal |
| `/skills` | Voir les skills découverts dans le projet |
| `/sessions` | Avec `octave`, [lister, ouvrir et gérer](tui.md#sessions) les sessions du terminal et de l’app |
| `/new` | Repartir avec un Python neuf. Avec `octave`, l’ancienne session reste ouverte et `/new DOSSIER` change de projet ; dans le chat local, son contexte se ferme. |
| `/settings` | Régler l'affichage pour ce lancement |
| `/exit` · `/quit` | Quitter. Avec `octave`, la session continue ; dans le chat local, ses agents se ferment. |

Les vues des workers fermés restent consultables sous forme de copies. `/vars` effectue une inspection locale, sans appel modèle. Les pensées internes ne sont pas affichées.

### Conversations longues

La [compaction](compaction.md) est active dans le chat et le moteur. Par défaut, au-delà de 60 % du contexte, le principal reçoit une invitation. À 85 % au plus tard, Octave tente une synthèse à la prochaine requête éligible. Pour orienter la reprise, tapez par exemple `/compact conserve les décisions et les tests en attente`, puis envoyez la suite de votre demande. Le Python reste vivant. En cas de refus ou d’expiration, Octave conserve le contexte précédent. Pour lancer une nouvelle conversation sans compaction, utilisez `npm run chatgpt -- --compaction off`.

### Travailler sur un autre projet

Le répertoire courant devient celui du Python et des commandes. Lancez Octave depuis le projet cible :

```sh
cd /chemin/du/projet
octave
```

La commande `octave` s’installe une fois par `scripts/install.sh` ([Démarrage](../README.fr.md#démarrage)). Sans argument, elle ouvre le terminal sur la dernière session encore ouverte du dossier, sinon sur une nouvelle ; `octave --gui` ouvre l’interface dans la fenêtre Octave sur ce dossier. Les deux partagent [les mêmes sessions](tui.md#sessions). `octave --chat` garde le chat dans son propre processus, sans service ; `octave --chat --chatgpt` n’y utilise que les connexions ChatGPT. Les clés viennent toujours du fichier `.env.local` d’Octave, jamais de celui du projet ; `--chatgpt` n’en lit aucune. Sans la commande, `node /chemin/vers/octave/src/cli.ts --chat --chatgpt` fonctionne aussi depuis le projet.

À chaque appel, le principal et ses workers reçoivent dans le prompt système le modèle utilisé, la date locale, le répertoire courant du Python, la racine de l’espace de travail et la présence d’un dépôt Git. La racine est le dossier le plus proche contenant un fichier ou un dossier `.git`, ou le répertoire courant hors dépôt. Un changement de dossier avec `os.chdir()` est visible dès l’appel suivant.

Au démarrage, Octave charge les consignes `AGENTS.md` — avec priorité à `AGENTS.override.md` — de la racine Git jusqu'au répertoire courant. La consigne la plus proche prévaut. Hors dépôt Git, seul le répertoire courant est consulté.

Les skills sont découverts dans `.agents/skills/`, `.pi/skills/` et `.codex/skills/` aux mêmes niveaux. Leur nom, description et chemin sont présentés à l'agent, qui lit le `SKILL.md` au besoin. Les ressources globales du home, plugins, extensions et serveurs MCP ne sont pas chargés par cette découverte.

Quand la délégation est active, Octave ajoute son guide `shared-repl` au catalogue, même pour un autre projet. En solo, il omet ce guide intégré. Un skill du projet de même nom reste disponible dans les deux modes. Les profils sans découverte de ressources gardent un catalogue vide.

### Connaître les droits de l’agent

Dans une cellule, `print(task)` indique les opérations liées au rôle courant. Une feuille ou une branche peut relire sa mission et remettre son résultat. Un manager peut aussi lancer des workers vierges. Seul le principal avec délégation peut créer des branches. Une branche locale conserve le préfixe de la conversation pour le cache. Son avis de départ indique les restrictions qui s’appliquent à la place du bloc réservé au principal.

Les signatures décrivent les paramètres acceptés par Python. L’hôte vérifie chaque opération. Par exemple, `authorize` exige un lanceur compatible et `shared.permissions` indique les droits accordés dans ce Python. Copier une variable qui désigne une façade ne transmet aucun droit.

Les consignes envoyées au modèle et les aides Python suivent le contexte à chaque appel, y compris après reprise. Une question exige une interface interactive, un nouveau widget exige une page connectée et son réveil hors tour dépend du moteur. Pour joindre une image, il faut un modèle compatible et un kernel local.

### Vérifier une interface web

`npm ci` installe [Playwright CLI](https://github.com/microsoft/playwright-cli) dans Octave. `scripts/install.sh` et `octave update` préparent Chromium s’il manque, y compris après un changement de version de Playwright. Sans la commande `octave`, lancez `npm run setup:browser` à la racine d’Octave. Cette commande télécharge le navigateur dans `.harness-state/browsers/`. Sous Linux, les bibliothèques système nécessaires à Chromium doivent aussi être présentes. Aucun paquet global ni fichier de configuration dans le projet cible n’est requis.

Pour vérifier cette installation, `npm run check:browser` ouvre deux pages `about:blank` indépendantes depuis deux Python et vérifie leur état. Ce contrôle facultatif ne sollicite aucun modèle et reste séparé de `npm run check`.

En solo comme en équipe, le [guide playwright-cli](../.agents/skills/playwright-cli/SKILL.md) apparaît dans `/skills` lorsque la découverte est activée. Le guide du projet a priorité s’il porte le même nom. L’agent lit les instructions au besoin et appelle la CLI depuis `bash()` dans `python_repl`. Vous pouvez par exemple adresser cette demande à Octave une fois l’application lancée.

> Vérifie la connexion sur http://localhost:3000 avec le compte de test du projet. Reproduis le problème sur mobile, corrige-le puis contrôle le résultat dans le navigateur.

Chaque Python dispose d’une session nommée distincte. Le navigateur se lance à la demande, sans fenêtre par défaut. Les commandes successives dans le même dossier retrouvent la page ouverte. Le guide prévoit `playwright-cli close` en fin de vérification. À la fermeture du Python, Octave tente aussi de fermer sa session par défaut depuis son dossier de départ. Les sorties automatiques restent dans le répertoire temporaire du Python. Une capture enregistrée explicitement dans le projet y reste. Les sessions de navigation ne sont ni copiées dans un fork ni restaurées par `--resume`.

### Inspecter une session

Chaque conversation CLI écrit un journal privé sous `.harness-state/sessions/<UUID>/`, dans le projet courant. Le chat indique l’identifiant court. `/session` affiche le chemin complet. Le mode `--debug` l’affiche dès le démarrage. Pour une session démarrée dans le dépôt Octave, ouvrez un autre terminal dans ce même dépôt :

```sh
npm --silent start -- --sessions
npm --silent start -- --session UUID --worker analyse --tail 50
```

Remplacez `UUID` par l'identifiant listé et `analyse` par le nom du worker. Ces commandes n'utilisent ni fournisseur ni Python. `HARNESS_SESSION_LOG_DIR` permet de choisir un dossier commun explicite. Les journaux conservent des extraits de messages, de code et de remises, ainsi que des compteurs de sortie Python regroupés par agent, cellule et canal sur des fenêtres de 100 ms. Ils restent sur disque après la sortie, sans rotation automatique. Le filtrage des secrets connus ne couvre pas toute donnée sensible.

### Reprendre après fermeture

```sh
npm run chatgpt -- --resume
npm run chat -- --resume
npm run serve -- --resume UUID
```

`--resume` accepte un identifiant complet ou un préfixe unique. Sans identifiant, Octave choisit la sauvegarde valide la plus récente du dossier courant. Si une version plus récente est écartée, le démarrage indique son identifiant court et la raison. Fermez la session source avant de la reprendre et relancez la commande depuis son dossier de travail.

Si le projet a été renommé ou déplacé avec son dossier `.harness-state/`, ajoutez `--here` pour poursuivre la session là où il se trouve maintenant :

```sh
octave --resume UUID --here
```

Fermez d’abord la session : après `/exit`, `octave` la garde ouverte. Si le dossier a déjà changé de nom, `octave service stop UUID` la ferme.

L’identifiant est obligatoire : le refus d’une reprise ordinaire donne celui de la session la plus récente et son ancien dossier. La session d’origine n’est pas réécrite. La nouvelle note l’ancien dossier dans `relocatedFrom` de son `session.json`, garde la même lignée et se reprend ensuite sans `--here`. L’avis de reprise indique au principal l’ancien et le nouveau dossier, ainsi que le système s’il a changé : les chemins absolus de la conversation et des variables restaurées désignent toujours l’ancien dossier, et Octave ne les corrige pas. Si la session s’arrête avant la première réponse, l’avis revient à la reprise suivante. La page web retrouve le fil, le titre et le nom de la conversation déplacée. Les droits privés et l’appartenance à l’utilisateur courant restent exigés.

La reprise applique l’effort, la compaction, `--subagents` et `--max-depth` sauvegardés, sauf `--effort` donné au lancement. Les anciennes sessions sans réglage de compaction la laissent désactivée. Le lancement ChatGPT reprend le modèle OpenAI sauvegardé ou sélectionne Sol si le fournisseur était différent. Le lancement général reprend le modèle sauvegardé sauf si `--model` ou `PI_MODEL` est défini. Un drapeau de délégation qui contredit la sauvegarde provoque un refus qui indique la valeur à utiliser. Après un changement par `/model` ou `/effort`, Octave republie le point de reprise disponible avec les nouveaux réglages en réutilisant ses fichiers. Si la reprise porte une demande interrompue, les réglages sont enregistrés à la fin du premier tour. La fermeture attend la publication.

Le chat et le moteur détaché enregistrent chaque demande du principal sur disque avant de confirmer son acceptation. Le dossier privé se trouve sous `.harness-state/sessions/<UUID>/` par défaut. Le registre `requests/` de la session d’origine contient les demandes et les résultats complets, y compris les remises structurées. Ces fichiers peuvent contenir des données sensibles en clair. Conservez les dossiers de la lignée ensemble. Une seule instance à la fois peut y écrire. Les commandes ponctuelles et les benchmarks ne créent pas ces points de reprise.

Octave publie une sauvegarde après chaque lot d’outils terminé et à la fin de chaque tour, y compris après un échec. La réponse finale du moteur attend cette tentative de publication. Quand le principal attend ses workers après une réponse, la sauvegarde date du début de l’attente : une coupure brutale perd ce que les widgets et les tâches de fond ont changé depuis. `OCTAVE_CHECKPOINT_EVERY` règle le nombre de lots entre deux copies, par défaut 1. `OCTAVE_SNAPSHOT_TIMEOUT` limite chaque opération Python de copie ou de restauration à 30 s par défaut, hors délai d’interruption du noyau et entrées-sorties disque. Si une tâche de fond retient Python au-delà, la copie est abandonnée sans l’arrêter ; elle reprend dès que Python se libère, au plus tard à la fermeture. Augmenter l’intervalle entre deux copies réduit le coût et expose davantage de travail à une coupure.

Le dernier tour enregistré et l’état de la sauvegarde sont indiqués dans l’interface. Une copie complète couvre le transcript, l’historique des cellules et les variables Python éligibles sans omission déclarée. Une copie partielle conserve la conversation et signale les variables ignorées ou l’absence de Python. Un échec de publication laisse le dernier point disponible. Les reçus peuvent être plus récents que celui-ci.

- `npm run chat -- --resume UUID` reprend la dernière génération exploitable. Le moteur vérifie les tailles et les empreintes SHA-256 avant de charger les fichiers. Si la dernière génération est corrompue, il essaie la précédente. Si seule la copie Python est perdue, une conversation dont les empreintes restent valides peut être reprise seule.
- `npm run chat -- --resume UUID@complete` sélectionne la dernière génération complète conservée dans ce dossier, et `UUID@python` la plus récente qui contient Python, ses omissions signalées. Octave propose la seconde quand la dernière génération n’a pas Python, par exemple après un arrêt brutal pendant une cellule de fond. Le transcript et Python proviennent toujours du même point. Les modifications du projet sur disque ne sont jamais annulées par cette commande.
- Après une coupure, examinez les opérations signalées avant de poursuivre. Une cellule commencée sans retour peut avoir écrit un fichier ou envoyé une requête. Vérifiez la destination ou sa clé d’idempotence. Octave ne relance aucune cellule automatiquement. Une nouvelle demande explicite peut ensuite terminer le travail.

Dans `resume/`, `current.json` indique la dernière publication et `previous.json` la copie complète de secours si elle existe. La dernière génération qui contient Python est gardée aussi. Chaque nouvelle génération contient `transcript.json`, `history.json`, `integrity.json` et, si la copie a réussi, `python/`. Les fichiers et les dossiers sont synchronisés avant nettoyage. Les anciennes sauvegardes sans empreinte restent lisibles. Ces copies locales ne protègent pas contre la perte du disque.

Reprendre une session recharge l’état Python sauvegardé, ce qui exécute du code. Ne reprenez que vos propres sessions. Octave refuse les fichiers et dossiers de reprise accessibles à d’autres utilisateurs ou passant par un lien symbolique, et vérifie de nouveau les entrées avant de charger l’état Python. Les noms commençant par `_` ne sont jamais sauvegardés. L’avis de reprise indique au principal si la sauvegarde Python est absente et, lorsqu’elle existe, cite jusqu’à 64 noms non restaurés suivis du nombre de noms omis. Il accompagne le premier message utilisateur jusqu’au premier appel réussi du principal, puis reste dans le transcript de ce tour. Les workers, les checkpoints nommés et l’espace partagé repartent à vide. Les événements de l’ancien journal ne sont pas rejoués. Le nouveau journal indique la provenance et le résultat de la reprise dans `session_resumed`, que le moteur transmet lors de la relecture.

### Déplacer une session sur un serveur

Depuis l’app, utilisez le [menu sous le chat](serveur.md#changer-de-machine) pour changer de serveur ou revenir sur cet ordinateur. Au terminal :

```sh
octave move mon-serveur
```

La commande poursuit la dernière session du dossier sur un serveur où Octave est [déjà installé](serveur.md), avec son code, sa conversation, ses variables Python, ses pièces jointes et ses échéances. Ajoutez le début d’un identifiant pour en choisir une autre : `octave move mon-serveur 2ec4d88b`.

Dans l’app, le même déplacement part de la pastille **Local**, sous la zone de message : [continuer une session sur un serveur](interface-web.md#continuer-une-session-sur-un-serveur).

`mon-serveur` est un raccourci de `~/.ssh/config`, ou `utilisateur@adresse`. Octave utilise votre `ssh`, avec ses clés et ses confirmations : il ne lit ni clé ni phrase secrète, et aucun port ne s’ouvre sur le serveur. Pour passer par Tailscale, donnez un raccourci dont l’adresse est celle du serveur sur Tailscale.

Octave affiche d’abord ce qui part, les commandes qui se sont arrêtées avec la session et ce qui reste ici, puis attend votre accord.

- **Session ouverte.** Octave s’assure d’abord que le serveur répond, puis ferme avec votre accord une session gardée ouverte par le service, qu’elle vienne de l’app ou de `octave`. Quittez vous-même celle de `octave --chat` avec `/exit`. Un tour en cours n’est jamais interrompu.
- **Code.** Le serveur clone l’adresse `origin` avec son propre accès, puis reçoit par SSH les commits non poussés, l’index et les fichiers modifiés, supprimés ou nouveaux. S’il ne peut pas cloner, il reçoit par SSH la branche courante et son historique, sans les étiquettes. Un mot de passe ou un jeton placé dans l’adresse n’est pas envoyé. Une panne de Git arrête le déplacement.
- **Sans Git.** Tout le dossier part, sauf `node_modules`, `.venv`, `venv`, `__pycache__`, et ce que la règle suivante laisse ici.
- **Fichiers laissés ici.** Les fichiers ignorés par Git, les dépôts imbriqués et les fichiers au nom de secret que Git ne suit pas : `.env` et ses variantes, `.netrc`, `.npmrc`, `.pgpass`, clés SSH, `.pem`, `.key`, `.p12` et `.pfx`. Octave ne lit pas le contenu des fichiers : un secret placé ailleurs part avec le sien. Chaque liste cite jusqu’à 12 noms, puis le nombre des autres, mais nomme toujours les fichiers au nom de secret. Octave propose ensuite d’ajouter ce qui reste ici. `--with .env` fait de même sans question, et se répète. Un dépôt imbriqué ajouté ainsi part entier, avec sa configuration.
- **Destination.** Le dossier porte le nom du projet, dans le dossier personnel du serveur, avec un numéro si ce nom est pris. `--to dossier` en choisit un autre. Un dossier qui contient déjà quelque chose n’est jamais modifié.
- **Ce qui ne suit pas.** Les sous-modules, les fichiers Git LFS, les autres branches locales, les remisages (`git stash`), les étiquettes non poussées, les hooks, le réglage d’une extraction partielle (le serveur reçoit tous les fichiers), les paquets installés, les onglets et les connexions du navigateur, et la connexion aux modèles. Connectez le modèle une fois sur le serveur avec `/login`.

À la fin, Octave donne la commande `ssh` qui ouvre la session sur le serveur. Elle y continue si la connexion tombe. Au premier message, l’agent apprend le nouveau dossier, le nouveau système et les commandes qui tournaient lors de la dernière sauvegarde. Il ne les relance pas de lui-même.

Tout s’assemble sur le serveur dans un dossier provisoire `.octave-move-…`, à côté de la destination. Octave y relit la session et exige la même sauvegarde qu’au départ avant de donner au dossier son nom définitif. Un échec, une coupure ou Ctrl+C avant cette étape ne laisse pas de projet incomplet, et la session reste utilisable ici. Une fois commencée, la dernière étape se termine sur le serveur même si la connexion tombe. Octave demande alors au serveur où elle en est, et vous prévient s’il ne peut pas le savoir. Si la connexion se coupe au point que le nettoyage échoue, la commande donne le chemin du dossier provisoire à supprimer.

La session d’origine n’est pas effacée. Un fichier `moved.json` y note le serveur et la date, et une reprise ici le rappelle. Rien ne synchronise ensuite les deux copies : ne poursuivez que l’une d’elles.

`--yes` déplace sans question. Sans terminal, la commande affiche le plan et s’arrête si `--yes` manque.

## Sous le capot

```mermaid
flowchart LR
    U[Demande] --> A[Agent principal · Pi]
    A -->|python_repl| P[Python persistant]
    P --> F[Fichiers · Bash · données]
    P -->|task.run / task.spawn| H[Hôte TypeScript]
    H --> W[Worker Pi + Python séparé]
    W -->|remise| H
    H -->|résultat| P
```

Le principal comprend la demande, réalise le travail ou délègue selon le besoin, puis restitue. Son prompt recommande la délégation pour une contribution indépendante, une compétence distincte ou une isolation utile du contexte ; un protocole explicitement demandé reste prioritaire. Les lectures, calculs et résultats peuvent rester dans Python : seuls les extraits affichés ou explicitement transmis entrent dans le contexte du modèle.

<details>
<summary><strong>Primitives Python et délégation</strong></summary>

Les primitives suivantes sont préchargées dans `python_repl`. Ce sont des cellules exécutées par l'agent, pas des commandes à saisir dans le chat :

Chaque façade se présente : `print(task)`, `print(repl)` ou `print(process)` affichent une courte fiche d’usage, et `help(task.spawn)` détaille une méthode. Les retours des façades ont une forme commune : `r.champ` et `r['champ']` lisent la même valeur, `print(r)` montre les champs et `r.to_dict()` rend un dictionnaire ordinaire. Le dossier de lancement est ajouté en fin de `sys.path` : les paquets du projet s’importent directement, sans masquer la bibliothèque standard.

```python
# Lire et filtrer localement, en conservant les données complètes.
from pathlib import Path
readme = Path("README.md").read_text(encoding="utf-8")
titres = [ligne for ligne in readme.splitlines() if ligne.startswith("#")]
print(titres)

# Lancer une commande avec un délai explicite en secondes.
resultat = await bash("rg --files src", timeout=30)
print(resultat.exit_code, resultat.output[:2000])
```

### Dialoguer et attendre plusieurs travaux

Le principal peut informer et poser une question pendant le tour. Dans le terminal, choisissez une option avec ↑↓ puis Entrée, ou écrivez votre réponse. [Guide de la TUI](tui.md#répondre-au-principal).

```python
q = await user.ask("Quelle version vérifier ?", options=["V2", "V3"])
job = await process.start("git status --short")
event = await wait_any(q, job, timeout=30)
if event is not None and event.source is job:
    await user.notify("État du dépôt disponible")
choix = q.answer if q.answered else await q.wait()
print(choix)
```

- `user.ask` rend la main dès l’affichage. Si la réponse reste non lue, le principal reçoit un avis au prochain appel modèle. Une réponse tardive peut reporter la remise si le budget le permet. Les questions expirent en fin de tour et ne sont ni copiées dans un fork ni restaurées. En mode ponctuel ou en entrée locale redirigée, `user.notify` reste disponible et `user.ask` échoue immédiatement.
- `wait_any` accepte des poignées de workers, des processus, des questions et des tâches ou futures Python déjà lancées. Le premier résultat expose `source` et `result`. Le délai facultatif en secondes renvoie `None` à expiration. Les autres travaux continuent. Les attentes individuelles se composent aussi avec `asyncio.gather`.
- Les réponses transitent en mémoire. Les sorties, variables et messages qui les réutilisent suivent les règles habituelles de visibilité et de sauvegarde. Évitez les secrets.

### Rechercher et lire sur le web

```python
hits = await web.search("python asyncio documentation", limit=3)
print([(h.title, h.url, h.snippet) for h in hits])
page = await web.read(hits[0].url)
print(page.url, page.title, page.text[:800], page.links[:3])
```

`web.search` transmet les mots recherchés à Bing et extrait jusqu’à dix liens des résultats HTML publics. Ce format peut changer et le service peut limiter les requêtes. Sans résultat exploitable, Python reçoit une erreur explicite. Aucune clé ni installation supplémentaire. Évitez les informations privées dans les requêtes et les URL.

`web.read` lit les pages HTTP(S) publiques et les fichiers texte, avec cinq redirections au maximum et une limite de 4 Mio. Les scripts ne sont pas exécutés. Utilisez Playwright pour les pages dynamiques. Le délai d’attente est de 25 secondes. `HARNESS_NETWORK_MODE=disabled` désactive ces deux opérations. Les agents disposent toujours des droits réseau de leur environnement.

### Décider sans agent

Un modèle de décision lit un état JSON et répond à des questions typées, en un seul appel : pas de conversation, pas de Python séparé, pas d’outil. Il convient pour trier, router ou filtrer beaucoup d’éléments à faible coût, et laisse les cas difficiles à un agent.

```python
import asyncio

tickets = [{"id": 1, "texte": "L’application plante au démarrage"}, {"id": 2, "texte": "Comment exporter en CSV ?"}]
decisions = await asyncio.gather(*[
    decide(ticket, choices={"bug": "Un défaut à corriger", "question": "Une demande d’aide"},
           instructions="Classe le ticket.")
    for ticket in tickets
])
seuil = 0.7  # choisi par l’agent pour cette tâche, pas par le harnais
incertains = [ticket for ticket, d in zip(tickets, decisions) if d.confidence < seuil]
if incertains:
    remise = await task.run("Classer ces tickets ambigus en bug ou question : " + str(incertains))
print([(t["id"], d.choice, round(d.confidence, 2)) for t, d in zip(tickets, decisions)])
```

`r.choice`, `r.confidence` et `r.probabilities` donnent la réponse, `r.model` le modèle interrogé et `r.usage` les jetons et le coût. `questions={…}` pose plusieurs questions dans le même appel : `choice` (un libellé parmi au moins deux), `score` (un rang sur une échelle ordonnée) ou `bool` (une probabilité), chacune avec ses `instructions` et ses `criteria`. Les réponses se lisent dans `r.answers['nom']`. L’état peut être un dictionnaire JSON ou un texte, qui devient `{'text': texte}`.

Par défaut, `decide` interroge `opencode-go/jev-1.14` ; `await decide.models()` liste les modèles de décision réellement disponibles et `model='provider/id'` en choisit un. Un modèle de décision ne conduit jamais un agent : le principal, `task.spawn`, `task.run`, `task.fork` et `/model` le refusent. À l’inverse, `decide` refuse un modèle de chat avant tout appel. Sous une connexion ChatGPT, OpenAI ne propose pas de modèle de décision : son point d’accès exige une clé API.

`decide` est disponible pour le principal, les workers et les branches, même sans sous-agents. Seul un enfant lancé avec `authorize=` en est privé : l’appel part de l’hôte, et ses données sortiraient hors de son filtre. Une tâche Python annulée (par exemple par `asyncio.wait_for`) retire sa décision de la file, ou interrompt l’appel en cours. Au plus huit décisions partent en même temps pour toute la session ; les suivantes attendent leur tour. Un échec du modèle lève `RuntimeError`, sans résultat partiel. La consommation apparaît dans l’usage du fournisseur comme celle du chat. Le journal garde le modèle, le nombre de questions, la taille de l’état, la durée, le statut et l’usage, jamais l’état, les consignes, les critères ni les réponses.

### Demander conseil à un autre modèle

Un agent peut consulter un **advisor** : un worker lancé sur le modèle de votre choix, qui lit la session de l’agent et les fichiers du projet, puis rend son conseil en texte.

```python
advice = await advise("Le test échoue encore après deux corrections du parseur. Est-ce la bonne piste ?")
print(advice)
```

- **Ce que lit l’advisor.** Une copie figée de la session de l’agent qui demande conseil, dans la variable Python `session` : messages, code et sorties des cellules, dans l’ordre. Sa mission contient la question et un sommaire. Les sorties viennent de la capture conservée (32 768 caractères par canal, 64 dernières cellules) ; pour une cellule plus ancienne, seul reste l’aperçu montré à l’agent et `truncated` vaut vrai. La synthèse d’un compactage suit la première demande ; après une reprise, elle seule garde les messages compactés avant.
- **Ce qu’il ne lit pas.** Le raisonnement privé et les secrets connus sont retirés. Les variables Python de l’agent ne sont pas copiées : mettez les données utiles dans la question.
- **Déléguer.** L’advisor du principal peut lancer ses propres workers, qui reçoivent la même `session`. Celui d’un worker n’en lance pas : la limite de deux niveaux ne change pas. Un advisor ne peut pas consulter un autre advisor.
- **Écriture.** Ses consignes lui demandent de ne rien modifier. Rien ne l’en empêche techniquement.
- **Échec.** Un advisor coupé, sans accès ou en erreur lève `RuntimeError` dans la cellule, et l’agent peut continuer sans lui.

L’agent retrouve cette fonction sans la connaître : `print(advise)` nomme l’advisor actif ou dit qu’il est indisponible, `help(advise)` donne le détail, `print(task)` la rappelle et [`discover`](discovery.md) la propose. Quand l’advisor est coupé ou sans accès, ces rappels disparaissent.

L’advisor est `openai/gpt-6.3-astra` par défaut. `/advisor provider/modèle` le change pour la session, `/advisor off` le coupe, dans le terminal comme dans la page. Pour changer le défaut des prochaines sessions, ouvrez **Settings → Model, effort and context → Default advisor** dans l’interface web, ou ajoutez `"advisor": "provider/modèle"` à `preferences.json`. Une session reprise garde l’advisor qu’elle avait. Sans accès au modèle choisi, les consignes ne proposent pas `advise`. Les filtres du [routage](routage-workers.md) ne s’appliquent pas à l’advisor, puisque son modèle est choisi explicitement.

Chaque agent qui peut déléguer lit dans sa consigne le modèle sur lequel il tourne, celui de son advisor et leurs tarifs au catalogue, en dollars par million de jetons. La consigne lui demande d’en tenir compte : garder les décisions difficiles, confier un travail bien défini et facile à vérifier, relire de plus près un worker plus faible. À un advisor plus fort, il soumet le jugement dont il doute le plus ; d’un advisor égal, il attend un regard neuf. Le [routage](routage-workers.md) choisit toujours le modèle des workers quand l’agent n’en impose pas. Le tarif n’est qu’un repère, surtout d’un fournisseur à l’autre. Un tarif nul ou inconnu n’est pas annoncé. `await task.models()` donne les mêmes tarifs dans `usd_per_million`. Quand l’advisor tourne sur le même modèle que l’agent, même par un autre fournisseur, la consigne le dit.

Les workers héritent de l’advisor de leur parent. `task.spawn` et `task.run` acceptent un autre choix pour un worker :

```python
r = await task.run("Corrige la migration", advisor="openai/gpt-6.2-sol")   # ou advisor="off"
```

Seul un worker capable de déléguer peut consulter un advisor : les workers d’un worker, un worker lancé avec `authorize=` et tous les workers sous `--max-depth 1` n’ont pas `advise`. Leur donner un `advisor=` autre que `off` lève une erreur.

Annuler l’appel arrête l’advisor. Un nouveau message de votre part interrompt seulement l’attente : l’advisor continue et sa remise reste lisible avec `task.wait`. Un conseil compte dans la limite d’enfants de la demande et consomme le quota du modèle consulté. Le journal garde le lancement de l’advisor (`worker_created`, `kind` vaut `advisor`, modèle) et, comme pour tout worker, des extraits bornés de ses messages, dont le début du sommaire. La copie de la session n’y entre pas. Cette copie est un fichier privé temporaire, effacé à la fin de l’advisor.

### Processus et images

Pour lancer une commande et continuer à travailler, utilisez une poignée dans le Python de l’agent.

```python
tests = await process.start("npm test")
await tests.notify_on_exit()
# Dans une autre cellule, pendant que les tests tournent
print(await tests.status(), await tests.tail(20))
# Après la fin ou lorsque la suite du travail en dépend
resultat = await tests.wait(timeout=30)
print(resultat.exit_code)
```

Le délai de `wait` laisse la commande en vie. `await tests.stop()` arrête son groupe. Lancez la commande sans `&`. L’avis facultatif signale le PID et le code de sortie au prochain appel naturel de cet agent, sans réveil automatique. `await process.list()` donne les statuts et `process.get(pid)` retrouve une poignée. Chaque Python retient au plus 32 entrées et écarte une commande terminée pour faire de la place. Les commandes peuvent traverser plusieurs messages du chat tant que le même Python reste actif. Elles sont arrêtées à sa fermeture et ne sont pas restaurées par une reprise ou un fork. Pour arrêter une commande en cours après une interruption de tour, utilisez sa poignée.

Pour inspecter une capture réalisée avec une CLI de navigateur, un graphique ou un autre fichier local, l’agent peut joindre des pixels à sa prochaine décision.

```python
await repl.image("capture.png")
```

Le modèle doit accepter les images. PNG et JPEG uniquement, 12 Mio maximum par fichier et quatre images au plus avant le prochain appel. Pi adapte le rendu à 2 000 pixels par côté et à 2 Mio encodés par image. Cette action transmet le contenu au fournisseur. Les pixels joints sont temporaires et restent hors des journaux, de la synthèse et du transcript de reprise. Les pages connectées en reçoivent une [copie réduite](interface-web.md#ce-que-la-page-montre), gardée dans la mémoire du moteur jusqu’à son arrêt ; au-delà de 4 Mio, les plus anciennes sont oubliées. Conservez le fichier si une nouvelle inspection est nécessaire. Un fichier modifié sera relu dans son état courant. Une image encodée manuellement dans du texte ou une variable Python suit les règles ordinaires de ces données.

Pour déléguer une tâche autonome :

```python
remise = await task.run(
    "Lire README.md et relever les commandes de démarrage",
    constraints="Ne modifier aucun fichier",
)
if remise.status in ("done", "partial", "blocked"):
    await task.finish(remise)
```

`task.run()` sans objectif transmet la demande courante exacte. Un worker vierge reçoit sa mission et la demande utilisateur source du tour si elle est différente, sans copier l'historique ni les variables du parent. `task.spawn` puis `task.wait` permettent d'avancer sur un travail indépendant pendant son exécution ; `task.collect` lit son état sans attendre. Une remise comporte `status`, `artifact`, `checks` et `remaining` ; son statut est déclaré par l'agent, sans validation métier automatique.

Sans `model=`, Octave peut [choisir le worker selon la mission et les classements Arena](routage-workers.md). Le handle et la remise exposent `model` et `routing`. Un modèle explicite garde la priorité.

`await task.wait(h)` attend la remise sans limite de durée, même pour un worker de plusieurs minutes : inutile de boucler. `await task.wait(h, timeout=2)` attend au plus deux secondes, puis renvoie la remise disponible ou le statut `running`. Le worker continue dans ce dernier cas. Le délai va jusqu'à 24 jours, la plus longue minuterie de Node. Avec plusieurs cibles, le délai est commun et chaque cible conserve son propre résultat.

Le principal peut aussi répondre sans attendre. Son tour reste alors ouvert tant que ses workers travaillent. Un message, une demande `/btw` avec réponse, une réponse à `user.ask`, un message d’équipe, un clic de widget qui le réveille (au plus un rappel toutes les 10 secondes) ou la fin d’un worker lui rend la main. Une remise lue par une tâche asyncio pendant que la cellule qui l’a lancée tourne encore compte comme lue, comme une réponse à `user.ask` reçue par une tâche asyncio : elle ne rappelle pas le principal. `await task.finish(…)` et l’interruption terminent le tour et arrêtent les workers encore actifs. Une commande ponctuelle (`npm start -- "…"`) rend la dernière réponse, donnée une fois les workers finis.

`await task.finish(…)` rend une `Soumission` : les quatre champs remis et `pending`. La remise part à la fin du lot de cellules si toutes réussissent. Une exception dans une cellule du lot l'annule, même levée après `task.finish`, car l'agent ne la voit plus avant la fin. Le parent reçoit alors `status='error'`, et `r.error` cite la cellule du `task.finish`, la cellule en échec et le type d'exception, sans son texte. `print(r)` affiche `r.error` quand il existe et le début de `r.answer_text` pour une réponse libre.

`await task.list()` liste les enfants directs, leur nom, leur modèle et leur statut de mission, sans charger les livrables. Chaque entrée peut servir de cible à `task.wait` ou `task.collect`. Une réponse libre donne `unstructured` et son texte se lit dans `r.answer_text`. Une mission déclarée `blocked` garde ce statut même après la fin de l’exécution. `await task.models("deepseek", limit=8)` recherche les modèles configurés. Pour en sélectionner un, passez son attribut `selector` à `model=`.

Le paramètre `cwd` de `task.spawn` et `task.run` choisit un dossier existant, absolu ou relatif au dossier de lancement du parent. Le worker y charge les consignes et skills du projet. Préparez vos worktrees avec Git avant de les désigner. Les agents conservent les permissions du compte local. Par défaut, un fork garde le répertoire de départ du principal.

```python
h = await task.spawn("Vérifier le contrat public", cwd="../revue", keep=True)
# Tant qu’il travaille, si la consigne change
await task.steer(h, "Inclure les clients historiques")
premiere = await task.wait(h)
# Une fois la remise obtenue, si un complément est nécessaire
await task.follow_up(h, "Préciser le cas limite détecté")
suite = await task.wait(h)
```

Sans `keep=True`, la fermeture après réponse reste automatique. Avec cette option, le worker garde sa conversation, ses variables et une place parmi les agents simultanés jusqu’à la fin de la demande du parent. Une relance utilise le même budget et remplace sa dernière remise. `await task.cancel(h)` arrête un enfant actif ou libère un worker conservé. Sa dernière remise reste consultable. `await task.delete(h)` arrête aussi le worker, renvoie sa remise et retire son entrée de la liste. Le nombre de lancements déjà effectués reste inchangé. Une correction utilisateur s’adresse au principal, qui peut la transmettre aux workers concernés avec `task.steer`.

Pour les anciennes cellules, ajoutez `from rlm import rlm` avant le premier appel à `rlm`. Seul `task` est préchargé pour déléguer. L’ancienne collecte indique la fin de l’exécution même si la mission est bloquée.

Sans `name`, `task.spawn` et `task.run` tirent le nom de quelques mots de la mission, en minuscules ASCII séparées par des tirets, sur 24 caractères au plus. Si aucun mot ne convient, le nom de départ est `tache`. Si le nom a déjà été utilisé dans la session, Octave ajoute `-2`, `-3` et ainsi de suite.

`task.fork` ouvre plutôt une branche avec la conversation et une copie des variables Python du principal. `task.checkpoint` permet de conserver un point de départ nommé. Les changements de variables de la branche ne reviennent pas au parent ; les objets non copiables sont signalés. Les forks sont réservés au principal, restent terminaux et conservent le préfixe de la conversation active pour favoriser le cache. Après compaction, ils héritent de la vue synthétisée. Seul le principal peut relire les archives.

Pour essayer une modification sans la publier dans le dossier du parent, créez une copie temporaire du projet Git.

```python
a = await task.fork("Essayer une autre implémentation", workspace="isolated")
remise = await task.wait(a)
patch = await task.diff(a)
print(patch[:3000])
# Dans une cellule suivante, après examen
await task.merge(a)  # ou await task.discard(a) pour abandonner
```

La copie part des fichiers présents au lancement du fork, même avec un checkpoint Python. Elle conserve le sous-dossier courant du projet, les modifications locales indexées ou non et les fichiers non suivis non ignorés. Elle a son propre dépôt Git avec un commit initial local, sans historique ni dépôt distant du parent. Les fichiers ignorés non suivis (notamment les dépendances), le dossier `.harness-state` à la racine et l’index du parent restent hors de la copie. Les sous-modules et les liens symboliques absolus ou sortant du projet ne sont pas pris en charge. Une cible de lien qui remonte après un nom de dossier, comme `dossier/../fichier`, est aussi refusée pour éviter les chemins ambigus. Les permissions locales restent les mêmes. Utilisez des chemins relatifs dans la copie, car les chemins absolus hérités peuvent encore désigner le parent.

Après la fin de la branche, `task.diff` donne son patch Git depuis le lancement, y compris les nouveaux fichiers non ignorés. `task.merge` applique ce patch au dossier du parent sans indexer ni créer de commit dans celui-ci. Si un chemin concerné a changé dans le parent, Octave refuse la fusion et conserve la copie pour examen. Une fusion réussie, `task.discard`, `task.delete` ou la fin du tour supprime la copie. La remise reste lisible après fusion ou abandon jusqu’à la fin du tour.

Les espaces `shared` permettent de mettre en commun des données structurées, indépendamment des variables privées de chaque Python :

```python
async with shared('tasks', 'infos') as env:
    env.tasks = [{'title': 'Vérifier les index', 'state': 'todo'}]
    env.infos = {}

h = await task.spawn(
    'Choisir une tâche et publier les observations utiles',
    access={'tasks': 'write', 'infos': 'append'},
)
remise = await task.wait(h)
```

Dans un bloc, les listes et dictionnaires se manipulent normalement : `append`, `+=`, affectation, `del`, boucles et filtres. Les changements sont publiés ensemble à la sortie, après contrôle des droits et des versions. `SharedConflict` impose une nouvelle lecture; le bloc n'est jamais rejoué automatiquement. `read` autorise la consultation, `append` les ajouts sans changer l'existant, `write` toutes les modifications de l'espace. Sans `access`, un enfant n'a aucun accès au tableau. `task.fork` accepte les mêmes droits et consulte le tableau courant, même depuis un ancien checkpoint.

Le [skill shared-repl](../.agents/skills/shared-repl/SKILL.md) détaille les règles et les limites. Les droits concernent le tableau, sans constituer une sandbox du Python. Fonctions, générateurs et connexions ne sont pas partagés par cette interface.

Pour répartir des tâches, `shared.lots` crée un tableau de lots identifiés et versionnés individuellement. Les agents peuvent réserver un lot libre et obtenir un conflit détaillé si son état a changé. Avec `team_brief` à l’admission, ils peuvent partager une progression et adresser un message au propriétaire d’un lot. Dans `await team.roster()`, `done` indique que l’agent a terminé son exécution. Pour connaître le résultat de sa mission, son parent consulte `await task.list()` ou `await task.collect(h)`.

Quand un message arrive dans une boîte qui n’a aucun non-lu, un avis horodaté apparaît à l’appel modèle suivant. Tant qu’il reste des messages non lus, le rappel revient tous les cinq appels du destinataire. Les messages qui arrivent entre deux avis rejoignent le prochain rappel. Une dernière vérification intervient avant la remise si le budget le permet. `HARNESS_TEAM_REMINDER_EVERY` règle l’intervalle. La valeur `0` conserve la consultation manuelle.

</details>

Pour choisir le mode de délégation :

```sh
npm run chat -- --subagents off   # mode solo : délégation refusée côté hôte
npm run chat -- --max-depth 1     # enfants directs seulement, au lieu de 2 niveaux
```

## Rappels programmables

Pendant une demande, chaque agent peut se laisser des rappels dans son Python. Aucun rythme personnel n’est imposé. Par exemple, demandez à Octave de programmer un contrôle de compatibilité avant de rendre son travail.

```python
ci = await reminder.after(minutes=10, message="Vérifier la CI")
await reminder.after(calls=3, message="Réexaminer le diagnostic")
await reminder.before("finish", message="Vérifier la compatibilité des sessions")
print(await reminder.list())
await reminder.cancel(ci)
```

- **Délai ou nombre d’appels**. Le modèle reçoit le texte au prochain appel naturel éligible. Avec `calls=1`, c’est sa prochaine décision. Les synthèses et les appels des autres agents ne comptent pas. Une échéance ne réveille pas un agent, ne coupe pas une cellule et ne lance aucune commande.
- **Répétition bornée**. `await reminder.every(minutes=15, count=4, message="Contrôler la progression")` regroupe les échéances manquées dans un seul avis avec leur nombre.
- **Données partagées**. `await reminder.on_change("suivi", message="Relire le bilan")` signale une fois le prochain changement de version, même si l’agent en est l’auteur. Pour un tableau de lots, préciser un lot existant avec `lot="T1"`. Les droits de lecture sont contrôlés au départ puis à la livraison. L’avis ne contient pas la valeur.
- **Avant la fin**. `before("finish")` demande explicitement un point de contrôle qui peut coûter un appel de plus. Octave reporte une seule fois la réponse libre ou la remise `task.finish`, en commun avec la dernière vérification de la boîte d’équipe. Si le plafond d’appels est atteint, la remise reste prioritaire. Après le contrôle, l’agent peut corriger son travail et rendre sa réponse définitive.

Les rappels survivent à la compaction pendant la demande en cours. Ils expirent à la fin de la demande, à son interruption ou à la fermeture de l’agent. Un worker ou un fork démarre avec une liste vide. Les avis sont transitoires. Une erreur de transport peut empêcher leur livraison. Un agent peut conserver au plus 16 rappels de 512 caractères chacun. Évitez les secrets dans les messages, car le code des cellules peut apparaître dans les journaux. [Protocole et résultats des essais](validation/rappels/bilan.md).

Pour être réveillé plus tard, même après la fin de la demande, l’agent utilise les échéances durables.

## Échéances durables

Demandez par exemple à Octave de relire les issues chaque matin à 9 h. L’agent programme son réveil avec `schedule`. À l’heure dite, le moteur ouvre un tour sans message de votre part. Les échéances survivent à l’arrêt du moteur et à la reprise de la session.

```python
await schedule.cron("0 9 * * 1-5", tz="Europe/Paris", message="Lire les nouvelles issues et préparer un résumé")
```

Le moteur doit tourner à l’heure prévue. Sinon, les occurrences manquées arrivent en un seul événement à sa prochaine ouverture. Chaque réveil coûte un tour de modèle. [Options, garanties et contrat de fichiers](evenements.md).

## Bots persistants

Un bot est une session que le service d’arrière-plan garde ouverte. Il a une mémoire durable, des objectifs, des réveils, des hooks et des envois soumis à votre accord. Il confie le long travail à d’autres sessions, que vous voyez dans la barre latérale. Une consolidation relit ses échanges chaque nuit. [Fonctionnement, réglages et limites](bots.md).

Sur un serveur, `octave bot create NOM` puis `octave bot open NOM` suffisent, [sans l’app](bots.md#depuis-le-terminal). On peut aussi [lui écrire depuis Telegram](bots.md#écrire-au-bot-depuis-telegram).

## Cellules en arrière-plan

L’outil unique `python_repl` reçoit `code`, puis les paramètres facultatifs `yield_time_ms` et `preview_limit`. Après 30 000 ms par défaut, la cellule qui travaille encore rend la main au modèle. La valeur `0` rend la main dès l’envoi au noyau. Le calcul garde son identifiant et continue une seule fois. Les délais des opérations, par exemple `bash(..., timeout=60)`, restent indépendants.

La réponse `cell=cell-42 status=running` donne le temps écoulé et un aperçu borné des sorties. Pour afficher le résultat même si le noyau est occupé, envoyer cette seule ligne dans une nouvelle cellule avec l’identifiant reçu.

```python
await repl.wait("cell-42")
```

Pour conserver le résultat dans une variable, on peut aussi écrire ceci.

```python
r = await repl.wait("cell-42", timeout=300)
print(r)
```

- `timeout` se mesure en secondes. Un délai positif écoulé rend `running` avec le même `r.id`. Une cellule terminée rend aussitôt `ok` ou `error`. `r.result` contient la représentation du résultat et `r.error` décrit l’exception éventuelle.
- `stdout` et `stderr` contiennent les nouvelles sorties depuis le retour anticipé ou la dernière consultation. `r.truncated` signale une perte sur cette tranche. Pour relire la capture conservée, utiliser `await repl.read("cell-42", channel="stdout")`. Les images jointes après le retour anticipé sont présentées à la récupération. La fin seule ne déclenche ni message au modèle ni réveil du fil.
- Appeler `await repl.wait(...)` directement dans la cellule de premier plan du même agent. Le compteur de cette cellule est suspendu pendant cette seule attente, puis reprend avec le temps restant. Un nouveau message interrompt la cellule qui attend avec le statut neutre `wait_interrupted`. L’agent lit le message et le calcul initial continue. Un nouvel appel à `repl.wait` avec l’identifiant initial récupère les sorties encore inédites. Pour soumettre un résultat avec `task.finish`, attendre les calculs utiles puis soumettre dans un lot distinct entièrement terminé.
- Deux cellules du même agent partagent leurs variables et la boucle asynchrone. Éviter de réaffecter les mêmes noms. Un calcul synchrone peut monopoliser la boucle Python. L’attente directe passe par le canal de contrôle du noyau. Utiliser des valeurs littérales pour l’identifiant et le délai, par exemple `await repl.wait("cell-42", timeout=0)`. Une affectation simple peut être suivie de `print(r)` ou de `print(r.status, r.stdout)`. Garder les autres opérations pour une cellule séparée. Elles nécessitent la boucle Python et peuvent encore recevoir `KernelBusy` après cinq secondes, sans avoir été exécutées. Une extension native qui garde le verrou global de Python peut aussi retarder le canal de contrôle.
- Le calcul dépend du noyau. La fermeture interrompt les cellules en cours. Une sauvegarde prise pendant leur exécution conserve la conversation et les captures terminées, sans copie des variables en cours de modification. Après reprise ou dans un fork, les anciennes captures se relisent avec `repl.read`. Aucune exécution en cours n’est restaurée ou rejouée. Vérifier les effets externes avant toute nouvelle tentative.

## Limites

| Sujet | Comportement actuel |
| :--- | :--- |
| Accès local | Python et Bash ont les droits du compte qui lance Octave. Les processus séparés ne constituent pas une sandbox. |
| Délégation | 10 enfants simultanés et 8 lancements par demande (un message envoyé pendant le tour en ouvre une nouvelle), enfants terminés compris, partagés par tout l'arbre. `OCTAVE_MAX_CONCURRENT_CHILDREN` et `OCTAVE_MAX_CHILDREN` changent ces deux valeurs. Profondeur maximale par défaut : 2. |
| Durée et appels | La CLI laisse la durée et le nombre d’appels du tour libres. Chaque appel a ses propres délais. Les limites réseau, fournisseur et de contexte restent applicables. Une erreur passagère du fournisseur est relancée 3 fois par défaut. |
| Commandes Bash | Délai de 600 s par défaut ; `timeout=30` le remplace, `timeout=None` le désactive. Les appels Python directs à `subprocess` ne passent pas par cette façade. |
| Sorties REPL | Aperçu de 4 096 unités UTF-16 par défaut. L’argument facultatif `preview_limit` de `python_repl` permet de choisir de 1 024 à 32 768 unités pour un seul appel, en-tête compris. L’aperçu garde le début et la fin de chaque canal (stdout, stderr, résultat, erreur) et compte ce qu’il ne montre pas de la capture. Les 64 dernières captures (32 768 unités par canal) se relisent avec `await repl.read("cell-3", limit=16000)` (1 à 32 768 par page). Une capture tronquée a perdu le milieu du canal : une marque compte les unités manquantes à cet endroit, et l’aperçu donne ce compte par canal (`lost=`). |
| Persistance | Le chat et le moteur sauvegardent la conversation du principal, les cellules retenues et les variables Python sérialisables. `--resume` repart de la dernière sauvegarde publiée de la session choisie. |
| Compaction | Une synthèse peut perdre des détails. La jauge estime les ajouts depuis le dernier usage mesuré. Les archives privées occupent de la place sur disque. |
| Plateformes | Windows reste non vérifié. |

## Dépannage

| Symptôme | Action |
|---|---|
| Le terminal affiche une erreur de lancement Python | Vérifiez `uv --version` et relancez `npm run setup:python` à la racine d’Octave. |
| Le modèle Go apparaît alors que vous utilisez ChatGPT | Lancez `npm run chatgpt`, puis `/login openai` si nécessaire. |
| « ready (access unverified) » | Un jeton local valide peut suffire au démarrage. Les droits du modèle ne sont confirmés qu’à l’usage. Si l’accès est refusé, reconnectez le compte ou changez de modèle. |
| « Échec du fournisseur » | Le message dit la catégorie et le statut HTTP. En cas de panne transitoire, respectez la prochaine date indiquée avant de réessayer. Accès, quota, requête et contexte ne se relancent pas : corrigez la clé, l’abonnement, le modèle ou compactez. |
| Une réponse semble bloquée | Consultez l’activité et les cellules avec **Ctrl+O**. **Ctrl+C** interrompt le tour. Attendez le retour de l’invite avant de poursuivre. |
| Une sauvegarde manque | Vérifiez le dossier de travail, la liste `npm --silent start -- --sessions` et les droits des dossiers privés. La sauvegarde suit le premier tour. |
| Les touches affichent des caractères bruts | Ouvrez un terminal interactif avec entrée et sortie non redirigées. Avec un tube, Octave traite une ligne par message. |

## Version stable et recherche

La version stable expose `python_repl`, la liste simple des noms Python après synthèse, les forks intégraux et les checkpoints. L’inventaire enrichi automatique, le registre `keep/recall/forget` et l’héritage sélectif restent expérimentaux. La règle H3 de report des synthèses n’est pas activée.

[Vision](research/octave/VISION.md) · [Protocole de benchmark](research/octave/BENCHMARK.md) · [Résultats et décisions H1 à H5](research/octave/JOURNAL.md)

## Développer et explorer

Les contrôles suivants ne lancent aucun fournisseur réel :

```sh
npm run check
npm run build
```

Les tests utilisent des transports modèle contrôlés avec la boucle Pi et de vrais processus Python. Pour afficher l'aide de la CLI : `npm --silent start -- --help` ; pour les diagnostics du chat : `npm run chat -- --debug`.

| Point d'entrée | Rôle |
| :--- | :--- |
| [`src/cli.ts`](../src/cli.ts) · [`src/chat.ts`](../src/chat.ts) | Lancement, conversation et commandes |
| [`src/session.ts`](../src/session.ts) · [`python/harness_task.py`](../python/harness_task.py) | Agents, délégation, forks et remises |
| [`src/resume-saver.ts`](../src/resume-saver.ts) · [`src/session-resume.ts`](../src/session-resume.ts) | Points de reprise : quand les publier, puis leurs fichiers et leur relecture |
| [`src/repl-tool.ts`](../src/repl-tool.ts) · [`src/python-runtime.ts`](../src/python-runtime.ts) | Outil Pi et transport vers le Python persistant |
| [`src/agent-resources.ts`](../src/agent-resources.ts) | Découverte des consignes et skills |
| [`tools/bench/`](../tools/bench/) · [`tools/bench-code/`](../tools/bench-code/) | Comparateurs documentaires et de code, séparés du lancement ordinaire |

Les benchmarks peuvent lancer de vrais fournisseurs et générer des frais ; ils ne font pas partie de `npm test`. Leur présence ne constitue pas une garantie de performance.

Le runtime Python `rlm` provient de **PrimeIntellect/prime-agent** ; il est repris dans `python/rlm/` et élagué de ce qu’Octave n’utilise pas, avec ses [notices et sa provenance](../python/rlm/PROVENANCE.md). La boucle d'agent et les composants de terminal sont fournis par Pi. Le raccord TypeScript et les façades `harness_*` sont propres à ce dépôt.

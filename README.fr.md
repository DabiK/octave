<p align="center">
  <a href="README.md" lang="en">English</a> · <strong>Français</strong>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/readme/logo-dark.webp">
    <img src="assets/readme/logo-light.webp" alt="Octave" width="180">
  </picture>
</p>

<p align="center">
  <strong>L’orchestration as code. Écrite par votre agent.</strong>
</p>

<p align="center">
  <a href="https://octave.iamdabi.com">Site</a> ·
  <a href="#fonctionnalités">Fonctionnalités</a> ·
  <a href="#démarrage">Démarrage</a> ·
  <a href="docs/exemples.md">Exemples</a> ·
  <a href="#documentation">Documentation</a>
</p>

**Installation depuis le dépôt** · [Prérequis et premier démarrage](#démarrage)

- **Windows x64 (PowerShell)** : `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\install.ps1` (sans WSL ni micro-VM).
- **macOS et Linux** : `./scripts/install.sh` ; ajoutez `--skip-gondolin` pour ignorer la micro-VM.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/readme/app-dark.webp">
    <img src="assets/readme/app-light.webp" alt="L’app Octave. L’agent essaie deux correctifs d’un bug de connexion dans deux forks, fusionne celui qui passe les 12 tests et le fait relire." width="830">
  </picture>
</p>

Octave est un agent de code avec un seul outil : une session Python vivante. Au lieu d’appeler des outils un par un, il écrit un programme qui lit, modifie, teste, délègue et décide, puis il le lance. Les variables et les fonctions restent dans la session d’un message à l’autre.

## Fonctionnalités

Un seul bug sert de fil à ces exemples : la connexion d’une boutique échoue depuis 17 h. Les captures montrent la vraie app sur cet exemple scénarisé, sans modèle derrière.

### Des workflows écrits pour votre tâche

> Corrige le bug de connexion. Donne deux essais à Sol, puis passe à Astra. Arrête-toi quand la revue n’a plus rien à redire.

L’agent répond par une boucle, et la lance :

```python
SOL, ASTRA = "openai/gpt-6.2-sol", "openai/gpt-6.3-astra"

@observe(name="Fix")
async def fix(notes, model):
    return await task.run(f"Fix login.js. {notes}", model=model)

@observe(name="Review")
async def review():
    return await task.run("Review the diff.")

@observe(kind="workflow", name="Fix login")
async def ship():
    notes = []
    for model in (SOL, SOL, ASTRA):
        await fix(notes, model)
        verdict = await review()
        notes = verdict.remaining
        if verdict.status == "done" and not notes:
            return "ready to merge"
    return "needs a human"

await ship()
```

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/readme/workflow-dark.webp">
    <img src="assets/readme/workflow-light.webp" alt="Cette cellule dans l’app. La revue refuse deux correctifs de Sol et accepte le troisième, d’Astra. Le panneau Workflows liste les six étapes et leur durée." width="830">
  </picture>
</p>

`@observe` montre chaque étape en direct dans l’app. Vous voulez une autre politique ? Demandez-la, et l’agent réécrit la cellule. Enregistrez les bons workflows comme modules dans Git, et importez-les la fois suivante.

### Des forks qui partent avec tout

```python
fixes = {"bigger": "Make the pool bigger.",
         "give_back": "Always give the connection back."}
forks = [await task.fork(fix, name=name, workspace="isolated")
         for name, fix in fixes.items()]
await task.wait(forks)
```

Un fork part avec la conversation telle que l’agent la voit, une copie de ses variables Python et, ici, sa propre copie du projet. Il n’a rien à redécouvrir. Sur la capture du haut, le correctif évident échoue encore à 3 tests et l’autre passe les 12. L’agent lit les deux comptes rendus, puis fusionne dans la cellule suivante :

```python
await task.merge(forks[1])
```

### Des agents qui travaillent en équipe

```python
await shared.lots.create("jobs", {
    "fix": {"title": "Give the connection back"},
    "review": {"title": "Look for missing tests"},
})
team = dict(team_brief="Fix login", access={"jobs": "write"})
dev = await task.spawn("Fix login.js.", name="dev", model=SOL, **team)
reviewer = await task.spawn("Review each change. Write to dev.",
                            name="reviewer", model=ASTRA, **team)
await task.wait([dev, reviewer])
```

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/readme/agents-dark.webp">
    <img src="assets/readme/agents-light.webp" alt="Le tableau de l’équipe dans l’app : deux tâches, réservées par dev et par reviewer, puis leurs messages. Dev écrit que les tentatives refusées rendent maintenant leur connexion à la base. Reviewer répond qu’aucun test ne couvre une erreur de base de données." width="830">
  </picture>
</p>

Les workers se voient, prennent des tâches sur un tableau versionné et s’écrivent pendant qu’ils tournent, sans passer par l’agent principal.

### Des bots qui restent

```python
await schedule.cron("0 9 * * 1-5", tz="Europe/Paris", message="Check last night's logs.")
await memory.note("Login errors end up in server.log", about="shop/login")
await goals.propose("Keep login up", done_when="No error on /login for 7 days")
await sessions.start("Login is failing. Find out why.", folder="~/shop")
await outbox.send("Login is failing. Looking into it.")
```

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/readme/bot-dark.webp">
    <img src="assets/readme/bot-light.webp" alt="Nova, un bot, raconte ce qui s’est passé la nuit dernière. Sa mémoire est dessinée en pieuvre : 30 souvenirs, un bras par sujet, et un objectif qui attend une décision." width="830">
  </picture>
</p>

Un [bot](docs/bots.md) est une session qui reste une fois la tâche finie. Il se réveille sur un horaire, un hook ou votre message, depuis l’app, le terminal ou Telegram. Il trie sa mémoire chaque nuit, confie les longs travaux à d’autres sessions et suit des objectifs une fois que vous les avez acceptés.

### Des pages dessinées à partir de vos données

```python
def rows(counter):
    return [{"name": key, "requests": n} for key, n in sorted(counter.items())]

w = await ui.view([
    {"title": "{total} failed logins"},
    {"bars": "hours", "label": "name", "value": "requests", "emit": "hour"},
    {"treemap": "routes", "label": "name", "value": "requests", "color": "name",
     "title": "Requests by route"},
], {"total": f"{len(errors):,}",
    "hours": rows(count("hour", errors)),
    "routes": rows(count("route"))})

@w.on("hour")
async def zoom(e):
    inside = [line for line in logs if line.startswith(e["value"]["label"])]
    await w.update({"routes": rows(count("route", inside))})
```

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/readme/ui-dark.webp">
    <img src="assets/readme/ui-light.webp" alt="Une page dessinée par l’agent dans la conversation : 33 377 connexions échouées, en barres par heure, puis les requêtes par route." width="620">
  </picture>
</p>

L’agent assemble des cartes, des listes, des barres, des points et des treemaps à partir de ses variables Python, ou écrit son propre HTML. `logs`, `errors` et `count()` viennent d’une cellule précédente. Ici, cliquer sur une heure compte ses routes en Python, sans appeler le modèle. [Comment marchent ces pages](docs/interface-web.md)

### Décisions, permissions et mémoire, en code aussi

```python
gate = await decide(ticket, choices=["bug", "feature"])
if gate.confidence < .7:
    await task.run(f"Sort this: {ticket}")   # un doute ? un agent regarde
elif gate.choice == "bug":
    await ship()
```

[`decide`](docs/guide.md#décider-sans-agent) interroge un modèle de décision, JEV par défaut, et rend un choix avec sa confiance. Aucun agent à lancer, aucun texte à analyser. Demande une clé API.

```python
def read_only(action):
    return action.operation in {"read", "stat", "list"}

await task.run("Review the diff.", authorize=read_only)
```

Une fonction Python répond à chaque accès à un fichier et à chaque requête HTTP d’un worker. Demande la [micro-VM](docs/sandbox.md), encore expérimentale.

```python
await compaction.compact("Keep the login bug and its fix.")
```

L’agent peut choisir quand [résumer la conversation](docs/compaction.md) et quoi garder. Ses variables et ses fonctions restent dans Python.

### Et aussi

- **App et terminal.** Les deux ouvrent les mêmes sessions. Elles continuent quand vous fermez la fenêtre, et [sur un serveur](docs/serveur.md) aussi.
- **Reprise.** `octave --resume` rend la conversation, les variables sauvegardées et les pages.
- **Des outils qui s’accumulent.** Une fonction écrite dans une cellule sert aux suivantes, et aux forks.
- **Vous gardez le dernier mot.** Un message envoyé pendant le tour arrive à l’agent une fois les cellules en cours terminées.

D’autres cas dans les [exemples](docs/exemples.md) : une usine logicielle du ticket à la merge request, cent tickets triés en parallèle, deux correctifs comparés avant de toucher à vos fichiers.

## Démarrage

### Windows x64 (PowerShell)

Depuis le dépôt, exécutez la commande ci-dessous. Sans Git, enregistrez [install.ps1](scripts/install.ps1) seul, vérifiez son contenu et remplacez `.\scripts\install.ps1` par `.\install.ps1` dans le dossier du téléchargement. Le script propose les outils manquants via WinGet (Git avec Bash, Node.js 24+ avec npm et uv).

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\install.ps1
```

Ouvrez **Octave** dans le menu Démarrer ou relancez le terminal puis tapez `octave doctor` et `octave --gui`. Les sous-agents sont actifs **sans isolation**, avec vos droits Windows. [Installation, mises à jour et limites](docs/installation.md#windows-natif).

### macOS et Linux

Il vous faut macOS ou Linux avec Git, Node.js 24 ou plus récent, npm, [uv](https://docs.astral.sh/uv/) et Bash. Hors Mac Apple Silicon, installez aussi QEMU pour la micro-VM, ou lancez l’installation avec `--skip-gondolin`.

```sh
git clone https://github.com/DabiK/octave.git
cd octave
scripts/install.sh
octave doctor
octave
```

### Première session (tous systèmes)

Sous macOS ou Linux, si le shell ne trouve pas `octave`, l’installateur a affiché la ligne à ajouter à votre PATH. La première fois, tapez `/login openai` pour utiliser votre compte ChatGPT et ouvrez le lien avec **Ctrl+O**, ou choisissez [un autre fournisseur](#modèles). Lancez ensuite `octave` depuis n’importe quel projet.

| Commande | Effet |
| --- | --- |
| `octave` | Ouvre le terminal sur la dernière session ouverte du dossier, ou une nouvelle |
| `octave --gui` | Ouvre l’[app de bureau](docs/app-bureau.md) |
| `octave --resume` | Reprend la dernière session du dossier |
| `octave bot create Nova` | Crée un [bot](docs/bots.md#depuis-le-terminal) |
| `octave update` | Met Octave à jour. Aussi dans l’app : **Settings → Updates** |
| `octave doctor` | Dit ce qui est prêt et ce qui manque |

`octave --help` donne le reste. [Options d’installation](docs/installation.md)

## Modèles

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/readme/providers-dark.webp">
    <img src="assets/readme/providers-light.webp" alt="Les fournisseurs dans les réglages de l’app : ChatGPT connecté, puis GitHub Copilot, Claude, OpenCode Go, OpenRouter, Gemini, Grok, Mistral et Ollama à ajouter, et un bouton pour en montrer douze autres." width="620">
  </picture>
</p>

- **Par abonnement :** ChatGPT avec `/login openai`, GitHub Copilot avec `/login github-copilot` ([à savoir avant](docs/interface-web.md#premier-lancement-et-fournisseurs)).
- **Par clé API :** Claude, Gemini, Grok, Mistral, OpenRouter, OpenCode Go et [douze autres](docs/guide.md#modèles-et-accès), de DeepSeek et Groq à Hugging Face et Vercel AI Gateway, dans **Settings → Providers**. Ou copiez [`.env.example`](.env.example) sous le nom `.env.local` dans le dossier d’Octave, ajoutez votre clé (OpenAI compris) et réglez `PI_MODEL`. Un abonnement Claude, Gemini ou Grok ne donne pas accès.
- **Sur votre machine :** démarrez [Ollama](https://ollama.com), puis `/login ollama`. Ni clé ni facturation. Le modèle doit savoir appeler des outils.

Choisissez un modèle avec `/model`. Par défaut, c’est `opencode-go/deepseek-v4.1-flash`. [Fournisseurs et priorités d’accès](docs/guide.md#modèles-et-accès)

## Sous le capot

Octave s’appuie sur la boucle d’agent de [Pi](https://github.com/earendil-works/pi), avec un processus CPython 3.14.2 par agent, et sur le [runtime Python de PrimeIntellect](python/rlm/PROVENANCE.md). Le modèle voit le code qu’il écrit et sa sortie. Le reste des données demeure dans Python.

Octave fournit des primitives, pas des politiques : les seuils, les routes et les règles sont dans le code que l’agent écrit. [Comment ça marche](docs/guide.md#sous-le-capot)

## Limites

> [!IMPORTANT]
> Par défaut, Python et Bash tournent avec les droits de votre compte, et les workers et les bots aussi. La copie du projet donnée à un fork n’y change rien. L’agent principal tourne toujours en local, même quand les workers sont dans la micro-VM. Travaillez dans un projet de confiance et ne reprenez que vos propres sessions.

- Dix enfants au plus tournent en même temps, huit par demande, sur deux niveaux. Il n’y a pas de plafond global d’appels au modèle : les workers, les résumés et chaque réveil d’un bot comptent dans votre quota.
- Un bot a besoin de l’ordinateur allumé et du service d’Octave lancé.
- Un fork ne reçoit pas les variables de plus de 16 Mio, ni celles qui ne se copient pas, comme une connexion ouverte. Sa copie du projet laisse de côté les fichiers que Git ignore, comme `node_modules`.

## Documentation

**[Lire la documentation en ligne](https://octave.iamdabi.com/docs/)**, en anglais.

Les pages ci-dessous sont dans ce dépôt, en français, sauf Discover qui est en anglais.

[Guide](docs/guide.md) · [Exemples](docs/exemples.md) · [Installation](docs/installation.md) · [Bots](docs/bots.md) · [App](docs/app-bureau.md) · [Terminal](docs/tui.md) · [Serveur](docs/serveur.md) · [Sandbox](docs/sandbox.md) · [Discover](docs/discovery.md) · [Dépannage](docs/guide.md#dépannage) · [Développement](docs/guide.md#développer-et-explorer) · [Benchmarks](docs/code-benchmark.md)

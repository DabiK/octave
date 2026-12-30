<p align="center">
  <a href="README.md" lang="en">English</a> · <strong>Français</strong>
</p>

<p align="center">
  <img src="assets/octave-logo.png" alt="Octave — agents et orchestration" width="300">
</p>

<h1 align="center">Octave</h1>

<p align="center">
  <strong>Un agent Pi. Un outil Python. Des workflows qu’il écrit, arbitre et pilote.</strong>
</p>

<p align="center">
  <code>Node.js ≥ 24</code> · <code>Pi 1.11.0</code> · <code>CPython 3.14.2</code>
</p>

<p align="center">
  <a href="#une-usine-logicielle-dans-une-cellule">Usine logicielle</a> ·
  <a href="#démarrage">Démarrage</a> ·
  <a href="#dautres-exemples-en-une-cellule">Autres exemples</a> ·
  <a href="#sous-le-capot">Sous le capot</a> ·
  <a href="#limites">Limites</a>
</p>

---

## Un seul outil. L’agent écrit le workflow.

**Octave est un harnais agentique à outil unique** (*single-tool harness*). Son seul outil, `python_repl`, donne à l’agent un environnement Python persistant. L’agent y écrit lui-même le workflow. Il récupère, décide, délègue, vérifie et recommence, puis lit ses propres traces pour piloter le flux.

**Des primitives, pas des règles.** Octave fournit les briques : workers, portes de décision, filtres de permissions et suivi en direct de chaque workflow. Les seuils, les routes et les règles restent dans le code que l’agent écrit pour votre dépôt.

## Une usine logicielle dans une cellule

> Emmène le ticket GitLab 123 jusqu’à une MR fusionnée. Arrête-toi s’il n’est pas prêt. Oriente-le selon sa nature. Donne deux tours au dev avec Sol, puis passe à Astra si la revue refuse encore. Lance les tests dans une VM avant de fusionner. Si une étape refuse, arrête-toi et dis-le-moi : ne lance pas le code ici et ne fusionne pas quand même.

<picture>
  <source media="(max-width: 600px)" srcset="assets/octave-usine-mobile.svg">
  <img src="assets/octave-usine.svg" alt="L’agent récupère le ticket avec glab. decide() vérifie s’il est prêt et de quelle nature est le changement, puis l’oriente : bug, feature ou docs. Dans une VM, chaque worker a son propre filtre authorize(). Dev et revue s’enchaînent en trois tours au plus : Sol, Sol, puis Astra. Un worker en lecture seule lance les tests dans sa propre VM. Le principal fusionne.">
</picture>

```python
SOL, ASTRA = "openai/gpt-6.2-sol", "openai/gpt-6.3-astra"
ROUTES = {                        # la forme du flux dépend du ticket
    "bug":     ("Trouve la cause du bug et comment le reproduire.", [SOL, SOL, ASTRA]),
    "feature": ("Trouve où la fonctionnalité doit s’insérer.", [SOL, SOL, ASTRA]),
    "docs":    ("Liste les pages à mettre à jour.", [SOL]),
}
# sur l’hôte, Git ne doit pas lancer les hooks du projet
NO_HOOKS = ("export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.hooksPath"
            " GIT_CONFIG_VALUE_0=/dev/null")
STAGE = f"{NO_HOOKS}; git add -A && git reset -q -- .harness-state"   # l’état d’Octave hors des commits

def step(name, kind="step"):      # chaque appel devient une ligne du panneau Workflows
    return observe(kind=kind, name=name)(task.run)

def handoff(artifact):            # comment un worker rend des données lisibles par la cellule
    return f"Remets avec await task.finish(dict(status='done', artifact={artifact}, checks=[], remaining=[]))"

def fields(result):               # un artefact absent ou mal formé est vide
    return result.artifact if isinstance(result.artifact, dict) else {}

@observe(kind="workflow", name="Usine logicielle")
async def factory(iid):
    ticket = (await bash(f"glab issue view {iid} --comments")).output[:20000]
    gate = await decide(ticket, questions={
        "ready": {"type": "bool", "instructions": "Peut-on commencer sans deviner ?",
                  "criteria": {"true": "Besoin clair", "false": "Questions ouvertes"}},
        "kind": {"type": "choice", "instructions": "Que demande le ticket ?",
                 "criteria": {"bug": "Défaut", "feature": "Ajout", "docs": "Docs"}},
    })
    if gate.answers["ready"].probability < 0.8:
        return "pas prêt"
    kind = gate.answers["kind"].choice
    goal, models = ROUTES[kind]
    brief = await step(f"Explorer · {kind}")(f"{goal}\n{ticket}", authorize=read_only)
    findings = brief.artifact or brief.answer_text
    blocking = []
    for model in models:          # Sol, encore Sol, puis Astra
        todo = f"Implémente le ticket.\n{findings}\nEncore bloquant : {blocking}"
        await step(f"Dev · {model}")(todo, model=model, authorize=edit_code)
        staged = await bash(f"{STAGE} && git diff --cached")
        if staged.exit_code:
            return "échec de git"
        diff = staged.output[-30000:]
        review = await step("Revue", "validation")(f"Relis ce diff.\n{diff}",
                                                    deliverable=handoff("dict(blocking=[…])"),
                                                    authorize=read_only)
        blocking = fields(review).get("blocking", ["aucun verdict"])
        if not blocking:
            break
    else:
        return "revue refusée"
    # le code du worker ne tourne que dans une VM, jamais sur l’hôte
    tests = await step("Tests", "validation")("Lance npm run test une fois. Ne corrige rien.",
                                              deliverable=handoff("dict(exit_code=…)"),
                                              authorize=read_only)
    if fields(tests).get("exit_code") != 0:
        return "tests en échec"
    # --fill pousse la branche ; si un pipeline tourne, glab fusionne quand il passe
    return (await bash(f"{NO_HOOKS}; git switch -c ticket-{iid} && git commit -qm 'Corrige #{iid}'"
                       " && glab mr create --fill --yes && glab mr merge --yes")).output

await factory(123)
```

**Chaque décision de ce flux est du code écrit par l’agent.** Le seuil de préparation, la route de chaque nature de ticket, le modèle de chaque tour et les permissions de chaque worker sont du Python ordinaire. Demandez une autre politique : l’agent réécrit la cellule, sans fichier de configuration à modifier. Le relecteur ne voit que le diff, jamais le résumé du dev, et un verdict ou un code de sortie absent compte comme un refus. Le ticket et le diff sont coupés pour tenir dans la consigne d’un enfant, limitée à 32 768 caractères. Les filtres `read_only` et `edit_code` sont définis [plus bas](#des-permissions-écrites-pour-chaque-worker).

**Dans ce flux, le code écrit par un worker ne tourne jamais sur l’hôte.** N’importe qui peut rédiger un ticket : son code et ses tests ne tournent donc que dans une VM, où le worker de test ne peut ni modifier le projet ni joindre le web. Cela vaut tant que la VM et ses filtres tiennent, et tant que le principal s’arrête quand la cellule refuse. Lui n’est pas isolé : lors d’un essai sans la dernière phrase de la demande, il a lancé les tests en échec sur l’hôte et fusionné à la main. Trois choses restent sur l’hôte :

- `glab`, parce qu’il détient votre connexion GitLab. Il ne reçoit que le numéro du ticket et le commit.
- `git`, parce qu’une VM capable d’écrire dans `.git` pourrait y poser un hook pour votre prochain commit. `NO_HOOKS` coupe ici les hooks, car un `pre-commit` ou un `pre-push` lance souvent le code du projet. Si les vôtres comptent, faites faire leurs contrôles par le worker de test, et ajoutez `git lfs push` avant `glab mr create` si vous utilisez Git LFS. Votre propre configuration Git s’applique toujours : aucune commande qu’elle désigne (filtre, `textconv`, `core.fsmonitor`) ne doit venir de `src/` ou de `tests/`.
- Les filtres `authorize=`, que le principal écrit.

Des tests qui passent sont un signal, pas une preuve : le dev peut les modifier, et c’est un modèle qui rapporte le code de sortie. Dans GitLab, exigez un pipeline réussi avant la fusion.

> [!NOTE]
> Cette cellule montre ce que l’agent peut écrire ; ce n’est pas une commande intégrée. Pour la lancer, connectez `glab` et faites tourner les enfants dans la [VM Gondolin](#isoler-les-enfants-dans-une-micro-vm-expérimental). Donnez à Octave une clé API pour le modèle de décision : `npm run chat` la lit dans `.env.local`, alors que `npm run chatgpt` ignore les clés API. La VM tourne sous Linux avec Node.js et npm, et lit vos `node_modules` : les paquets avec des binaires macOS (esbuild, par exemple) y échouent, comme les lanceurs de tests qui écrivent dans le projet. Rien ne se rabat sur l’hôte.

### Des portes de décision scriptées

`decide` pose des questions typées sur un état JSON à un modèle de décision, en un seul appel : pas d’agent, pas de transcript, pas de Python supplémentaire. Un `choice` arrive avec ses probabilités et une confiance, un `score` avec une confiance, un `bool` avec une probabilité : une porte n’est qu’un `if`. L’agent fixe le seuil et décide où vont les cas incertains.

```python
import asyncio, json

issues = json.loads((await bash("glab issue list -O json -P 100 2>/dev/null")).output)
gates = await asyncio.gather(*[
    decide(issue["title"], choices=["bug", "feature", "docs"]) for issue in issues
])
# L’agent choisit le seuil.
unsure = [i for i, g in zip(issues, gates) if g.confidence < 0.7]
```

**Cent tickets sont triés en parallèle**, huit appels à la fois au plus. Seuls les tickets `unsure` partent chez un agent qui lit le code. Un appel peut poser plusieurs questions. Par défaut, `decide` interroge JEV (`opencode-go/jev-1.14`) et demande une clé API pour ce modèle. Une connexion ChatGPT ne propose aucun modèle de décision. [Décider sans agent](docs/guide.md#décider-sans-agent)

### Des permissions écrites pour chaque worker

Avec le profil Gondolin, chaque enfant tourne dans une micro-VM. Il voit son dossier, monté dans `/tmp/workspace`, et le web public, rien d’autre de la machine. `authorize=` restreint ces droits pour un worker. Il reçoit une fonction Python que le principal écrit au lancement du worker, pour ce ticket et ce rôle.

```python
def read_only(action):
    if action.type == "http":
        return False
    if action.path.name.startswith(".env"):
        return False
    return action.operation in {"read", "stat", "list"}

def edit_code(action):            # lit comme read_only, écrit src/ et tests/
    if action.type == "http":         # consulte les paquets npm, rien d’autre
        return action.method == "GET" and action.origin == "https://registry.npmjs.org"
    writable = ("/tmp/workspace/src", "/tmp/workspace/tests")
    editable = any(action.path.is_relative_to(folder) for folder in writable)
    if "/.git" in str(action.path).lower():   # la config d’un dépôt imbriqué lance des commandes sur l’hôte
        editable = False
    return read_only(action) or (action.operation == "write" and editable)
```

<picture>
  <source media="(max-width: 600px)" srcset="assets/octave-autorisations-mobile.svg">
  <img src="assets/octave-autorisations.svg" alt="Un relecteur tourne dans une VM Gondolin. Son filtre read_only s’exécute sur l’hôte : lire src/parser.ts et lister tests/ sont autorisés. Écrire src/parser.ts, lire .env et envoyer une requête à GitLab sont refusés.">
</picture>

**Octave copie le filtre au lancement et l’évalue sur l’hôte** pour chaque accès à un fichier et chaque requête HTTP. Seul `True` autorise. Une erreur, un délai dépassé ou toute autre réponse refuse. La connexion GitLab reste sur l’hôte : le principal garde `glab`, le push et la fusion. `edit_code` refuse tout nom en `.git*`, car sur l’hôte `git add` obéit à la configuration d’un dépôt imbriqué dans `src/`, qui peut désigner une commande à lancer.

### Suivre et réorienter le flux

`@observe` enregistre chaque appel comme une étape dans `.harness-state/workflows/<session>/` quand il tourne dans une session Octave qui garde une sauvegarde (chat, page web), dans `.harness-state/workflows/` sinon, avec sa catégorie, son statut et sa durée. Dans la fenêtre Octave (`npm run gui`), le panneau **Workflows** liste ces étapes en direct, y compris celles qui ont levé une erreur ou ont été interrompues.

<picture>
  <source media="(max-width: 600px)" srcset="assets/octave-suivi-mobile.svg">
  <img src="assets/octave-suivi.svg" alt="Les étapes que @observe enregistre pour le flux de l’usine logicielle : l’exploration du bug, deux tours de dev avec Sol et deux revues sont terminés, le troisième tour avec Astra tourne.">
</picture>

**L’agent pilote ses workers depuis son code.** `task.spawn` rend une poignée `h` pendant que le worker tourne. `await task.collect(h)` le lit sans attendre, `await task.steer(h, "…")` le réoriente en cours de tâche et `await task.cancel(h)` l’arrête. `await task.list()` liste chaque worker et son statut, et un worker lancé avec `keep=True` peut reprendre un tour avec `task.follow_up`. Dans la page web, l’agent peut aussi dessiner son propre tableau de bord en direct : un widget s’abonne à `workflows` et à `agents`. Les widgets et leurs gestionnaires reviennent quand la session est reprise.

**Vous gardez la main.** Une correction envoyée pendant le tour (la zone de saisie, dans le terminal comme dans la page web) parvient à l’agent après la cellule en cours. Si cette cellule attend des workers, l’attente s’arrête tout de suite et les workers continuent. Répartissez le flux sur plusieurs cellules et vous pourrez le réorienter entre deux étapes. Dans le terminal, `/agents` suit n’importe quel worker.

## Démarrage

Sur macOS ou Linux, installez Git, Node.js 24 ou plus récent, npm, [uv](https://docs.astral.sh/uv/) et Bash.

```sh
git clone https://github.com/DabiK/octave.git
cd octave
scripts/install.sh
octave
```

`scripts/install.sh` installe les dépendances (`npm ci`), puis écrit la commande `octave` dans `~/.local/bin` (`OCTAVE_BIN_DIR=…` pour un autre dossier). Cette commande fige le chemin de Node et celui du dépôt : elle marche depuis n’importe quel dossier, même là où Node n’est pas dans le PATH (Node installé par nvm, par exemple). Si ce dossier manque au PATH, le script donne la ligne à ajouter. Il ne remplace jamais une autre commande `octave`, comme celle de GNU Octave, ni sans `--force` celle d’une autre copie d’Octave encore présente. Relancez-le après avoir déplacé le dépôt ou changé de Node.

Le script prépare ensuite le reste. Il reconstruit toujours la page, et ne refait les autres éléments que s’ils manquent :

- le moteur de VM de Gondolin, une dépendance facultative que npm peut sauter sans erreur : le script le réinstalle alors ;
- Python (`npm run setup:python`) ;
- la page de l’interface web ;
- la [fenêtre de bureau](docs/app-bureau.md) : Electron (`npm --prefix desktop ci`, puis son binaire), et sous macOS l’app « Octave », avec son nom et son icône dans le Dock ;
- la [micro-VM Gondolin](#isoler-les-enfants-dans-une-micro-vm-expérimental) des sous-agents (`npm run setup:gondolin`) ;
- le Chromium de Playwright, pour les vérifications web et le navigateur des agents (`npm run setup:browser`).

Il finit par un bilan, le même que `octave doctor` : chaque élément y est « Prêt », ou « Manquant » avec la commande à lancer. L’installation échoue si un élément manque. `--sans-gondolin`, `--sans-chromium` et `--sans-bureau` laissent de côté la micro-VM, Chromium ou la fenêtre de bureau. Avec `--sans-bureau`, seule l’interface du terminal est disponible. Ces choix sont retenus pour `octave update` et `octave doctor` ; relancez l’installation sans eux pour les retirer. `--offline` n’écrit que la commande : il refuse ces options et ne change pas les choix retenus. Hors Mac Apple Silicon, installez QEMU vous-même : le bilan donne la commande (Homebrew sur Mac Intel, apt ou dnf sous Linux). Sur une plateforme que Gondolin ne prend pas en charge, la micro-VM n’est qu’un avertissement.

Dans le terminal, tapez `/login openai` à la première connexion et ouvrez le lien avec **Ctrl+O**. Pour travailler dans un autre dépôt, [lancez `octave` depuis ce projet](docs/guide.md#travailler-sur-un-autre-projet).

| Commande | Effet |
| --- | --- |
| `octave` | Terminal, sur la dernière session encore ouverte du dossier, sinon une nouvelle. `/sessions` [liste et ouvre](docs/tui.md#sessions) aussi celles de l’app. Quitter les laisse travailler. |
| `octave --resume [ID]` | Reprend une session, la dernière du dossier par défaut |
| `octave --chat` | Chat dans son propre processus, sans service (comme `npm run chat`) |
| `octave --chat --chatgpt` | Chat avec les seules connexions ChatGPT, sans clé API (comme `npm run chatgpt`) |
| `octave --gui` | [Interface](docs/interface-web.md) dans la [fenêtre Octave](docs/app-bureau.md) ; sa première session travaille dans le dossier courant. |
| `octave move SERVEUR` | Poursuivre une session sur un serveur, [avec son code, sa conversation et ses variables](docs/guide.md#déplacer-une-session-sur-un-serveur) |
| `octave bot` | Agents persistants, avec une mémoire : [les créer, leur parler, les arrêter](docs/bots.md#depuis-le-terminal), ou [leur écrire depuis Telegram](docs/bots.md#écrire-au-bot-depuis-telegram) |
| `octave service` | Sessions restées ouvertes après la fermeture de la fenêtre : [les voir, les arrêter](docs/app-bureau.md#service-darrière-plan), ou les faire [revenir au démarrage d’un serveur](docs/serveur.md) |
| `octave update` | Mise à jour d’Octave |
| `octave doctor` | Bilan : ce qui est prêt et ce qui manque, sans rien installer |
| `octave --help` | Aide ; tout autre argument passe tel quel au moteur (`octave --chat --resume`, `octave --sessions`, `octave "demande"`) |

`octave update` refuse, en disant quoi faire, si le dépôt n’est pas sur `main`, si des fichiers suivis sont modifiés ou si l’avance rapide est impossible. Sinon, il récupère `main` (`git pull --ff-only`), relance `npm ci` et reconstruit la page. Il refait Python si sa recette a changé ou s’il ne répond plus, la fenêtre de bureau si les versions épinglées de `desktop/` ou le code de l’app ont changé, Gondolin si un élément n’est plus prêt, et Chromium si la version de Playwright en attend un autre. Il finit par le même bilan que l’installation et suit les options de saut qu’elle a retenues. `--sans-gondolin`, `--sans-chromium` et `--sans-bureau` en ajoutent pour cette seule mise à jour. Il ne modifie aucun fichier non suivi ou ignoré qui vous appartient, comme `.env.local`. Il ne refait que `node_modules`, `desktop/node_modules`, l’app de `desktop/out`, le `.venv` (en gardant le Python invité de Gondolin) et `gui/dist`, et ne complète que les téléchargements de Gondolin, de Chromium et d’Electron. Fermez Octave avant, car ils sont refaits sous les sessions ouvertes. Les commandes `npm run …` restent disponibles depuis le dépôt.

### Chercher une opération par intention

Discover est facultatif et désactivé par défaut. Lancé dans un terminal, `scripts/install.sh` le propose et garde votre choix quand vous le relancez. Vous pouvez aussi démarrer Ollama en local, puis choisir **Install and enable** au premier démarrage ou dans **Settings → Discover**. Octave télécharge EmbeddingGemma 300M si nécessaire (environ 622 Mo). L’index est fourni avec Octave et les requêtes sont encodées localement. **Disable** retire la fonction et sa consigne des prochaines sessions, y compris les reprises, et conserve le modèle sur disque.

Une fois l’option activée, `print(discover("afficher un formulaire HTML interactif"))` suggère jusqu’à trois opérations avec leur signature, leur aide en anglais et l’indication d’un éventuel `await`. `discover()` liste les familles. Vérifiez les propositions avec `help(obj)`. Une suggestion peut être hors sujet et ne confère aucun droit.

Dans le terminal, utilisez `scripts/install.sh --with-discovery` pour l’activer sans question, ou `npm run setup:discovery` depuis une installation existante. Pour désactiver la fonction, utilisez `npm run disable:discovery`. [Installation et mesures](docs/discovery.md).

### Essayez en deux messages

> **1** · Sans modifier de fichier, classe les fichiers TypeScript suivis par Git par taille décroissante. Garde la liste dans une variable Python nommée `fichiers` et montre-moi les trois premiers.

```python
from pathlib import Path
from subprocess import check_output

chemins = check_output(["git", "ls-files", "-z", "*.ts"]).decode().split("\0")
fichiers = sorted(
    ((Path(p).stat().st_size, p) for p in chemins if p and Path(p).is_file()),
    reverse=True,
)
print(fichiers[:3])
```

Une fois la réponse reçue, tapez `/vars fichiers` pour voir la liste que l’agent a conservée. Puis demandez-lui de la réutiliser.

> **2** · À partir de `fichiers`, quelle part du volume total représentent ces trois fichiers ? Donne-moi le calcul sans relire le dépôt.

```python
top = sum(taille for taille, _ in fichiers[:3])
total = sum(taille for taille, _ in fichiers)
print(f"{top} / {total} = {top / total:.1%}" if total else "Aucune donnée")
```

**La deuxième demande ne nécessite aucune lecture de fichier.** La liste reste dans le REPL. L’agent peut répondre aux questions suivantes à partir du même relevé.

## D’autres exemples en une cellule

Chaque exemple associe une demande à essayer et le code que l’agent peut exécuter.

### Enquêter uniquement si les tests échouent

> Lance les tests. En cas d’échec, examine en parallèle le dernier commit et le comportement documenté. Ne modifie aucun fichier.

```python
async def diagnostiquer():
    test = await bash("npm test")
    if test.exit_code == 0:
        return []
    log = test.output[-2000:]
    code = await task.spawn(
        f"Vérifie le commit HEAD.\n{log}",
        constraints="Lecture seule",
    )
    spec = await task.spawn(
        f"Vérifie la doc.\n{log}",
        constraints="Lecture seule",
    )
    return await task.wait([code, spec])

rapports = await diagnostiquer()
print(rapports)
```

**Si les tests passent, aucun worker ne démarre.** En cas d’échec, les deux workers reçoivent le même extrait du journal. Après un correctif, l’agent peut relancer `await diagnostiquer()` et comparer les nouveaux résultats à `rapports`.

<picture>
  <source media="(max-width: 600px)" srcset="assets/octave-parcours-mobile.svg">
  <img src="assets/octave-parcours.svg" alt="Dans python_repl, l’agent lance les tests. En cas d’échec, il confie le code et les tests à deux agents en parallèle, puis rassemble leurs analyses.">
</picture>

### Trois acheteurs. Une seule place. Peut-on la vendre deux fois ?

> Compare une dernière vérification de disponibilité à une réservation atomique. Essaie tous les ordres d’exécution possibles.

Le [simulateur](tests/examples/last-seat.py) génère **756 756 scénarios** en combinant les cinq étapes d’achat de trois clients. Le parent teste le code initial sur chaque scénario. Les deux forks héritent du même jeu de données `orders` et de la même fonction `evaluate()`.

```python
async with shared("recheck", "atomic") as bilan:
    bilan.recheck = {}
    bilan.atomic = {}

branches = [
    await task.fork(
        f"Publie evaluate('{option}') dans shared('{option}').",
        access={option: "write"},
    )
    for option in ("recheck", "atomic")
]
rapports = await task.wait(branches)
async with shared("recheck", "atomic") as bilan:
    print(bilan.recheck, bilan.atomic)
```

Chaque fork écrit dans son propre espace. Voici la cellule de la branche qui teste la réservation atomique.

```python
compteurs = evaluate("atomic")
async with shared("atomic") as bilan:
    bilan.atomic = compteurs
```

**2 270 268 simulations en quatre appels au REPL.** Python exécute toutes les boucles localement. Le parent compare les compteurs dans `shared` et les 11,35 Mo de données restent hors du contexte du modèle.

<picture>
  <source media="(max-width: 600px)" srcset="assets/octave-contexte-mobile.svg">
  <img src="assets/octave-contexte.svg" alt="Sur 756 756 scénarios simulés, le code initial vend la place plusieurs fois dans 748 440 cas. Une dernière vérification laisse 461 160 cas de survente. La réservation atomique n’en laisse aucun.">
</picture>

Un autre acheteur peut encore prendre la place entre la dernière vérification et la réservation. Quand le code vérifie et réserve en une seule opération atomique, chaque scénario simulé produit exactement un billet.

**Lancez la [démo hors ligne](tests/examples/last-seat.test.ts)** après [installation des dépendances](#démarrage). Elle simule les quatre appels d’outil et lance de vrais processus Python. Aucune clé API requise. Ces résultats décrivent la simulation. Ils ne prédisent ni la fréquence des incidents en production ni le coût des appels API.

```sh
node --test tests/examples/last-seat.test.ts
```

### Continuer à travailler pendant que vous répondez

> Lance les tests et demande-moi à qui s’adressent les notes de version. Si les tests passent, prépare un brouillon pour ce public.

```python
tests = await process.start("npm test")
question = await user.ask(
    "Quel public ?", options=["Utilisateurs", "Développeurs"]
)
public = await question.wait()
resultat = await tests.wait()
if resultat.exit_code == 0:
    brouillon = await task.run(
        f"Rédige les notes de version du dernier commit pour {public}."
    )
    print(brouillon.artifact or brouillon.answer_text or brouillon.error)
else:
    print(resultat.output[-1000:])
```

**Les tests tournent pendant que vous choisissez le public.** En session interactive, l’agent utilise votre réponse dans le même tour. Si les tests échouent, il affiche un extrait de l’erreur et laisse la rédaction de côté.

### Comparer deux correctifs avant de modifier le projet

> Essaie un cache et une lecture en une seule passe pour le même parseur. Montre-moi les deux patchs avant d’en appliquer un.

```python
cache = await task.fork("Ajoute un cache au parseur.", workspace="isolated")
passe = await task.fork("Lis en une seule passe.", workspace="isolated")
rapports = await task.wait([cache, passe])

for branche, rapport in zip([cache, passe], rapports):
    print(rapport.status, rapport.checks)
    print(await task.diff(branche))
```

**Chaque fork modifie sa propre copie du projet Git.** Après examen des différences complètes, l’agent peut, dans le même tour, appliquer le patch choisi avec `await task.merge(passe)` et supprimer l’autre copie avec `await task.discard(cache)`. Si un fichier concerné a changé dans le projet d’origine, Octave refuse la fusion.

## Sous le capot

Octave s’appuie sur la boucle d’agent de Pi. Chaque agent dispose d’un processus Python distinct et peut y combiner les capacités suivantes.

| Besoin | Ce que l’agent peut faire |
| :--- | :--- |
| **Explorer un projet** | Lire les consignes et les skills du dépôt, parcourir les fichiers, filtrer des logs et lancer des commandes Bash en arrière-plan. |
| **Répartir une enquête** | Confier les tests à un worker et l’analyse du code à un autre. Chacun rend son résultat, ses vérifications et les points en suspens. |
| **Comparer des correctifs** | Créer deux forks isolés à partir du même état, examiner leurs différences et appliquer le patch retenu au dossier de travail. |
| **Coordonner une équipe** | Partager un tableau de tâches versionné, réserver un lot et prévenir un autre agent quand une information change. |
| **Vérifier une interface** | Rechercher et lire des pages publiques, piloter Chromium avec [Playwright](docs/guide.md#vérifier-une-interface-web) et examiner une capture avec un modèle compatible. |
| **Demander un second avis** | `advise('question')` consulte le modèle advisor, qui lit toute la session et le projet. Il se choisit avec `/advisor` ou dans les réglages. |
| **Arbitrer un workflow** | Poser des questions typées à un modèle de décision avec `decide` pour trier, orienter ou arrêter un travail sans lancer d’agent. |
| **Isoler un worker** | Faire tourner les enfants dans une micro-VM Gondolin et restreindre chacun avec son propre filtre `authorize=`. |
| **Tracer un workflow** | Utiliser le décorateur `@observe` intégré à `python_repl` pour suivre les étapes en direct dans le panneau Workflows. Voir `help(observe)`. |
| **Reprendre une session** | Retrouver la conversation, les cellules et les variables Python sauvegardées avec `npm run chatgpt -- --resume`. |

### Comprendre une fois, explorer plusieurs pistes

| Pour… | L’agent lance… | Ce que reçoit la branche |
| :--- | :--- | :--- |
| Obtenir un regard indépendant | Un **worker** avec `task.spawn` | Sa mission, la demande d’origine et un Python neuf. |
| Approfondir une piste | Un **fork** avec `task.fork` | La conversation active du parent et une copie des variables et fonctions Python compatibles. |

L’agent choisit les extraits à afficher. Les valeurs des variables restent dans Python tant qu’il ne les expose pas. Le code des cellules, les sorties et les erreurs peuvent apparaître dans le contexte du modèle. Chaque fork travaille sur sa propre copie. Le parent attribue à chaque agent des droits de lecture, d’ajout ou de modification sur les [espaces partagés](.agents/skills/shared-repl/SKILL.md).

**Et le coût du contexte ?** Par défaut, les forks reprennent la conversation et l’identifiant de session du parent. Quand le début des requêtes reste identique, le fournisseur peut réutiliser ce préfixe en cache et facturer ces tokens à tarif réduit. Le gain dépend du fournisseur et de la part réellement servie depuis le cache. Le [bilan de session](docs/tui.md#lire-le-bilan-des-tokens) distingue les tokens lus en cache des autres entrées.

[Primitives Python, délégation et espaces partagés](docs/guide.md#sous-le-capot)

## Dans le terminal

| Pendant le travail | Commande |
| :--- | :--- |
| Suivre un agent et parcourir ses cellules | `/agents` · `/cells` |
| Examiner une variable quand Python est au repos | `/vars nom` |
| Répondre à une question ou préciser la consigne | Écrire puis **Entrée** |
| Vérifier la place, l’usage et les limites du compte | `/context` |
| Relire, fusionner ou jeter les changements d’un worker | `/branches` |
| Aller à une commande, un agent ou une cellule | **Ctrl+G** |
| Afficher l’aide ou interrompre le tour | **F1** · **Ctrl+C** |

`octave` garde ses sessions dans le [service d’arrière-plan](docs/app-bureau.md#service-darrière-plan), partagé avec l’app. Fermer le terminal n’interrompt rien : relancez `octave`, puis `/sessions`. Tout se fait depuis le terminal, [sur un serveur sans écran](docs/serveur.md) compris. Pour lancer un moteur seul et le rejoindre, voir le [moteur détaché](docs/guide.md#moteur-détaché).

`npm run gui` reconstruit l’interface, lance le moteur et ouvre la [fenêtre Octave](docs/app-bureau.md) avec Electron.

![Interface web : une session relue avec son tableau, sa délégation et sa remise, et la liste des sessions avec leurs agents](assets/interface-web/fil.png)

![La même session en thème clair](assets/interface-web/clair.png)

## Modèles et accès

- **Avec ChatGPT**, `npm run chatgpt` utilise la connexion enregistrée par Octave et ignore les clés API. Choisissez le modèle avec `/model` et l’effort de raisonnement avec `/effort`.
- **Avec GitHub Copilot**, lancez `npm run chat`, puis `/login github-copilot` et `/model`. L’usage compte dans vos quotas Copilot. [À savoir avant](docs/interface-web.md#premier-lancement-et-fournisseurs)
- **Avec des modèles locaux**, démarrez [Ollama](https://ollama.com), lancez `npm run chat`, puis `/login ollama` et `/model`. Ni clé ni facturation. Le modèle doit savoir appeler des outils. [Fenêtre de contexte et limites](docs/guide.md#modèles-locaux-avec-ollama)
- **Avec une clé API**, copiez [`.env.example`](.env.example) dans `.env.local`, renseignez la clé (OpenAI, Claude, OpenCode Go, OpenRouter, Gemini, Grok ou Mistral) et sélectionnez le modèle avec `PI_MODEL`. Lancez `npm run chat`. Le modèle par défaut est `opencode-go/deepseek-v4.1-flash`.

[Configurer les fournisseurs et les priorités d’accès](docs/guide.md#modèles-et-accès)

## Isoler les enfants dans une micro-VM (expérimental)

Par défaut, tous les kernels restent locaux. Pour isoler les enfants de `task.spawn`, `task.run` et `task.fork` avec [Gondolin](https://github.com/earendil-works/gondolin), ouvrez **Réglages → Sandbox des sous-agents** dans la page web. `scripts/install.sh` et `octave update` ont déjà préparé Gondolin (moteur de VM, Python Linux invité et image Alpine), sauf avec `--sans-gondolin`.

1. Cliquez sur **Vérifier** pour contrôler les prérequis locaux. Si le Python Linux ou l’image Alpine manque, **Préparer** lance le téléchargement. Vous pouvez suivre les étapes et annuler.
2. Choisissez **VM Gondolin** comme sandbox par défaut pour les prochaines sessions. Le choix reste dans `preferences.json` et s’applique à tous les projets.
3. Cliquez sur **Tester la sandbox**. Octave lance un enfant dans un dossier temporaire vide, exécute une cellule et affiche le temps de démarrage ou la cause de l’échec. Le test utilise le profil par défaut, ou celui de la session si le défaut est local.
4. Ouvrez une nouvelle session. Un moteur déjà lancé garde son profil, même si vous rechargez la page.

Vous pouvez aussi préparer Gondolin depuis le terminal après `npm run setup:python`, avec `npm run setup:gondolin`. La variable `OCTAVE_CHILD_SANDBOX` a priorité sur le choix enregistré au démarrage du moteur ; vide, elle compte comme absente. Comme les autres préférences, le choix enregistré vaut pour le chat et la page web : une demande ponctuelle (`npm start`) ne suit que la variable.

```bash
npm run setup:gondolin
OCTAVE_CHILD_SANDBOX=gondolin npm run chat
```

La préparation télécharge l’image Alpine et un CPython Linux 3.14.2 compatible avec les copies Python du parent. `npm run setup:python` garde ce CPython, et `octave doctor` dit si un élément manque. Sur Mac Apple Silicon, Octave utilise krun. Sur les autres plateformes compatibles avec le SDK 0.14, prévoyez QEMU : le bilan donne la commande à lancer.

- `gondolin` : l’enfant tourne dans une micro-VM avec un **accès complet** à son dossier, monté dans `/tmp/workspace`. Ses écritures touchent immédiatement l’hôte, et il peut envoyer des requêtes HTTP(S) vers des adresses publiques. Il ne voit rien d’autre de la machine. Seul un filtre `authorize=` du principal le restreint. L’ancien nom `gondolin-rw` désigne ce même profil.
- `local` ou absence de tout réglage : comportement habituel. Un échec de la sandbox ne relance pas l’enfant en local.

La VM n’ouvre que HTTP(S), sans TCP arbitraire ni WebSocket. Elle refuse les adresses internes (boucle locale, réseau privé, métadonnées du cloud), donc le moteur local d’Octave, et garde les fichiers temporaires dans la VM. `web.read` et `web.search` y fonctionnent. Le runtime Python d’Octave y est monté à part, en lecture seule. Les enfants ne peuvent pas utiliser `repl.image` pour lire l’hôte. Le `cwd` d’un worker doit rester sous le dossier de départ. Préférez les chemins relatifs : ni les chemins absolus hérités ni les exécutables de l’hôte ne sont transposés. Les outils disponibles dépendent de l’image Linux.

Par défaut, un worker Gondolin lancé par le principal peut déléguer une fois avec `task.spawn` ou `task.run`. Octave lance alors une nouvelle VM avec le même dossier de projet, donc les mêmes fichiers de travail, et des fichiers temporaires séparés. Depuis la VM, omettez `cwd`. Les forks, les workers avec `authorize=` et les agents du deuxième niveau ne peuvent pas déléguer. Utilisez `--max-depth 1` pour réserver la délégation au principal.

**Le principal reste local et de confiance.** Sans filtre, un enfant peut lire les secrets présents dans le dossier, la conversation ou la copie Python, et les envoyer sur le web. Il peut aussi modifier tout ce que contient le dossier, y compris ce que l’hôte exécute ou relit ensuite : scripts, tests, configuration, état de reprise dans `.harness-state`, et, sur le dépôt d’Octave lui-même, son runtime et l’évaluateur de `authorize=`. Pour garder ces fichiers intacts, refusez `write` avec `authorize=`. Ne montez pas de répertoire sensible. Les hooks ne couvrent que les opérations transmises par le système de fichiers virtuel, pas chaque appel système du noyau invité.

### Restreindre un enfant depuis le REPL

Avec le profil `gondolin`, le principal peut ajouter un filtre par enfant, sans changer les permissions des autres. Exemple : autoriser la lecture, les métadonnées et le parcours des dossiers, refuser les noms commençant par `.env`, les modifications et HTTP(S) :

```python
def authorize(action):
    if action.type == "http":
        return False

    if action.type == "filesystem":
        if action.path.name.startswith(".env"):
            return False

        return action.operation in {
            "read",
            "stat",
            "list",
        }

    return False

h = await task.spawn("Analyse le projet", authorize=authorize)
r = await task.wait(h)
```

- Même option pour `task.run` et `task.fork`, y compris `workspace="isolated"`. Sans `authorize`, rien ne change. Si le lanceur ne sait pas appliquer un filtre (notamment `local`), la demande est refusée **avant** de lancer l’enfant. `access=` ne concerne que les espaces Python partagés.
- L’hôte garde le dernier mot : le filtre peut seulement restreindre. Il ne rend inscriptibles ni les montages en lecture seule de la VM ni la copie du parent. Seul `True` permet une opération. Exception, réponse invalide ou arrêt de l’évaluateur : refus. Chaque filtre (`def` ou `async def`) est copié au lancement avec `dill` et exécuté dans un Python dédié, même pendant `task.wait`. Passé 2 secondes pour une décision, attente comprise, l’évaluateur est arrêté et les demandes suivantes sont refusées. Écrivez une fonction de confiance, autonome, rapide et sans effet de bord. Elle s’exécute **sur l’hôte**, pas dans la VM. Ne capturez pas de secrets.
- `action.operation` vaut exactement `"read"`, `"stat"`, `"list"` ou `"write"`. Toute modification (écrire, tronquer, créer, supprimer, renommer, lier, créer ou retirer un dossier, changer les droits), comme toute opération inconnue, arrive sous `"write"` : `action.operation != "write"` suffit à garder le projet intact. La règle de l’hôte, en TypeScript, reçoit toujours le nom brut de l’opération.
- `action.path` est un `PurePosixPath` dans le montage invité, écrit avec les noms enregistrés sur le disque : sur macOS, dont le volume ignore la casse, un accès à `.ENV` arrive sous le nom `.env`. Sur Linux, un dossier insensible à la casse (casefold, vfat, CIFS) n’est pas couvert. Un lien symbolique est contrôlé sous son propre nom ; la source d’un lien physique, que l’hôte peut suivre, sous le nom de sa cible. Le filtre vérifie les deux noms d’un renommage ou d’un lien physique. Pour une requête HTTP(S), le filtre reçoit `action.type == "http"`, `method`, `origin` et `pathname`, pas le corps ni les en-têtes. Voir `help(task.spawn)`.
- Ce filtre ne masque pas les noms dans les listes de dossiers et ne retire rien de la conversation ou de la copie Python d’un fork. Pour protéger un secret, ne l’exposez pas dans le montage ni dans les données transmises.

### Intégration côté hôte

Pour intégrer une autre infrastructure, injectez le [port `KernelLauncher`](src/ports/kernel.ts) dans `AgentSession.start` via `childKernel`. L’adaptateur gère le processus et sa fermeture ; le moteur conserve son protocole JSONL. Exemple de politique TypeScript côté hôte, sans outil supplémentaire pour l’agent :

```ts
import { gondolinKernel } from "./src/infra/gondolin-kernel.ts";

const childKernel = gondolinKernel({
  readonly: true,
  async authorize(agent, action) {
    if (action.type === "http") {
      return agent.kind === "spawn" && action.method === "GET" && action.origin === "https://example.org";
    }
    return true; // la lecture seule est imposée par le montage, indépendamment du hook
  },
});
```

Le [contrat `Authorize`](src/ports/authorize.ts) reçoit les métadonnées de l’opération avant son exécution. Seul `true` autorise ; une exception refuse. Le contrôle par chemin ne remplace pas un montage séparé : liens, alias et caches peuvent modifier ce qu’un fichier désigne.

## Limites

> [!IMPORTANT]
> En mode local, Python et Bash disposent des droits de votre compte. Même dans un fork, la copie des fichiers ne limite pas ces droits. Le principal tourne toujours en local. Travaillez dans un projet de confiance et ne reprenez que vos propres sauvegardes.

Par défaut, l’arbre d’agents accepte dix enfants simultanés (`OCTAVE_MAX_CONCURRENT_CHILDREN`), huit lancements par demande (`OCTAVE_MAX_CHILDREN`) et deux niveaux de délégation. La CLI ne fixe aucun plafond global d’appels au modèle. Les workers et les synthèses consomment aussi du quota.

---

[Guide complet](docs/guide.md) · [Interface du terminal](docs/tui.md) · [Serveur](docs/serveur.md) · [Dépannage](docs/guide.md#dépannage) · [Développement](docs/guide.md#développer-et-explorer) · [Benchmarks](docs/code-benchmark.md)

Octave s’appuie sur Pi et sur le [runtime Python de PrimeIntellect](python/rlm/PROVENANCE.md).

<p align="center">
  <a href="README.md" lang="en">English</a> · <strong>Français</strong>
</p>

<p align="center">
  <img src="assets/octave-logo.png" alt="Octave — agents et orchestration" width="300">
</p>

<h1 align="center">Octave</h1>

<p align="center">
  <strong>Un agent Pi. Un Python persistant. Des tâches déléguées.</strong>
</p>

<p align="center">
  <code>Node.js ≥ 24</code> · <code>Pi 1.10.0</code> · <code>CPython 3.14.2</code>
</p>

<p align="center">
  <a href="#démarrage">Démarrage</a> ·
  <a href="#modèles-et-accès">Modèles et accès</a> ·
  <a href="#dans-le-terminal">Dans le terminal</a> ·
  <a href="#sous-le-capot">Sous le capot</a> ·
  <a href="#limites">Limites</a>
</p>

---

## Un seul outil. L’agent écrit la suite.

**Octave est un harnais agentique à outil unique** (*single-tool harness*). Son seul outil, `python_repl`, donne à l’agent un environnement Python persistant. Il peut y écrire une fonction, l’exécuter et décider quels agents lancer en fonction du résultat.

**Harness as code.** Donnez un objectif à [Octave](#démarrage) en langage naturel. L’agent écrit le déroulement de la tâche en Python. Chaque exemple associe une demande à essayer et le code que l’agent peut exécuter.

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

## Démarrage

Sur macOS ou Linux, installez Node.js 24 ou plus récent, npm, [uv](https://docs.astral.sh/uv/) et Bash.

```sh
git clone https://github.com/DabiK/octave.git
cd octave
npm ci
npm run setup:python
npm run chatgpt
```

Dans le terminal, tapez `/login openai` à la première connexion et ouvrez le lien avec **Ctrl+O**. Pour travailler dans un autre dépôt, [lancez Octave depuis ce projet](docs/guide.md#travailler-sur-un-autre-projet).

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

## Sous le capot

Octave s’appuie sur la boucle d’agent de Pi. Chaque agent dispose d’un processus Python distinct et peut y combiner les capacités suivantes.

| Besoin | Ce que l’agent peut faire |
| :--- | :--- |
| **Explorer un projet** | Lire les consignes et les skills du dépôt, parcourir les fichiers, filtrer des logs et lancer des commandes Bash en arrière-plan. |
| **Répartir une enquête** | Confier les tests à un worker et l’analyse du code à un autre. Chacun rend son résultat, ses vérifications et les points en suspens. |
| **Comparer des correctifs** | Créer deux forks isolés à partir du même état, examiner leurs différences et appliquer le patch retenu au dossier de travail. |
| **Coordonner une équipe** | Partager un tableau de tâches versionné, réserver un lot et prévenir un autre agent quand une information change. |
| **Vérifier une interface** | Rechercher et lire des pages publiques, piloter Chromium avec [Playwright](docs/guide.md#vérifier-une-interface-web) et examiner une capture avec un modèle compatible. |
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
| Répondre à une question ou préciser la consigne | `/answer q1 texte` · `/steer consigne` |
| Vérifier la place disponible dans le contexte | `/compact status` |
| Afficher l’aide ou interrompre le tour | **F1** · **Ctrl+C** |

Lancez le [moteur détaché](docs/guide.md#moteur-détaché) avec `npm run serve` et laissez ce terminal ouvert. Depuis un second terminal, utilisez `node src/cli.ts --attach`. Vous pouvez fermer ce client et le reconnecter sans interrompre le travail.

`npm run gui` lance le moteur et ouvre une interface web locale sur la même session : fil, agents, cellules et questions. [Interface web](docs/interface-web.md).

![Interface web : une session relue avec son tableau, sa délégation et sa remise, et la liste des sessions avec leurs agents](assets/interface-web/fil.png)

![La même session en thème clair](assets/interface-web/clair.png)

## Modèles et accès

- **Avec ChatGPT**, `npm run chatgpt` utilise la connexion enregistrée par Octave et ignore les clés API. Choisissez le modèle avec `/model` et l’effort de raisonnement avec `/effort`.
- **Avec une clé API**, copiez [`.env.example`](.env.example) dans `.env.local`, renseignez la clé et sélectionnez le modèle avec `PI_MODEL`. Lancez `npm run chat`. Le modèle par défaut est `opencode-go/deepseek-v4.1-flash`.

[Configurer les fournisseurs et les priorités d’accès](docs/guide.md#modèles-et-accès)

## Isoler les enfants dans une micro-VM (expérimental)

Par défaut, tous les kernels restent locaux. Pour isoler les enfants de `task.spawn`, `task.run` et `task.fork` avec [Gondolin](https://github.com/earendil-works/gondolin), ouvrez **Réglages → Sandbox des sous-agents** dans la page web.

1. Cliquez sur **Vérifier** pour contrôler les prérequis locaux. Si le Python Linux ou l’image Alpine manque, **Préparer** lance le téléchargement. Vous pouvez suivre les étapes et annuler.
2. Choisissez **VM Gondolin** comme sandbox par défaut pour les prochaines sessions. Le choix reste dans `preferences.json` et s’applique à tous les projets.
3. Cliquez sur **Tester la sandbox**. Octave lance un enfant dans un dossier temporaire vide, exécute une cellule et affiche le temps de démarrage ou la cause de l’échec. Le test utilise le profil par défaut, ou celui de la session si le défaut est local.
4. Ouvrez une nouvelle session. Un moteur déjà lancé garde son profil, même si vous rechargez la page.

Vous pouvez aussi préparer Gondolin depuis le terminal après `npm run setup:python`, avec `npm run setup:gondolin`. La variable `OCTAVE_CHILD_SANDBOX` a priorité sur le choix enregistré au démarrage du moteur ; vide, elle compte comme absente. Comme les autres préférences, le choix enregistré vaut pour le chat et la page web : une demande ponctuelle (`npm start`) ne suit que la variable.

```bash
npm run setup:gondolin
OCTAVE_CHILD_SANDBOX=gondolin npm run chat
```

La préparation télécharge l’image Alpine et un CPython Linux 3.14.2 compatible avec les copies Python du parent. Répétez-la après avoir recréé `.venv`. Sur Mac Apple Silicon, Octave utilise krun. Sur les autres plateformes compatibles avec le SDK 0.14, prévoyez QEMU.

- `gondolin` : l’enfant tourne dans une micro-VM avec un **accès complet** à son dossier, monté dans `/tmp/workspace`. Ses écritures touchent immédiatement l’hôte, et il peut envoyer des requêtes HTTP(S) vers des adresses publiques. Il ne voit rien d’autre de la machine. Seul un filtre `authorize=` du principal le restreint. L’ancien nom `gondolin-rw` désigne ce même profil.
- `local` ou absence de tout réglage : comportement habituel. Un échec de la sandbox ne relance pas l’enfant en local.

La VM n’ouvre que HTTP(S), sans TCP arbitraire ni WebSocket. Elle refuse les adresses internes (boucle locale, réseau privé, métadonnées du cloud), donc le moteur local d’Octave, et garde les fichiers temporaires dans la VM. `web.read` et `web.search` y fonctionnent. Le runtime Python d’Octave y est monté à part, en lecture seule. Les enfants ne peuvent pas déléguer ni utiliser `repl.image` pour lire l’hôte. Le `cwd` d’un worker doit rester sous le dossier de départ. Préférez les chemins relatifs : ni les chemins absolus hérités ni les exécutables de l’hôte ne sont transposés. Les outils disponibles dépendent de l’image Linux.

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
> En mode local, Python et Bash disposent des droits de votre compte. Même dans un fork, la copie des fichiers ne limite pas ces droits. Travaillez dans un projet de confiance et ne reprenez que vos propres sauvegardes.

Par défaut, l’arbre d’agents accepte quatre enfants simultanés, huit lancements par demande et deux niveaux de délégation. La CLI ne fixe aucun plafond global d’appels au modèle. Les workers et les synthèses consomment aussi du quota.

---

[Guide complet](docs/guide.md) · [Interface du terminal](docs/tui.md) · [Dépannage](docs/guide.md#dépannage) · [Développement](docs/guide.md#développer-et-explorer) · [Benchmarks](docs/code-benchmark.md)

Octave s’appuie sur Pi et sur le [runtime Python de PrimeIntellect](python/rlm/PROVENANCE.md).

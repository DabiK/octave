# Exemples

[Présentation](../README.fr.md) · [English](examples.md)

Chaque exemple associe une demande à essayer et le code que l’agent peut exécuter.

## Essayez en deux messages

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

## Une usine logicielle : du ticket à la MR fusionnée

> Emmène le ticket GitLab 123 jusqu’à une MR fusionnée. Arrête-toi s’il n’est pas prêt. Oriente-le selon sa nature. Donne deux tours au dev avec Sol, puis passe à Astra si la revue refuse encore. Lance les tests dans une VM avant de fusionner. Si une étape refuse, arrête-toi et dis-le-moi : ne lance pas le code ici et ne fusionne pas quand même.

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

**Octave copie le filtre au lancement et l’évalue sur l’hôte** pour chaque accès à un fichier et chaque requête HTTP. Seul `True` autorise. Une erreur, un délai dépassé ou toute autre réponse refuse. La connexion GitLab reste sur l’hôte : le principal garde `glab`, le push et la fusion. `edit_code` refuse tout nom en `.git*`, car sur l’hôte `git add` obéit à la configuration d’un dépôt imbriqué dans `src/`, qui peut désigner une commande à lancer.

**Chaque décision de ce flux est du code écrit par l’agent.** Le seuil de préparation, la route de chaque nature de ticket, le modèle de chaque tour et les permissions de chaque worker sont du Python ordinaire. Demandez une autre politique : l’agent réécrit la cellule, sans fichier de configuration à modifier. Le relecteur ne voit que le diff, jamais le résumé du dev, et un verdict ou un code de sortie absent compte comme un refus. Le ticket et le diff sont coupés pour tenir dans la consigne d’un enfant, limitée à 32 768 caractères. Les filtres `read_only` et `edit_code` suivent la cellule.

**Dans ce flux, le code écrit par un worker ne tourne jamais sur l’hôte.** N’importe qui peut rédiger un ticket : son code et ses tests ne tournent donc que dans une VM, où le worker de test ne peut ni modifier le projet ni joindre le web. Cela vaut tant que la VM et ses filtres tiennent, et tant que le principal s’arrête quand la cellule refuse. Lui n’est pas isolé : lors d’un essai sans la dernière phrase de la demande, il a lancé les tests en échec sur l’hôte et fusionné à la main. Trois choses restent sur l’hôte :

- `glab`, parce qu’il détient votre connexion GitLab. Il ne reçoit que le numéro du ticket et le commit.
- `git`, parce qu’une VM capable d’écrire dans `.git` pourrait y poser un hook pour votre prochain commit. `NO_HOOKS` coupe ici les hooks, car un `pre-commit` ou un `pre-push` lance souvent le code du projet. Si les vôtres comptent, faites faire leurs contrôles par le worker de test, et ajoutez `git lfs push` avant `glab mr create` si vous utilisez Git LFS. Votre propre configuration Git s’applique toujours : aucune commande qu’elle désigne (filtre, `textconv`, `core.fsmonitor`) ne doit venir de `src/` ou de `tests/`.
- Les filtres `authorize=`, que le principal écrit.

Des tests qui passent sont un signal, pas une preuve : le dev peut les modifier, et c’est un modèle qui rapporte le code de sortie. Dans GitLab, exigez un pipeline réussi avant la fusion.

> [!NOTE]
> Cette cellule montre ce que l’agent peut écrire ; ce n’est pas une commande intégrée. Pour la lancer, connectez `glab` et faites tourner les enfants dans la [VM Gondolin](sandbox.md). Donnez à Octave une clé API pour le modèle de décision : `npm run chat` la lit dans `.env.local`, alors que `npm run chatgpt` ignore les clés API. La VM tourne sous Linux avec Node.js et npm, et lit vos `node_modules` : les paquets avec des binaires macOS (esbuild, par exemple) y échouent, comme les lanceurs de tests qui écrivent dans le projet. Rien ne se rabat sur l’hôte.

## Trier cent tickets

> Trie les tickets GitLab ouverts entre bugs, fonctionnalités et documentation. Mets de côté ceux dont tu n’es pas sûr.

```python
import asyncio, json

issues = json.loads((await bash("glab issue list -O json -P 100 2>/dev/null")).output)
gates = await asyncio.gather(*[
    decide(issue["title"], choices=["bug", "feature", "docs"]) for issue in issues
])
# L’agent choisit le seuil.
unsure = [i for i, g in zip(issues, gates) if g.confidence < 0.7]
```

**Cent tickets sont triés en parallèle**, huit appels à la fois au plus. Seuls les tickets `unsure` partent chez un agent qui lit le code. Un appel peut poser plusieurs questions. Un `choice` arrive avec ses probabilités et une confiance, un `score` avec une confiance, un `bool` avec une probabilité.

## Enquêter uniquement si les tests échouent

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

## Trois acheteurs. Une seule place. Peut-on la vendre deux fois ?

> Compare une dernière vérification de disponibilité à une réservation atomique. Essaie tous les ordres d’exécution possibles.

Le [simulateur](../tests/examples/last-seat.py) génère **756 756 scénarios** en combinant les cinq étapes d’achat de trois clients. Le parent teste le code initial sur chaque scénario. Les deux forks héritent du même jeu de données `orders` et de la même fonction `evaluate()`.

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

| Code d’achat | Scénarios qui vendent la place plusieurs fois |
| :--- | ---: |
| Initial | 748 440 |
| Dernière vérification | 461 160 |
| Réservation atomique | 0 |

Un autre acheteur peut encore prendre la place entre la dernière vérification et la réservation. Quand le code vérifie et réserve en une seule opération atomique, chaque scénario simulé produit exactement un billet.

**Lancez la [démo hors ligne](../tests/examples/last-seat.test.ts)** après [installation des dépendances](../README.fr.md#démarrage). Elle simule les quatre appels d’outil et lance de vrais processus Python. Aucune clé API requise. Ces résultats décrivent la simulation. Ils ne prédisent ni la fréquence des incidents en production ni le coût des appels API.

```sh
node --test tests/examples/last-seat.test.ts
```

## Continuer à travailler pendant que vous répondez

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

## Comparer deux correctifs avant de modifier le projet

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

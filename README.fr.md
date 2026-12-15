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

**Octave est un harnais agentique à outil unique** (*single-tool harness*). Avec `python_repl`, l’agent dispose d’un environnement Python persistant qu’il peut programmer au fil de la mission. Il y écrit ses propres fonctions, enchaîne les actions et orchestre d’autres agents selon les résultats obtenus.

**Harness as code.** Le résultat d’une action devient l’entrée de la suivante. L’agent peut transformer toute une enquête en fonction Python et la réutiliser dès qu’une donnée change.

### Garder les données en mémoire, choisir ce que le modèle voit

> **« La livraison est offerte dès 50 € avant remise. Pourquoi ces deux clients ont-ils payé des frais ? »**

Dans cet exemple fictif, l’agent charge **10 000 commandes** dans la variable `commandes`. Il applique la règle métier, conserve les exceptions dans `anomalies` et affiche leur nombre. Le modèle reçoit le décompte. Les 10 000 lignes restent dans Python, disponibles pour la suite sans relire le fichier ni remplir la fenêtre de contexte.

<picture>
  <source media="(max-width: 600px)" srcset="assets/octave-contexte-mobile.svg">
  <img src="assets/octave-contexte.svg" alt="L’agent garde 10 000 commandes dans Python et affiche deux anomalies. Deux forks héritent de son contexte, étudient le seuil et les remises, puis publient leurs constats dans shared.">
</picture>

### Comprendre une fois, explorer plusieurs pistes

| Pour… | L’agent lance… | Ce que reçoit la branche |
| :--- | :--- | :--- |
| Obtenir un regard indépendant | Un **worker** avec `task.spawn` | Sa mission, la demande d’origine et un Python neuf. |
| Approfondir une piste | Un **fork** avec `task.fork` | La conversation active du parent et une copie des variables et fonctions Python compatibles. |

Les deux forks connaissent déjà la règle des 50 € et retrouvent la variable `anomalies`. Chaque branche peut tester son hypothèse sans refaire l’analyse ni modifier les variables de l’autre.

Les branches publient leurs observations dans **`shared`**, un espace commun où le parent attribue des droits de lecture, d’ajout ou de modification. Une branche repère un panier à **50 € pile**. L’autre trouve un panier de **55 € ramené à 47 €** par une remise. Le parent peut alors vérifier si le code exige strictement plus de 50 € ou applique le seuil après remise.

**Et le coût du contexte ?** Par défaut, les forks reprennent la conversation et l’identifiant de session du parent. Quand le début des requêtes reste identique, le fournisseur peut réutiliser ce préfixe en cache et facturer ces tokens à tarif réduit. Le gain dépend du fournisseur et de la part réellement servie depuis le cache. Le [bilan de session](docs/tui.md#lire-le-bilan-des-tokens) distingue les tokens lus en cache des autres entrées.

<details>
<summary><strong>Voir le code · Des commandes aux deux pistes</strong></summary>

Le fichier `commandes.json` contient une liste de commandes avec un identifiant `id` et trois montants en centimes, `brut`, `net` et `frais`. Ici, seul le nombre d’anomalies est imprimé.

```python
import json
from pathlib import Path

commandes = json.loads(Path("commandes.json").read_text())
anomalies = [c for c in commandes if c["brut"] >= 5000 and c["frais"] > 0]
print(len(anomalies))
```

Dans la cellule suivante, le parent ouvre deux espaces pour que les branches puissent publier indépendamment. Chacune peut lire les observations de l’autre et ajouter les siennes.

```python
async with shared("seuil", "remises") as bilan:
    bilan.seuil = []
    bilan.remises = []

a = await task.fork(
    "Dans anomalies, relève les paniers à 50 € pile. Ajoute leurs id à shared('seuil').",
    access={"seuil": "append", "remises": "read"},
)
b = await task.fork(
    "Dans anomalies, relève les paniers dont le net passe sous 50 €. Ajoute leurs id à shared('remises').",
    access={"seuil": "read", "remises": "append"},
)
rapports = await task.wait([a, b])

async with shared("seuil", "remises") as bilan:
    print(bilan.seuil, bilan.remises)
```

Par exemple, la première branche peut publier son résultat avec cette cellule.

```python
async with shared("seuil") as bilan:
    bilan.seuil.extend(c["id"] for c in anomalies if c["brut"] == 5000)
```

Les valeurs affectées à des variables ne sont pas automatiquement ajoutées au contexte du modèle. Le code de la cellule, les sorties affichées et les erreurs peuvent y apparaître. Après une [compaction](docs/compaction.md), un fork hérite de la conversation synthétisée. [Fonctionnement des espaces partagés](.agents/skills/shared-repl/SKILL.md)

</details>

<details>
<summary><strong>Voir le code · Lancer deux workers seulement si les tests échouent</strong></summary>

> **« Pourquoi les tests échouent-ils depuis le dernier commit ? »**

L’agent lance les tests. S’ils échouent, son code transmet un extrait du journal à deux agents qui travaillent en parallèle. L’un examine le dernier commit. L’autre vérifie que les tests correspondent à la documentation. Le tout dans une seule cellule Python.

<picture>
  <source media="(max-width: 600px)" srcset="assets/octave-parcours-mobile.svg">
  <img src="assets/octave-parcours.svg" alt="Dans python_repl, l’agent lance les tests. En cas d’échec, il confie le code et les tests à deux agents en parallèle, puis rassemble leurs analyses.">
</picture>

Voici un exemple de code que l’agent peut écrire dans un projet Node.js.

```python
async def diagnostiquer(commande):
    tests = await bash(commande)
    if tests.exit_code == 0:
        return []

    extrait = tests.output[-2000:]
    pistes = [
        "Cherche dans le dernier commit ce qui pourrait expliquer cet échec.",
        "Vérifie si les attentes des tests correspondent au contrat documenté.",
    ]
    agents = [
        await task.spawn(f"{piste}\n{extrait}", constraints="Lecture seule")
        for piste in pistes
    ]
    return await task.wait(agents)

rapports = await diagnostiquer("npm test")
print(rapports)
```

La fonction et les rapports restent disponibles dans le REPL. Après une correction, l’agent peut exécuter `nouveaux = await diagnostiquer("npm test")` et comparer les résultats.

</details>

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

Une fois la réponse reçue, tapez `/vars fichiers` pour voir la liste que l’agent a conservée. Puis demandez-lui de la réutiliser.

> **2** · À partir de `fichiers`, quelle part du volume total représentent ces trois fichiers ? Donne-moi le calcul sans relire le dépôt.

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

<details>
<summary><strong>Exemple · Essayer une modification dans une copie du projet</strong></summary>

Voici les cellules que l’agent peut exécuter pour comparer le résultat à votre version. Le fork hérite de la conversation et des variables copiables. L’option `workspace="isolated"` lui donne aussi une copie temporaire des fichiers du projet Git.

```python
essai = await task.fork(
    "Simplifie la validation des arguments de la CLI et vérifie les cas limites.",
    workspace="isolated",
)
remise = await task.wait(essai)
print(remise.status, remise.checks)
print(await task.diff(essai))
```

Après examen, l’agent peut appliquer le patch avec `await task.merge(essai)` ou supprimer la copie avec `await task.discard(essai)`. Si un fichier concerné a changé entre-temps dans le projet d’origine, Octave refuse la fusion.

[Primitives Python, délégation et espaces partagés](docs/guide.md#sous-le-capot)

</details>

## Dans le terminal

| Pendant le travail | Commande |
| :--- | :--- |
| Suivre un agent et parcourir ses cellules | `/agents` · `/cells` |
| Examiner une variable quand Python est au repos | `/vars nom` |
| Répondre à une question ou préciser la consigne | `/answer q1 texte` · `/steer consigne` |
| Vérifier la place disponible dans le contexte | `/compact status` |
| Afficher l’aide ou interrompre le tour | **F1** · **Ctrl+C** |

Lancez le [moteur détaché](docs/guide.md#moteur-détaché) avec `npm run serve` et laissez ce terminal ouvert. Depuis un second terminal, utilisez `node src/cli.ts --attach`. Vous pouvez fermer ce client et le reconnecter sans interrompre le travail.

## Modèles et accès

- **Avec ChatGPT**, `npm run chatgpt` utilise la connexion enregistrée par Octave et ignore les clés API. Choisissez le modèle avec `/model` et l’effort de raisonnement avec `/effort`.
- **Avec une clé API**, copiez [`.env.example`](.env.example) dans `.env.local`, renseignez la clé et sélectionnez le modèle avec `PI_MODEL`. Lancez `npm run chat`. Le modèle par défaut est `opencode-go/deepseek-v4.1-flash`.

[Configurer les fournisseurs et les priorités d’accès](docs/guide.md#modèles-et-accès)

## Limites

> [!IMPORTANT]
> Python et Bash disposent des droits de votre compte. Même dans un fork, la copie des fichiers ne limite pas ces droits. Travaillez dans un projet de confiance et ne reprenez que vos propres sauvegardes.

Par défaut, l’arbre d’agents accepte quatre enfants simultanés, huit lancements par demande et deux niveaux de délégation. La CLI ne fixe aucun plafond global d’appels au modèle. Les workers et les synthèses consomment aussi du quota.

---

[Guide complet](docs/guide.md) · [Interface du terminal](docs/tui.md) · [Dépannage](docs/guide.md#dépannage) · [Développement](docs/guide.md#développer-et-explorer) · [Benchmarks](docs/code-benchmark.md)

Octave s’appuie sur Pi et sur le [runtime Python de PrimeIntellect](vendor/prime-agent-runtime/PROVENANCE.md).

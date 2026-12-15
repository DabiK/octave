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

**Octave est un harnais d’agents pour le terminal.** Demandez-lui d’explorer un dépôt, de comparer deux correctifs ou de vérifier une interface. L’agent principal garde ses données en Python d’un message à l’autre. Vous pouvez inspecter ses calculs, suivre les agents qu’il lance et réorienter le travail en cours.

<picture>
  <source media="(max-width: 600px)" srcset="assets/octave-parcours-mobile.svg">
  <img src="assets/octave-parcours.svg" alt="L’agent principal utilise python_repl pour travailler directement, déléguer à un worker ou ouvrir un fork avec une copie de son état.">
</picture>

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

Pi dispose d’un seul outil, **`python_repl`**. Chaque agent exécute ses cellules dans son propre processus Python. Il peut y garder une grande quantité de données et n’afficher que les lignes utiles au modèle.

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

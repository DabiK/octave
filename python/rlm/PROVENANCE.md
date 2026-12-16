# Provenance upstream

Source : [PrimeIntellect-ai/prime-agent](https://github.com/PrimeIntellect-ai/prime-agent/tree/ddf4acf1ac65ca34f31fc9f37d490904d463e7f1/prime-agent-runtime).

- Commit : `ddf4acf1ac65ca34f31fc9f37d490904d463e7f1`.
- Copie effectuée le 6 décembre 2026 ; fichiers destinés à être versionnés avec le projet.
- Emplacement : `python/rlm/`, à côté des façades `harness_*` qui l’importent (anciennement `vendor/prime-agent-runtime/src/rlm/`, déplacé le 16 décembre 2026 sans modifier les fichiers).
- Licence MIT et notice de port conservées intégralement dans [`LICENSE`](LICENSE).
- Fichiers source copiés **sans modification**, vérifiés octet par octet contre le checkout source lors de la reprise.
- Empreintes : [`UPSTREAM-SHA256.json`](UPSTREAM-SHA256.json), vérifiables avec `npm run check:runtime-source`.

## Sous-ensemble repris

Depuis `prime-agent-runtime/src/rlm/` :

| Fichier | Motif de la reprise |
|---|---|
| `repl.py`, `repl.md` | Exécution CPython, namespace, protocole, capture, interruptions et arrêt existants |
| `__init__.py` | Initialisation du package Python et enveloppes des demandes hôte |
| `file_guard.py` | Import direct du REPL ; suivi de lectures upstream, sans garantie de protection d’écriture |
| `bash.py` | Import direct du REPL pour le cycle de vie des sous-processus upstream |
| `_winjob.py`, `inbox_lifecycle.py` | Imports requis par `bash.py` |
| `factory.py`, `harness.py` | Imports transitifs de `__init__.py` et du REPL |

Le fichier `factory.py` est volumineux mais nécessaire aux imports inchangés. Sa présence n’implémente pas une orchestration dans notre adaptateur : aucun bootstrap de factory, de délégation ou de sessions enfants n’est raccordé. Les fonctions upstream qui demandent un service hôte reçoivent une erreur. Ne pas considérer les symboles importables du package comme des fonctionnalités validées par cet essai.

Aucun produit Rust, template de machine, module MCP, SDK MCP, CLI `skill`, ni tests upstream complets n’est repris. La surface MCP n’est pas supportée. Le script local `npm run setup:python` installe `dill==0.4.1` pour la copie des variables Python utilisée par `task.fork` et `task.checkpoint`.

## Adaptations et emballage local

**Aucune adaptation du code Python copié.** Nous ne copions pas le `pyproject.toml` upstream : il installerait des dépendances du produit complet, inutiles pour cette boucle. L’environnement `.venv/` isolé contient CPython 3.14.2, sa bibliothèque standard et `dill==0.4.1`. L’hôte définit `PYTHONPATH` vers le dossier `python/` du dépôt, puis lance `python -P -s -m rlm.repl`. Les options empêchent l’ajout implicite du dossier courant et du site utilisateur ; elles ne constituent pas une sandbox.

Le code écrit dans ce dépôt est le driver de processus / JSONL, la traduction en `AgentTool`, la démo scriptée et les tests d’intégration. Pi conserve sa propre boucle d’agent. Aucun moteur d’inférence supplémentaire n’est ajouté. Le module `rlm` ici est celui du runtime upstream, pas le paquet `rlms` des auteurs RLM.

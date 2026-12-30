# Provenance upstream

Source : [PrimeIntellect-ai/prime-agent](https://github.com/PrimeIntellect-ai/prime-agent/tree/ddf4acf1ac65ca34f31fc9f37d490904d463e7f1/prime-agent-runtime).

- Commit : `ddf4acf1ac65ca34f31fc9f37d490904d463e7f1`, sous-dossier `prime-agent-runtime/src/rlm/`.
- Copie effectuée le 6 décembre 2026, vérifiée octet par octet contre le checkout source lors de la reprise.
- Emplacement : `python/rlm/`, à côté des façades `harness_*` qui l’importent (anciennement `vendor/prime-agent-runtime/src/rlm/`, déplacé le 16 décembre 2026).
- Licence MIT et notice de port conservées intégralement dans [`LICENSE`](LICENSE).
- Depuis le 16 décembre 2026, ce code appartient au dépôt : il est élagué et modifié comme le reste. Pour comparer un fichier à l’upstream, partez du commit ci-dessus.

## État des fichiers

| Fichier | État | Rôle |
|---|---|---|
| `bash.py` | Modifié | Cycle de vie des sous-processus lancés par `bash()` et `process()` |
| `_winjob.py`, `inbox_lifecycle.py` | Identiques à l’upstream | Imports requis par `bash.py` |
| `file_guard.py` | Identique à l’upstream | Suivi des lectures, sans garantie de protection d’écriture |
| `repl.py`, `repl.md` | Élagués | Kernel : exécution CPython, namespace, protocole JSONL, capture, interruptions, instantanés `dill` et arrêt |
| `__init__.py` | Élagué | Paquet `rlm` : `host_request`, `emit`, classes `RLM*` et espace de noms `rlm` des anciennes cellules |
| `factory.py`, `harness.py` | Retirés | Orchestration factory et état harness d’upstream, jamais raccordés par l’hôte |

Retiré de `repl.py` et `__init__.py` le 16 décembre 2026 :

- les espaces de noms `rlm.factory` et `rlm.harness`, le type de requête `factory_activity` et le « boot arm » factory, qui consultait `~/.prime/agent/settings.json` à chaque cellule ;
- les exports `McpIntegration`, `McpToolError` et `NotEnabled` (leur module `mcp_base` n’a jamais été repris), la voie `mcp_status` et la fermeture MCP à l’arrêt.

Réécrit dans `repl.py` le 17 décembre 2026 : la copie du namespace se fait nom par nom, en `dill` `recurse=False`, et un objet déjà sauvegardé par un nom précédent est désigné par une référence persistante (format `OCTAVE-KERNEL-SNAPSHOT-V3`, voir `repl.md`). Retirés avec elle : les requêtes de protocole `snapshot`, `restore` et `list_names`, que l’hôte n’envoyait jamais ; la copie finale sur fin de stdin, qui ne visait que la cible de ces requêtes ; le rattachement des fonctions aux globales vivantes (`_revive_with_live_globals`) ; et la lecture des formats V2 et antérieurs. Une copie d’un ancien format est signalée comme non restaurée.

Ajouté dans `repl.py` le 18 décembre 2026 : `detached_context()`, un contexte sans cellule pour un travail qui appartient au kernel (le gestionnaire d'un widget). Ses requêtes hôte portent `detached: true`, et l'hôte ne les lie plus à la cellule qui tourne à leur arrivée.

Modifié dans `bash.py` le 21 décembre 2026 : une interruption reçue entre le départ d'une commande et la suspension de son `await` lève `KeyboardInterrupt` dans l'étape en cours, sans passer par `CancelledError`. Avant, le groupe continuait de tourner. Elle est retenue pendant le lancement, puis la commande est tuée si la tâche qui l'a lancée finit interrompue avant que rien ne l'ait attendue ni utilisée. Un handle gardé sans aucun usage (`h = bash(...)`) est donc tué aussi si `KeyboardInterrupt` termine la tâche qui l'a créé.

Le 22 décembre 2026, `rlm.collect` passe par `harness_wait` pour annuler une attente et acquitter seulement les remises reçues dans la cellule active.

Le 25 décembre 2026, la boucle de `main()` dans `repl.py` reprend aussi après `SystemExit`. Avant, `sys.exit()` dans une cellule, une tâche ou un fil attendu arrêtait le kernel. C'est maintenant une erreur de la cellule.

Le même jour, `main()` pose un gestionnaire SIGHUP et SIGQUIT sans effet, retiré dans un enfant de `os.fork()`. Avant, fermer le terminal ou taper Ctrl+\ tuait le kernel en même temps que l'hôte, et ses commandes restaient orphelines.

Le même jour, `_snapshot_state` essaie d'abord le pickler C sur chaque nom et ne le confie à `dill` que s'il contient autre chose que des données simples, ou un long texte accentué, que le pickler C alourdirait de sa copie UTF-8. Le format ne change pas.

Le 30 décembre 2026, les autres fils de `repl.py` passent par `_post_to_loop` pour confier un travail à la boucle. Avant, une réponse ou la fin de l’entrée reçue juste après la fermeture de la boucle écrivait « Event loop is closed » sur la sortie du kernel, au hasard d’une course à l’arrêt. Le journal gardait cette sortie sans tour.

Les classes `RLM*` gardent leurs noms et leurs champs, `factory_task_busy` compris : les instantanés `dill` des sessions sauvegardées les référencent par chemin de module. Une variable sauvegardée qui contenait un objet factory ou harness ne se relit plus. Elle est signalée parmi les noms perdus, sans bloquer le reste de la reprise. « mcp » reste dans les noms jamais sauvegardés.

Les enveloppes upstream que l’hôte ne sert pas (`create_session`, `rename`, `progress_note`, `end_turn`, `rlm.inbox`, `rlm.session`) restent en place : elles reçoivent une erreur explicite de l’hôte.

## Emballage local

Aucun produit Rust, template de machine, module MCP, SDK MCP, CLI `skill`, ni test upstream complet n’est repris. Nous ne copions pas le `pyproject.toml` upstream : il installerait des dépendances du produit complet, inutiles ici. L’environnement `.venv/` isolé contient CPython 3.14.2, sa bibliothèque standard et `dill==0.4.1`, installé par `npm run setup:python` pour la copie des variables Python utilisée par `task.fork`, `task.checkpoint` et la reprise. L’hôte définit `PYTHONPATH` vers le dossier `python/` du dépôt, puis lance `python -P -s -m rlm.repl`. Les options empêchent l’ajout implicite du dossier courant et du site utilisateur ; elles ne constituent pas une sandbox.

Pi conserve sa propre boucle d’agent. Aucun moteur d’inférence supplémentaire n’est ajouté. Le module `rlm` ici est celui du runtime upstream, pas le paquet `rlms` des auteurs RLM.

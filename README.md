# Harness

Agent de code avec un environnement Python persistant et un outil python_repl.
Cette version fixe le runtime utilisé par la campagne de code du 8 décembre 2026.
Elle inclut les consignes de composition REPL et un mode sans sous-agents.

## Démarrer

Node.js 24 ou supérieur et Python sont nécessaires.

```sh
npm ci
npm run setup:python
npm run chat
```

Configurer OPENCODE_GO_API_KEY dans .env.local pour les appels réels.

```sh
npm --silent start -- --subagents off "demande"
npm run chat -- --subagents off
```

Le mode normal reste le défaut. Le mode solo retire les consignes et façades
de délégation et refuse les appels internes de sous-agents côté hôte. Python,
bash, la remise et la compaction restent disponibles.

## Consignes du dépôt et skills

Au démarrage, Harness compose le prompt avec les consignes de la racine Git
jusqu’au répertoire de travail. Hors dépôt Git, seul le répertoire de travail
constitue une source. À chaque niveau, Pi choisit `AGENTS.override.md` avant
`AGENTS.md` ou `AGENTS.MD`. En cas de conflit, le fichier le plus proche du
répertoire de travail prévaut.

Un skill est déclaré dans un `SKILL.md` avec un nom et une description YAML.
Harness recherche ces fichiers dans `.agents/skills`, `.pi/skills` et
`.codex/skills` à chaque niveau. En cas de nom identique, le niveau le plus
proche l’emporte, puis l’ordre des trois dossiers ci-dessus. Le catalogue
contient jusqu’à 100 entrées avec le nom, une description abrégée et le
chemin absolu. Un skill marqué `disable-model-invocation: true` est masqué.
Le modèle lit le fichier au besoin via `python_repl`. En chat, `/skills`
affiche le catalogue courant et `/new` relance la découverte.

Les workers reçoivent les mêmes ressources que le principal. Un fork hérite
du message système existant. Harness utilise les chargeurs de contexte et de
skills de Pi sans lancer sa découverte de configuration ni ses extensions.
Le chargeur de contexte Pi remonte les répertoires parents. Harness retient
pour le prompt les fichiers du périmètre indiqué ci-dessus.

Les workers des benchmarks locaux, leur préflight et les sondes de fork et
de compaction sélectionnent `resourceDiscovery: "none"` avant toute
découverte de ressources. Les entrées prévues par chaque essai restent
définies dans son protocole.

## Sous-agents : worker vierge ou branche

Avec la profondeur par défaut de 2, un worker peut orchestrer un développeur puis un reviewer via deux `task.run(...)` successifs. Les branches fork restent terminales. Les limites de 8 admissions et 4 enfants actifs sont partagées par tout l’arbre. Utilise `--max-depth 1` pour limiter la délégation aux enfants directs.

Le principal a deux façons de confier un travail :

- `await task.run(objectif)` lance un worker vierge. Il ne voit ni la
  conversation ni les variables du principal. L'objectif doit tout contenir.
  L'appel attend la fin et le nettoyage du worker, puis rend sa remise.
- `await task.fork(objectif)` ouvre une branche. Elle reprend la conversation
  du principal à l'identique, avec une copie de ses variables Python, puis
  reçoit l'objectif comme message suivant. `await task.wait(h)` rend la
  remise de la branche. Ses variables restent dans son propre Python.

`task.run`, `task.wait` et `task.collect` exposent la même `Remise`, un
dictionnaire aux quatre champs `status`, `artifact`, `checks` et
`remaining`, lisibles aussi comme attributs. `r.name`, `r.error`,
`r.answer_text` et `r.duration_ms` donnent les métadonnées de l'enfant.
`await task.finish(r)` transmet les quatre champs pour une remise `done`,
`partial` ou `blocked`. Les autres issues de l'enfant apparaissent sous
les statuts `error`, `cancelled` ou `unstructured`. Un appel invalide
lève une exception.

`await task.collect(h)` lit l'état courant sans attendre, y compris
`running`. Avec une liste de poignées, ou sans argument pour tous les
enfants, `wait` et `collect` renvoient une liste de remises.

`await task.checkpoint('nom')` enregistre un point de reprise ;
`task.fork(objectif, at='nom')` ouvre une branche depuis ce point, ce qui
permet plusieurs branches au préfixe identique.

Limites :

- seul le principal ouvre une branche, et une branche ne délègue pas ;
- indisponible avec la compaction activée et en mode solo ;
- 8 points de reprise par session, mêmes plafonds d'enfants que les workers ;
- les variables que `dill` ne sait pas copier sont signalées à la branche ;
- la branche réutilise la session fournisseur du principal pour profiter de
  son cache (`forkSession: "fresh"` dans `SessionOptions` l'en empêche).

`npm run setup:python` installe `dill==0.4.1` dans `.venv`, seule dépendance
Python ajoutée. La consigne du principal mentionne la branche sans la
recommander.

Mesure exploratoire du 8 décembre 2026, une tâche Ansible, branche et worker
imposés avec la même phrase d'objectif : les deux essais notés de chaque mode
passent 16/16 ; la branche a coûté 0,013 et 0,035 $, le worker 0,055 et
0,057 $ en dépassant le délai de 15 minutes. Laissé libre, l'agent n'a ni
ouvert de branche ni délégué. `tools/fork-check/` contient les scripts de
cette mesure.

Campagne du 9 décembre 2026 sur cinq cas réels (SWE-Bench Pro et cas
maison), un essai par cas et par mode :
[rapport et pistes d'amélioration](docs/research/2026-12-09-fork-cas-reels.md).

## Versions et preuves

- [Contrat du mode solo](docs/research/2026-12-08-subagents-policy.md)
- [Provenance du runtime utilisé par le benchmark](docs/validation/portfolio-runtime-2026-12-08/README.md)
- [Livraison historique Ansible](benchmark-results/codebench-delegation-prompt-comparison-2026-12-08/recap.md)

Le comparateur multi-cas est versionné dans `tools/bench-code/`, ses cas dans
`tools/bench-code/cases/portfolio-2026-12-08/`. Les résultats live et les
archives volumineuses restent dans les dossiers locaux de campagne.

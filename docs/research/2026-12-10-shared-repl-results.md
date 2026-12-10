# Espaces REPL partagés : implémentation et essais

Version initiale réalisée dans `/Users/Dabi/.codex/worktrees/shared-repl-spaces/Harness`, branche `codex/shared-repl-spaces`, avant intégration sur main. Le commit de base `815896765` est une copie de l'état de travail existant au démarrage; les modifications de cette fonctionnalité sont séparées de ce snapshot. L'intégration reprend uniquement le commit fonctionnel `8f04cf4c7`, sur le main `4760833ae`, avec conservation du prompt de délégation conditionnelle. Le snapshot des changements locaux préexistants n'est pas intégré.

## Comportement livré

```python
async with shared('tasks', 'infos') as env:
    env.tasks.append({'title': 'Analyser les requêtes'})
    env.infos['tables'] = ['users', 'courses']
```

Les conteneurs sont des valeurs Python locales dans le bloc. La sortie réussie soumet un changement atomique à l'hôte. Une exception, un refus de droit ou une version périmée ne publie aucun changement du bloc. Les espaces restent vivants entre les tours de la session et entre ses différents runtimes Python.

Le principal initialise les espaces absents et accorde `read`, `append` ou `write` via `task.spawn/fork(..., access=...)`. Sans attribution, l'enfant n'a aucun accès. L'identité utilisée pour les contrôles provient de la connexion hôte du runtime, pas d'un champ Python modifiable. Fin et annulation de l'enfant révoquent ses accès et blocs ouverts.

Le fork conserve sa copie de variables privées; la façade shared et ses alias rejoignent le tableau courant avec l'identité et les droits de l'enfant. Le test d'un ancien checkpoint vérifie cette différence. Les forks restent incapables de déléguer.

Le protocole passe par le pont hôte existant et ne modifie aucun fichier du runtime Python vendored. Le skill est découvert à la demande dans le catalogue, y compris pour un projet cible extérieur. Le mode solo ne reçoit pas les instructions de délégation; les profils sans ressources restent sans catalogue.

## Validation logicielle

Baseline avant modifications : 233 tests, 230 réussites, 3 ignorés, aucun échec. Typage initial vert.

Les tests ajoutés couvrent publications atomiques multiespaces, conflits et nouvelle lecture, idempotence d'une publication récente, droits imbriqués, append de listes et dictionnaires, identité dérivée hôte, révocation, valeurs invalides ou trop volumineuses, rollback d'un bloc, copies locales, alias de fork et refus de délégation leaf. Les scénarios à 2 et 4 Python provoquent délibérément une collision avant de vérifier que chaque contribution est conservée.

Un premier passage complet a détecté une régression réelle du prompt solo et un timeout CLI de 5 secondes sous la charge des tests. La mention de délégation a été retirée des instructions communes; les instructions de partage restent disponibles. Les 31 tests ciblés CLI, solo et session sont ensuite passés. Les logs des tentatives initiales sont conservés dans `/tmp/harness-shared-final-tests.log` et `/tmp/harness-shared-regressions.log` sur cette machine.

Passage complet final : `node --test --test-concurrency=2 tests/*.test.ts` — **241 tests, 238 réussis, 3 ignorés, aucun échec**, en 71,6 s. La concurrence entre fichiers de tests est bornée pour éviter le timeout CLI lié à la charge; les scénarios internes à 2 et 4 Python restent réellement concurrents. Le log final est [conservé avec les preuves](../validation/shared-repl-2026-12-10/tests.log).

`npm run typecheck`, `git diff --check`, la validation du skill et `npm run check:runtime-source` passent. Ce dernier confirme les dix fichiers upstream identiques au manifeste, sans modification vendored. Revue indépendante Standards : un écart documentaire sur le skill embarqué, corrigé. Revue indépendante Spec : aucune lacune fonctionnelle ni contre-exemple identifié; la couverture fork se trouve dans le nouveau fichier d'intégration plutôt que dans le fichier de test prévu initialement.

## Collaboration avec le fournisseur réel

Modèle sélectionné par l'environnement existant : `openai/gpt-6.2-sol`. Un principal LLM lance tous les workers avant de les attendre. Les workers lisent le skill, se répartissent une liste de 16 lots via shared et publient les résultats dans un dictionnaire commun. L'attribution des tâches reste une convention de données; aucune primitive métier de claim/review n'est ajoutée.

| Workers LLM en parallèle, hors principal | Résultat indépendant | Répartition observée | Temps total | Appels modèle |
| --- | --- | --- | --- | --- |
| 2 | 16/16 lots et résultats exacts | 8 + 8 | 44,936 s | 11 |
| 4 | 16/16 lots et résultats exacts | 4 + 4 + 4 + 4 | 50,413 s | 17 |

La vérification indépendante relit le tableau après le retour du principal : nombre de tâches et résultats, état done, count/sum/somme des carrés pour chaque lot, concordance résultat/propriétaire et contribution d'au moins un lot pour chaque worker. Une barrière commune vérifie que tous les workers ont atteint la phase de travail. Tous les workers ont remis un résultat done. Les agents ont déclaré respectivement 3 et 10 conflits récupérés; ces compteurs sont des résultats rapportés par leurs programmes, distincts des vérifications finales de l'état.

Preuves exportées : [2 workers](../validation/shared-repl-2026-12-10/live-2.json), [4 workers](../validation/shared-repl-2026-12-10/live-4.json). Elles comprennent l'état final, les usages fournisseur, les admissions, les publications et les limites du run. Les scripts ne lisent ni n'affichent les valeurs de credentials.

Commande de reproduction, depuis le worktree configuré avec son accès fournisseur :

```sh
node --env-file-if-exists=.env.local tools/shared-repl-check.ts 2
node --env-file-if-exists=.env.local tools/shared-repl-check.ts 4
```

Chaque essai est limité à 24 appels fournisseur, 8 par agent et 240 secondes, sans retry fournisseur. Le script produit un échec si un invariant final est faux. Il ajoute une barrière et 50 ms de travail asynchrone simulé par lot pour exercer le chevauchement. Ces temps ne constituent donc ni un benchmark de performance ni une preuve de gain à 4 agents. Les deux essais ont été exécutés une fois, sans relance masquée.

## Limites de cette première version

- Valeurs structurées JSON, avec entiers exacts sur 53 bits; pas de fonctions ou objets actifs partagés par identité.
- Version par espace : des ajouts indépendants peuvent entrer en conflit. Aucun rejeu automatique du corps Python ou d'un effet extérieur.
- Vue et publication limitées à 1 Mio, 16 espaces par bloc, expiration de 5 minutes. État de session en mémoire, sans reprise durable après redémarrage.
- Les droits contrôlent le tableau. Ils ne créent pas un sandbox système ni un contrôle métier sur des champs tels que owner/state.
- Les observations, statuts et preuves restent des données des agents. Une publication atomique ne garantit pas la vérité d'une conclusion.
- Pas de notification automatique, ordonnanceur, renouvellement automatique de tâches ou protocole de consensus ajouté.

L'intégration sur main est validée séparément dans un checkout propre. Le conflit d'admission des enfants dans session.ts est résolu en conservant la politique de raisonnement du main et les contrôles d'accès shared. Les réglages de modèle et d'authentification encore locaux dans le checkout principal restent hors de ce commit.

Validation du main propre : `node --test --test-concurrency=2 tests/*.test.ts` — **229 tests, 226 réussis, 3 ignorés, aucun échec**, en 113,5 s. Typage, build et vérification des dix fichiers upstream également verts. Ce checkout exclut les autres fonctionnalités encore non commitées du poste de travail, ce qui explique le total différent de 241 tests dans la copie initiale. [Log complet du main](../validation/shared-repl-2026-12-10/tests-main.log).

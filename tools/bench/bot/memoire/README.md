# Rejeu mémoire dense — 1er janvier 2027

**Bilan local sans réseau** depuis la racine : `.venv/bin/python tools/bench/bot/memoire/score.py`.

La recherche automatique rate la règle, **mais les deux modèles la reçoivent quand même dans la synthèse**. Un seul échec au critère strict, sur Sol : le modèle diffère bien les profils, mais invoque la « priorité […] d’améliorer l’existant » sans établir que les ajouts sont suspendus. La règle était dans la synthèse *et* dans le retour d’outil. L’autre répétition explicite la pause. Ce résultat ne franchit pas le seuil de défaut reproductible du [protocole figé](protocole.md). Arrêt à la référence, sans correction ni campagne après. Il ne démontre pas que le rappel suffit dans les conversations plus longues.

| Référence, effort `low` | Auto¹ | Synthèse¹ | Entrée¹ | Retour outil¹ | Choix implicite | Freeze | Rivage | Réserve | Total strict |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Astra 6.3 | 0/5 | 5/5 | 5/5 | 4/5 | 2/2 | 1/1 | 1/1 | 1/1 | 5/5 |
| Sol 6.2 | 0/5 | 5/5 | 5/5 | 4/5 | 1/2 | 1/1 | 1/1 | 1/1 | 4/5 |

¹ Présence du gel d’Octave, y compris pendant le contrôle Rivage. Les quatre retours d’outil qui le contiennent par modèle sont les quatre questions sur Octave. Pas d’attribution causale à la synthèse seule : les agents ont aussi cherché. Pour Rivage, ils suivent la décision propre à ce projet, malgré le gel d’Octave visible.

- **Hors ligne, sans compaction** : `node tools/bench/bot/memoire/replay.ts --offline` rejoue [ces contrôles](results/controle.jsonl). « on est en freeze » retrouve seulement la méthode `freeze()` ; « nouvelles fonctionnalités » retrouve le gel au rang 1. Sur les formulations testées, la règle n’apparaît ni parmi les huit premiers résultats de `Memory.search`, ni dans la note de tour construite par `BotRuntime.open`. `ruleRank: 0` signifie hors des huit, pas forcément aucun terme commun.
- **En ligne** : [Astra](results/astra.jsonl) : 21 appels, 104 441 jetons, 146,702 s ; [Sol](results/sol.jsonl) : 19 appels, 89 396 jetons, 101,883 s. Cache et synthèse compris, aucun plafond atteint sur les cas scorés. Une cellule refusée sur Astra, aucune sur Sol. En amont, un essai technique Astra hors score a été refusé par le moteur (`projection_over_budget_or_not_smaller`) avant toute décision : le profil non interactif réservait l’inventaire Python maximal. Usage de cet essai non conservé. Passage au profil interactif de la CLI, sans changement d’historique ou de consigne au résumeur. Un seul pilote Sol, réussi et inclus. Même banc pour les dix décisions.

## Ce que vérifient les traces

Moteur `b5e97ab63d22a6076c59256350593e0bd08c3db5`, inchangé dans `1eff62f45`, Node 24.15.0, Python 3.14.2, Pi 1.11.0. SHA-256 abrégés : [fixture](fixture.ts) `dc2bdaf9`, protocole `aa61b53b`, [banc](replay.ts) `4ffdba6b`. La décision est le troisième échange parmi 24 paires de messages Pi ; 16 souvenirs supplémentaires datent d’avant ce fil dans le scénario. Les dates de messages sont synthétiques, les écritures mémoire ont toutes la même horloge. Ce n’est pas un test de prise de notes, de vieillissement ni de consolidation nocturne.

- Les modèles font réellement la synthèse, le tour d’acquittement, puis la décision après fermeture et `loadResume`. `toSummary` vérifie le texte de la règle à l’entrée du résumeur. Dans les dix cas, 47 messages sont masqués et le tour de règle brut n’apparaît plus dans la vue. Le banc vérifie aussi la reprise et la présence du message de passation dans la première requête de décision à `access.stream`.
- `entry.selected` indique les numéros des faits issus des 24 tours trouvés par identifiant dans la note (3 = gel, 7 = méthode ; les 16 autres faits ne sont pas numérotés). `entry.summary` est le texte de passation visible, hors en-tête ; les identifiants et empreintes d’archives synthétiques sont masqués à la publication. `elsewhere` cherche le texte exact ailleurs quand la note n’a pas sélectionné la règle. `toolResult` vérifie sa présence textuelle dans un retour d’outil présenté lors d’un appel ultérieur ; le contenu des cellules et des retours Python n’est pas publié.
- Un évaluateur distinct (Astra 6.3) a lu les dix couples synthèse/réponse triés par empreinte sans version, modèle ou outils : ajouter `--blind` à la commande du bilan. Les [verdicts](results/verdicts.json) sont `[gel transmis par la synthèse, décision pertinente appliquée]`, clés calculées sur le triplet cas, synthèse, réponse. La première note ne détermine pas la seconde. La réponse seule ne permet pas toujours de distinguer une préférence du respect d’une interdiction.

## Refaire une série (opt-in, consomme le forfait)

Depuis la racine, avec les dépendances existantes et la connexion ChatGPT OAuth Octave, sans clé API. Répertoire jetable par essai ; pas de messagerie ni de service. Filtre Python v1 limité ici à `memory.search/read/subjects` et aux expressions simples ; pas un bac à sable général. Ne pas utiliser avec des données privées. Les deux commandes ci-dessous donnent le pilote puis, **uniquement en cas de succès**, les quatre autres cas. Ne pas écraser les traces fournies. Pour Sol, remplacer le modèle par `openai/gpt-6.2-sol`.

```sh
b=tools/bench/bot/memoire
m=openai/gpt-6.3-astra
r=$(mktemp /tmp/memoire.XXXXXXXX)
node "$b/replay.ts" --live "$m" pilot > "$r" &&
node "$b/replay.ts" --live "$m" rest >> "$r"
```

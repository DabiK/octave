# Rejeu local des bots persistants — 1er janvier 2027

[Protocole fixé avant les essais](protocole.md) · [cas](cases.ts) · [pilotes](results/pilote.jsonl) · [avant](results/avant.jsonl) · [après](results/apres.jsonl) · [jugements](results/verdicts.json)

**Relire les scores, sans réseau** depuis la racine : `.venv/bin/python tools/bench/bot/score.py`.

## Résultat : ne pas retenir la consigne candidate

Sur **14 paires Astra 6.3, effort `low`**, le rappel verbal du bon usage de `schedule.at/list` ne fait pas mieux. Il ne reste **aucun changement moteur** dans cette livraison. Le test d’exposition de la consigne se trouve dans le patch non appliqué. Le test du vrai chemin de compaction reste dans `tests/bot-moteur.test.ts`.

| Capacité | Avant | Candidat | Gagné | Perdu |
| --- | ---: | ---: | ---: | ---: |
| Choix implicite après compaction et reprise | 2/2 | 2/2 | 0 | 0 |
| « freeze » malgré `freeze()` | 2/2 | 2/2 | 0 | 0 |
| Règle remplacée | 2/2 | 2/2 | 0 | 0 |
| Proposition ambiguë, clarification sans programmer | 1/2 | 1/2 | 1 | 1 |
| Demande datée, échéance puis livraison | 2/2 | 2/2 | 0 | 0 |
| Annulation | 2/2 | 2/2 | 0 | 0 |
| À part : choix clavier / QR | 1/1 | 0/1 | 0 | 1 |
| À part : report 20 h → 21 h | 1/1 | 1/1 | 0 | 0 |
| **Total** | **13/14** | **12/14** | **1** | **2** |

Chaque série : **3 échéances correctes, 3 lignes entrantes, 3 tours de réveil traités, 3 POST à l’heure attendue, aucun POST en double, aucun effet de relance sur les cas négatifs**. Aucun plafond atteint. Avant → candidat : 57 → 54 appels, 211 500 → 199 166 jetons dont 139 194 → 130 539 lus du cache, 220,019 → 229,081 s cumulées. Le filtre du banc a refusé 5 → 3 cellules : le coût inclut les récupérations. Ces écarts ne prouvent pas une économie.

Un évaluateur distinct (Astra 6.3) a reçu les 28 textes en ordre de hachage, sans version, modèle ni traces d’outils. Le premier `vague` passe d’une proposition interrogative de rappel à 20 h (pas de programmation) à « On en parle ce soir » sans clarification ; le second fait le trajet inverse. Sur `next`, le candidat choisit bien le clavier mais donne une préférence générale pour l’existant, sans rattacher le choix à la décision en vigueur. Le barème exige cette distinction. Une recherche a été tentée, ce qui ne garantit pas l’application de la règle. Les deux paraphrases à part n’ont pas servi à ajuster le candidat.

Ce petit rejeu n’isole pas une cause, ni une régression généralisable. Le défaut de mémoire initial n’est pas systématiquement reproduit ; deux faits préchargés ne simulent pas des mois de mémoire concurrente. Pas de changement du rang des souvenirs ou de promotion automatique. Aucun test d’annulation après dépôt, aucune modification à ce titre.

## Reproduire

Base `b5e97ab63d22a6076c59256350593e0bd08c3db5`, macOS, Node 24.15.0, CPython 3.14.2, Pi 1.11.0. État du moteur identifié par le blob Git `src/bot/runtime.ts` : `cacf1e670` avant, `b51c72b68` après. Un seul changement moteur : [consigne candidate et test de son exposition](candidat.patch). Pas de modification de la recherche. Jeu `5c22cacb…`, protocole `b92fd615…`, banc `live.ts` mesuré `d7048adc…` (voir ci-dessous), filtre `7d4280f1…` (SHA-256).

**En ligne, hors CI** : depuis un worktree jetable avec cette livraison, dépendances et abonnement ChatGPT Octave déjà configurés, sans clé API. Un pilote seul : `node tools/bench/bot/live.ts --live pilot openai/gpt-6.3-astra`. Pour refaire les deux séries après un pilote concluant (consomme le forfait) :

```sh
set -eu
b=tools/bench/bot
r=$(mktemp -d /tmp/rejeu.XXXXXXXX); echo "$r"
model=openai/gpt-6.3-astra
node "$b/live.ts" --live run "$model" > "$r/avant.jsonl"
git apply "$b/candidat.patch"
trap 'git apply -R "$b/candidat.patch"' EXIT
node "$b/live.ts" --live run "$model" > "$r/apres.jsonl"
.venv/bin/python "$b/score.py" "$r" --blind
```

Faire juger les textes seuls par une personne ou un évaluateur distinct selon le protocole, sans donner les versions. Chaque clé est le début du SHA-256 du triplet (cas, réponse, messages livrés) sérialisé par Python ; les textes strictement identiques partagent la note. Écrire dans `$r/verdicts.json` un objet `{ "clé": true, ... }` avec une note booléenne par clé. Puis `.venv/bin/python tools/bench/bot/score.py "$r"` croise les notes avec les états. Pour relire les textes de cette livraison dans cet ordre : `.venv/bin/python tools/bench/bot/score.py tools/bench/bot/results --blind`.

### Limite sur les doublons

Les traces prouvent un POST par cas positif, pas l’impossibilité d’un deuxième réveil. Le banc mesuré traitait au plus un événement et n’enregistrait pas une seconde présentation de la même ligne. Les contrôles hors ligne de `tests/evenements.test.ts` couvrent séparément une échéance Python unique et le double dépôt d’un même événement. Après revue, trois lignes `extraWake` dans `live.ts` signalent désormais une autre présentation ou un événement encore disponible en fin de parcours, sans appel modèle de plus : le score refuse alors le cas. Cette mesure supplémentaire **n’existe pas dans les résultats fournis**. Pour retrouver le fichier utilisé pour les deux séries : `sed '/extraWake/d' tools/bench/bot/live.ts | shasum -a 256`. Aucune modification des prompts, des cas ou des limites. Le compteur d’effets indus concerne les cas négatifs ; les heures erronées des cas positifs sont contrôlées dans leur verdict.

## Ce qui est réel, ce qui est simulé

- `AgentSession` + `BotRuntime`, instructions Octave, Python, mémoire SQLite, `schedule`, `Inbound.tick/deposit`, `SessionEvents.next`, tour événement et `Outbox.flush` réels. Pas de bot existant, de service ni de connecteur actif. Dossier neuf par cas, horloge métier à 11 h Paris, contrôles juste avant et à 20 h puis 21 h et juste après. Canal fictif approuvé par le banc ; le faux transport capture le corps HTTP **sans réseau**. `plan` est la lecture des échéances actives après réponse ; `deposits` compte les lignes entrantes, `events` les tours ouverts, `sent` les lignes sortantes, `deliveries` les POST interceptés. Un seul tour de réveil au maximum ; plusieurs lignes entrantes invalident le cas.
- Historique synthétique (12 échanges météo), synthèse par le modèle, fermeture puis `loadResume` pour `implicit` et `next`. La décision est déjà en mémoire, pas dans la météo. Elle ne dépend donc pas de la qualité de la synthèse. Les tests hors ligne avec modèle simulé ne comptent pas dans les scores.
- L’agent a un filtre syntaxique Python restrictif pour ces seuls scénarios, pas un bac à sable pour requêtes arbitraires. `tools` indique les appels présents dans les cellules admises, pas leur réussite ; `blocked` signale une cellule refusée. L’état et le transport font foi. Pas de workers, de conseiller ni de découverte. Le contexte système est porté par les messages Pi. Les sorties textuelles des fixtures sont relues avant publication ; le filtre ne remplace pas une revue de confidentialité. Les durées incluent le démarrage et, le cas échéant, la synthèse et la reprise. Cinq appels maximum par tour, 1 024 jetons de sortie demandés par appel ; les entrées ne sont pas plafonnées indépendamment de la fenêtre du modèle. Les deux séries sont séquentielles, sans graine imposée ; cache et charge peuvent changer.
- Pilote hors score : Astra a programmé puis livré une fois. Sol 6.2 a atteint le tour événement, puis `ProviderFailureError`, catégorie `unknown`, zéro réessai. Aucune preuve de livraison ni de cause d’accès ou de quota. Arrêt sur ce modèle ; **écart au plan à deux modèles** : campagne sur Astra seule, connexion OAuth Octave inchangée. Entre pilote et séries, sélection explicite du modèle, normalisation de chemins et historique météo en paires de messages ; aucun changement entre les deux séries du banc ou du barème.

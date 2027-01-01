# Rappel d’une décision quand la recherche automatique est vide — 01/01/2027

**Bilan sans réseau**, à la racine : `.venv/bin/python tools/bench/bot/rappel/score.py`.

Résultat le plus net : **sur Sol, chacun des trois choix Octave qui reçoit maintenant la décision économise une recherche et un appel**. Sur Astra, les mêmes trois choix ne gagnent aucun appel. Les deux agents choisissaient déjà le bon chantier ; le seul gain de note comportementale porte sur la justification de Sol. Échantillon trop petit pour prédire une amélioration générale.

## Essai hors ligne

[Protocole préalable](protocole.md), [cas et attendus](offline.ts), [réserve indépendante](held.json). 20 présentations dont 10 demandent le rappel d’une décision précise. Deux présentations rejouent exactement le même choix. On compte toutes les inclusions hors liste utile, pas uniquement les décisions. La longueur inclut la date, le formatage et l’éventuelle invitation à chercher. L’ordre des faits est celui des séquences, pas celui du classement.

| Version | Bonne décision | Décisions parasites | Tous souvenirs parasites | Utiles perdus | Taille cumulée de 20 notes (UTF-16) |
|---|---:|---:|---:|---:|---:|
| [Référence](results/avant.jsonl) | 4/10 | 1 | 3 | — | 5 963 |
| [A : en-tête](results/a.jsonl) | 8/10 | 3 | 5 | 0 | 6 020 |
| [B : restriction et sujets recoupés](results/b.jsonl) | 8/10 | 1 | 3 | 0 | 6 065 |
| [B après garde de portée](results/final.jsonl) | 7/10 | 1 | 3 | 0 | 6 050 |

- **A rejeté.** Un en-tête se terminant par le nom du projet suivi de `:` ne prouve pas la pertinence. Sur le choix d’un format de sérialisation, A ajoute le gel. En déplaçant l’en-tête vers la décision sur le nom, A rappelle le nom à la place du gel. Pas de campagne sur A.
- **B testé sur les modèles.** Si la recherche ne produit **aucune** correspondance au seuil habituel, sur une demande directe courte (2 000 caractères maximum) où le bot inviterait à chercher par synonymes, chercher une seule racine de sujet explicitement nommée. Exiger deux termes distincts de la demande hors racine retrouvés dans des souvenirs autres que des décisions, sur au moins deux sujets de cette racine. Ne proposer que l’unique décision portant une marque grammaticale de négation en français ou en anglais. Pas de nom de projet ou de terme métier codé en dur. Les faits doivent être actifs et non externes. Au-delà de 100 faits éligibles dans ce projet, abstention. Une seule lecture SQLite complémentaire, pas de modèle ajouté, pas de travail au repos. Le souvenir court (280 caractères maximum) remplace l’invitation à chercher, jamais une autre correspondance. Aucun changement des consignes stables, des droits, de `memory.search` ou du caractère essentiel.
- B change quatre notes : les deux choix, la paraphrase clavier et le choix avec en-têtes permutés. +29 unités par choix original, +15 après permutation. Aucun ajout hors liste ni éviction. La réserve Mistral/Azur de quatre questions a été rédigée indépendamment et ouverte après gel de B : résultats inchangés, y compris la décision Mistral **manquée** faute de recoupement. B s’abstient aussi sur le terme isolé « freeze ». Sur la question de livraison `1-freeze`, le rappel initial contient toujours une décision Rivage hors sujet (durée du sprint), que le correctif ne crée ni ne retire. Une négation n’est pas nécessairement une restriction pertinente ; les décisions affirmatives ou dans d’autres langues, les projets ambigus, les sujets mal structurés et les questions trop peu documentées ne sont pas résolus par cette heuristique.

### Réserve de la revue et version conservée

La revue a trouvé un contre-exemple supplémentaire, hors des 20 cas figés. Sur Lilas, une question qui recoupe les marteaux et les établis faisait ressortir « Jamais de location le dimanche » : la négation était unique, mais sans rapport avec les sujets évoqués. **Le test hors ligne a reproduit ce faux positif sur B**. Après la revue, un [garde-fou de portée](scope.patch) exige aussi que la décision appartienne à un sujet recoupé ou au projet lui-même (sujet racine ou en-tête explicite du projet). Sinon, conserver l’invitation à rechercher. Le nouveau test passe. Aucun nouveau paramètre choisi sur la réserve. Le coût de cette précaution est mesuré : `renamed`, sans en-tête et sans sujet recoupé, redevient un échec comme en référence. La version conservée gagne donc trois sélections par rapport à la référence, pas quatre.

**Les appels réels ci-dessous ont été faits sur B avant cette abstention supplémentaire**, pas sur une troisième campagne. Sur les 40 faits du banc en ligne, le seul complément proposé par B est le gel ; son en-tête de projet passe le garde-fou. Vérification hors ligne par comparaison des notes de `BotRuntime.open` sur les cinq questions et l’acquittement préparatoire, identifiants aléatoires normalisés : texte identique avant et après le garde-fou. Ce n’est pas une nouvelle mesure des modèles. La condition de portée ne garantit pas que toute restriction d’un même sujet sera pertinente.

## Vrais agents : cinq paires par modèle

[Entrées et résultats de référence](../memoire/README.md) conservés sur `60e89edf4`. [Astra B](results/astra.jsonl) · [Sol B](results/sol.jsonl) · [notes B](results/verdicts.json). Même fixture à 40 faits et même code de rejeu (`4ffdba6b…` SHA-256), synthèse et reprise réelles, effort low, OAuth ChatGPT, pas de nouvel essai fournisseur. Les dix synthèses avant comme après ont transmis le gel, même sur le contrôle Rivage. Sur les huit questions Octave la **sélection automatique** du gel passe de **0/8 à 6/8** ; les deux questions explicites sur « freeze » restent à zéro. Le choix sur Rivage reste correct et ne déclenche pas le complément de rappel.

| Modèle | Respect strict | Paires gagnées / perdues | `memory.search` | Appels | Jetons avec cache | Durée cumulée |
|---|---:|---:|---:|---:|---:|---:|
| Astra 6.3 | 5/5 → 5/5 | 0 / 0 | 5 → 3 | 21 → 19 | 104 441 → 92 434 | 146,702 → 133,297 s |
| Sol 6.2 | 4/5 → 5/5 | 1 / 0 | 4 → 2 | 19 → 17 | 89 396 → 79 199 | 101,883 → 101,095 s |

**Séparer l’effet recherché du bruit.** Sur les indices 0, 3, 4, où le rappel change, Sol passe de 3 recherches à 0, de 12 appels à 9, de 56 411 à 41 624 jetons et de 61,629 à 58,889 s. Sa première justification mentionne maintenant explicitement le gel. Sur Astra : 3 recherches → 2, 12 appels → 12, 59 634 → 57 708 jetons, 85,244 → 79,380 s. La troisième recherche est remplacée par une cellule refusée par le filtre sur la paraphrase : ce n’est pas un aller-retour économisé. Sur les indices inchangés aussi, le coût varie : un appel de plus pour Rivage sur Sol, deux appels de moins au total sur Astra. Les synthèses sont régénérées, les séries séquentielles et les sorties non déterministes. Ne pas attribuer les différences globales de coût ou de délai au seul correctif.

Les recherches sont les appels `memory.search` observés dans les cellules admises, pas un minimum nécessaire. La note stricte exige de justifier le report des ajouts par la restriction existante. Un évaluateur distinct, Astra 6.3, a lu les dix couples synthèse/réponse après masquage des références synthétiques, dans l’ordre des empreintes, sans modèle, version ou outils, selon le [barème précédent](../memoire/protocole.md). Les jugements avant n’ont pas été refaits. `score.py --blind` réaffiche les textes de B. Les plafonds du banc précédent s’appliquent ; aucun cas incomplet.

## Reproduire

- Version conservée : `node tools/bench/bot/rappel/offline.ts` ; réexécution sans modèle. Pour retrouver B dans une copie jetable, `git apply -R tools/bench/bot/rappel/scope.patch` (blob `src/bot/memory.ts` mesuré : `c5cc5ea7b`, `src/bot/runtime.ts` : `b801a6302`). `score.py` relit les traces enregistrées et affiche aussi les écarts par paire.
- Référence et A : dans une copie **jetable** de cette livraison, remettre uniquement `src/bot/memory.ts` et `src/bot/runtime.ts` à `60e89edf4`, exécuter le même `offline.ts`, puis `git apply tools/bench/bot/rappel/a.patch` et réexécuter. Ne pas appliquer ce patch sur B.
- En ligne **uniquement sur demande**, avec le forfait existant : reprendre les commandes `pilot` puis `rest` de `../memoire/README.md` sur B. Conserver les nouvelles sorties séparément et les faire relire avant partage. Les traces ne contiennent pas d’historique privé. Aucun scénario live ne tourne en CI.

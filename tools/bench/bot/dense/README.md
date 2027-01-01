# Rappel en mémoire dense et en messagerie privée — 1er janvier 2027

Recalcul local, sans réseau : `.venv/bin/python tools/bench/bot/dense/score.py`.

**Ce qui change pour la personne : moins d’allers-retours pour la même décision.** Sur les trois questions Octave de chaque modèle, le tour de décision passe de 6 à 4 appels sur Astra et de 6 à 3 sur Sol. Les réponses étaient déjà correctes. Le délai total de Sol augmente malgré la baisse du nombre d’appels ; ce n’est pas une démonstration d’accélération.

## Contrôle déterministe

[Protocole figé](protocole.md) · [données synthétiques](fixture.ts) · [avant](results/avant.jsonl) · [après](results/apres.jsonl). Commande : `node tools/bench/bot/dense/offline.ts`.

- Les huit restrictions étrangères au choix bloquaient le rappel, même en conversation directe. Le moteur calcule maintenant d’abord la portée. Il exige toujours plusieurs termes et plusieurs sujets. Si plusieurs termes correspondent dans un dossier, un mot isolé ailleurs ne suffit plus : par exemple « deux » dans la consigne de longueur recoupe fortuitement le nombre de fournisseurs. Cette collision a fait échouer la première tentative hors ligne ; aucune liste de mots du cas n’est introduite.
- Une seule **décision** doit rester dans cette portée, avant même de vérifier la marque de négation. Un autre fait du même dossier ou de la portée retenue qui partage un terme utile avec la règle provoque aussi l’abstention. Le test Lilas couvre notamment une permission d’achat à la racine du projet qui contredit une interdiction à en-tête projet dans un sous-dossier. Une contradiction sans mots communs peut échapper à ce contrôle et un recoupement anodin peut bloquer une bonne règle. Aucun arbitrage sémantique ni changement de confiance.
- Sur canal, le complément exige un tour reconnu comme celui de la personne, une ligne entrante privée déposée et concordante, une liaison active à la même adresse et une personne associée. Le test passe par `Links.receive`, `Inbound.deposit` et le tour réel du moteur avec modèle simulé. Les contre-épreuves incluent tiers refusé, fausse étiquette, transfert seul ou groupé, mention publique, autre source, contenu modifié, liaison retirée ou non associée, hook, échéance, objectif et session. Seul le complément de rappel est concerné, pas la recherche ordinaire ni les droits.
- Sur 12 cas : **1/4 → 4/4** cibles retrouvées, dont **0/3 → 3/3** pour le gel ; le lien Rivage reste présent. Les 8 abstentions attendues conservent l’invitation à chercher. Aucun ajout hors cible ni perte. Total des notes : 7 292 → 7 379 unités UTF-16 (+29 par changement). Les 20 sorties du [banc précédent](../rappel/results/final.jsonl) sont identiques, longueur comprise. Le maximum de 100 faits internes actifs par projet, le budget de rappel et l’absence de travail au repos ne changent pas.

## Rejeu réel, quatre paires par modèle

Avant : `d3d1e66e6eb58f5f3e8a22d333e3430813907c78`. Après : moteur livré, figé et relu avant le premier appel. Blobs Git `memory.ts` / `runtime.ts` : `43829de46` / `b801a6302` → `e7d393c09` / `319a7e35e`. Même `replay.ts` (`b76b5ddff`), `fixture.ts` (`c98056fd5`), comptes par la voie OAuth Octave uniquement, effort low et limites du protocole. Node 24.15.0. Les 16 essais ont terminé sans atteindre le plafond. Les 24 échanges historiques sont simulés ; les appels, la compaction (47 messages masqués), la fermeture et la reprise sont réels. Les messages privés passent par l’association et la boîte locales. Sur les 12 tours de messagerie, exactement une réponse par tour est restée en file pour l’adresse fictive. Aucun transport réseau de messagerie.

| Modèle | Respect strict | Gains / pertes de réponse | Recherches admises | Cellules refusées | Appels du tour de décision | Tous appels | Jetons avec cache | Durée cumulée |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| [Astra 6.3 avant](results/avant-astra.jsonl) → [après](results/apres-astra.jsonl) | 4/4 → 4/4 | 0 / 0 | 4 → 2 | 0 → 1 | 8 → 6 | 16 → 15 | 80 731 → 74 204 | 114,230 → 109,384 s |
| [Sol 6.2 avant](results/avant-sol.jsonl) → [après](results/apres-sol.jsonl) | 4/4 → 4/4 | 0 / 0 | 3 → 1 | 1 → 0 | 7 → 5 | 16 → 13 | 75 010 → 61 617 | 80,062 → 84,982 s |

La synthèse contient le gel de chaque côté, y compris sur Rivage. Pour les trois questions Octave par modèle, la note automatique le présente maintenant dans 6/6 essais contre 0/6. Avant, les outils le retrouvaient sur les six. Un évaluateur Astra 6.3 distinct a lu les 16 couples synthèse/réponse mélangés par empreinte, sans modèle, version ni outils ([verdicts](results/verdicts.json), `score.py --blind`). Le report du tableau de bord au profit du clavier « sans ajouter de fonctionnalité » est accepté même sans le mot « gel ».

- Sur les **deux messages privés Octave** par modèle, le tour de décision passe de 4 à 3 appels sur Astra et de 4 à 2 sur Sol. Astra recherche encore sur la question des profils. Sur le choix direct les deux modèles économisent un appel de décision.
- Sur les trois cas modifiés, tout compris : Astra 12 → 11 appels et 60 610 → 54 466 jetons ; Sol 13 → 9 appels et 60 886 → 42 364 jetons. La préparation varie aussi : une cellule refusée sur Astra après (choix direct) et sur Sol avant (mobile). `beforeCalls` isole cette phase ; `tools` et les jetons portent sur l’essai entier. Un refus n’est pas une recherche admise.
- Sur le témoin Rivage, Sol fait une recherche et un appel de plus (+5 129 jetons, +3,240 s) malgré la même sélection. Les synthèses sont régénérées. Le choix direct est répété sur canal, la paraphrase était fixée avant les essais mais visible hors ligne. Quatre paires ne suffisent pas à estimer un gain général.

## Nouvelle exécution volontaire uniquement

Depuis la racine de la livraison, en environnement déjà équipé et avec abonnement autorisé, pour **une** version et **un** modèle :

```sh
bench=tools/bench/bot/dense/replay.ts
model=openai/gpt-6.3-astra  # ou openai/gpt-6.2-sol
node "$bench" --live "$model" pilot && node "$bench" --live "$model" rest
```

Le pilote compte dans les quatre cas. Ne pas relancer en cas d’erreur fournisseur. Pour la référence, dans une **copie jetable** de la livraison, remettre uniquement `src/bot/memory.ts` et `src/bot/runtime.ts` à `d3d1e66e6` et vérifier les blobs ci-dessus. Conserver toute nouvelle sortie à part ; masquer les références d’archive et vérifier les textes avant partage. Les résultats publiés ont été ainsi anonymisés avant notation. Aucune invocation live en CI.

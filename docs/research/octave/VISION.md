# Octave · Vision produit

**Cap approuvé le 11 décembre 2026** · [Protocole permanent](BENCHMARK.md) · [Journal et décisions](JOURNAL.md)

> Permettre à un modèle frontier de résoudre des problèmes dont la complexité dépasse largement ce qu’il peut maintenir dans sa propre fenêtre de contexte, grâce au travail qu’il construit et capitalise pendant son exécution.

## La thèse à mettre à l’épreuve

Au cours d’une mission, l’agent devrait devenir plus capable de résoudre la suite du problème. Après six heures d’un projet de huit heures, il devrait disposer d’une représentation exploitable du dépôt, de fonctions et d’outils de diagnostic qu’il a construits, d’hypothèses confirmées ou écartées, de tests et de résultats vérifiables. Un collaborateur devrait pouvoir les reprendre. La valeur de cet environnement se vérifie quand une spécification change, qu’une interruption survient ou qu’un autre agent prend le relais.

Cette thèse peut échouer. Si le coût d’entretien dépasse le travail évité, si les acquis induisent des erreurs périmées, ou si un simple script et les fichiers du projet font aussi bien à moindre complexité, Octave doit privilégier la solution la plus simple. Une longue mission peut devenir plus difficile au fil du temps. Comparons donc le même jalon avec et sans accès à certains acquis, en contrôlant la difficulté de la suite.

## Mesure directrice

**Quelle proportion des missions complexes commencées Octave résout-il intégralement, sans intervention humaine, dans un budget fixé à l’avance ?** Le modèle, l’effort, les droits et l’environnement sont appariés. Un vérificateur indépendant décide de la réussite. Le coût et le délai des échecs restent dans les comptes. Les essais exploratoires servent à formuler des hypothèses. Les promotions reposent sur une validation distincte.

| Ambition proposée pour V1 face à la référence | Cible à calibrer après la première référence |
|---|---:|
| Missions longues intégralement résolues | +20 % relatifs |
| Coût total par mission réussie | −30 % |
| Temps total par mission réussie | −25 % |
| Interventions humaines par mission tentée | −50 % |
| Régressions fonctionnelles | aucune augmentation |

Ces ordres de grandeur sont des objectifs de recherche. Les taux de départ, les marges pertinentes et les incertitudes restent à établir. Pour un succès déjà à 100 % ou un nombre d’interventions nul, publier les niveaux absolus et introduire de nouvelles tâches dans une version ultérieure du banc. Aucun objectif impossible ne sera présenté comme atteint.

## Cinq dimensions

| Dimension | Question de décision | Observation principale |
|---|---|---|
| Résolution | Le modèle achève-t-il davantage de travail vérifié ? | Succès intégral indépendant selon le budget |
| Capitalisation | Le travail passé aide-t-il au même jalon futur ? | Coût marginal apparié, coût initial, point de rentabilité |
| Endurance | L’agent garde-t-il sa capacité après interruption ou compaction ? | Perte de qualité et délai de reprise face à la continuité |
| Coopération | Une équipe dépasse-t-elle le meilleur agent seul ? | Temps critique à qualité égale, coût et erreurs héritées |
| Autonomie | La mission aboutit-elle sans aide ? | Succès sans intervention, reprises manuelles et abandons |

Une innovation a besoin d’un effet mesurable sur au moins une dimension et d’un contrôle des quatre autres. La fréquence d’usage d’une primitive aide au diagnostic. Elle ne constitue pas un objectif produit.

## Architecture envisagée

Le modèle frontier garde la responsabilité du raisonnement et des décisions. Quatre couches peuvent lui permettre de construire son propre environnement de travail.

1. **Espace de travail.** REPL vivant, variables, fonctions et outils construits pour le problème.
2. **État de la mission.** Résultats, origine, validité, hypothèses et preuves exécutables.
3. **Coopération.** Délégation, fork, partage d’état et intégration des contributions.
4. **Persistance.** Points de reprise, restauration, portabilité et réemploi entre sessions.

Ces frontières restent révisables. La planification imposée, la mémoire sémantique et l’orchestration automatique demandent chacune une preuve de valeur supérieure à une primitive plus simple. La visibilité d’un nom, la présence d’un objet et la validité d’un résultat sont trois propriétés distinctes.

## Parcours de recherche

Les conditions ci-dessous orientent les décisions futures. Les seuils de chaque essai sont consignés avant son lancement. Un échec conduit à simplifier la proposition ou à revoir la mesure, en conservant les résultats négatifs.

| Phase | Passage à la suite | Quand arrêter ou revenir en arrière |
|---|---|---|
| 0 · Mesurabilité | Missions et oracles versionnés, trois références internes reproductibles, essais interrompus comptabilisés et coûts rapprochés | Bloquer le classement si l’oracle accepte un défaut critique connu, si les environnements divergent ou si les consommations manquent |
| 1 · Agent individuel | Gain net reproduit sur au moins deux familles face au témoin simple, script inclus, sans dégradation de qualité | Supprimer le mécanisme supplémentaire si le script rejoint ses résultats à coût moindre ou si la préparation ne s’amortit pas |
| 2 · Endurance | Gain maintenu après plusieurs compactions et une interruption, sur des problèmes nouveaux | Revenir à la reprise la plus fiable si l’état périmé crée une régression critique ou si sa restauration coûte plus que la reconstruction |
| 3 · Intelligence collective | Une équipe domine le meilleur agent seul sur des tâches séparables, en comptant tous les appels et la fusion | Garder la délégation facultative quand l’avantage disparaît à budget égal ou que des erreurs héritées persistent |
| 4 · Capitalisation durable | Réemploi utile sur d’autres sessions et missions, coût de vérification et d’invalidation inclus | Renoncer à la persistance générale si un artefact local vérifié suffit ou si les acquis obsolètes nuisent à la qualité |
| 5 · Validation externe | Résultats reproduits sur réserve face à des références pertinentes et autorisées | Restreindre la conclusion au périmètre comparable lorsque modèle, accès, droits ou budgets divergent |

## Décision de décembre 2026

Le [journal H1 à H5](JOURNAL.md) distingue les capacités démontrées du gain produit. Le prochain essai proposé porte sur la validité des résultats après une modification partielle des données. Comparer un script réexécutable, le REPL ordinaire et le même REPL avec des vérifications écrites par l’agent. Compter la préparation, les recalculs et les erreurs dues aux données périmées. La comparaison directe avec Codex CLI reste à établir sur des missions longues inédites.

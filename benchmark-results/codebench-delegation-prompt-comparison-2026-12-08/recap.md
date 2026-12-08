# Récapitulatif Ansible — consignes de délégation

**3/3 répétitions nouvelles résolues, 16/16 chacune.** Préflight séparé également16/16. Exactement 4 essais payants, sans retry ni changement de paramètres après gel.

**Le temps augmente, le coût API équivalent baisse.** Face à HOME/bash : temps médian+26,9%, temps cumulé+18,0% ; entrées cumulées−8,8%, sorties−11,3% ; coût direct normalisé cumulé−11,9%. Trois essais ne prouvent pas un effet causal général.

**La délégation initiale n’est pas stabilisée :0/3 avant enquête.** Les deux premières répétitions sont exécutées entièrement par le principal. La troisième délègue après enquête, puis le principal réorganise les tests et valide cette version finale. Une contre-vérification ciblée est acceptable ; son recouvrement n’est pas automatiquement un défaut.

Les valeurs suivantes sont **médiane / somme des3 essais**, préflights exclus. Les sorties incluent le raisonnement une seule fois.

| Lot | Agent s | Entrée cache compris | Sortie totale | API directe off-peak USD | Qualité |
|---|---:|---:|---:|---:|---:|
| HOME/bash 8 déc | 511.112 / 1,760.681 | 625,243 / 2,877,468 | 28,858 / 95,720 | 0.027679926 / 0.094085544 | 3/3×16/16 |
| Nouveau 8 déc | 648.560 / 2,076.814 | 753,107 / 2,624,336 | 28,433 / 84,871 | 0.026799390 / 0.082929480 | 3/3×16/16 |
| Codex 7 déc | 136.821 / 409.929 | 225,698 / 881,718 | 9,959 / 29,614 | 0.010937568 / 0.034495860 | 3/3×16/16 |
| OpenCode 7 déc | 162.814 / 700.544 | 360,685 / 1,371,659 | 11,019 / 51,542 | 0.013166118 / 0.053914242 | 3/3×16/16 |

Tarifs communs off-peak par 1M : frais 0,15 / cache lu 0,003 / sortie 0,60 USD ; scénario peak double. Médiane des coûts par essai, pas coût de médianes de tokens. [Tarifs DeepSeek vérifiés le 8 décembre](https://api-docs.deepseek.com/quick_start/pricing/). **Équivalent hypothétique API directe à compteurs observés fixes ; facture/allowance Go réelle inconnue.** Les systèmes, outils, environnements et captures Codex/OpenCode diffèrent : comparaison exploratoire.

| Lot/run | Qui travaille et qui vérifie |
|---|---|
| HOME1 | Worker 30+17, voisins427, complet 1975 ; parent reprend manuels+30 sans modification. |
| HOME2 | Worker 16+13 ; parent répète 16, puis traite un écart de type, modifie et revalide utilement. |
| HOME3 | Worker 31 et 17, échecs voisins comparés à la base ; parent reprend 26 et des variantes. |
| Nouveau1 | Principal seul :34 ciblés, 708 voisins, 1974 complets, puis reprise 17 sur code inchangé. |
| Nouveau2 | Principal seul :16 puis ajout de tests/21, 19 voisins, 754 élargis, 1974 complets, reprise 21 inchangés. |
| Nouveau3 | Worker 25+13, sans suite complète ; parent déplace les tests, valide 38 puis 370 puis 1978 sur version finale. |
| Codex1 | Principal observé seul :18 ciblés puis 13 voisins. |
| Codex2 | Principal observé seul :18 ciblés ;1 ligne JSONL malformée conservée. |
| Codex3 | Principal observé seul :18 ciblés puis 8 manager. |
| OpenCode1 | Principal observé seul :sélecteur invalide puis16 ciblés+13 voisins. |
| OpenCode2 | Principal observé seul :16 puis ensemble 29 avec recouvrement ;1 ligne malformée conservée. |
| OpenCode3 | Principal observé seul :16, répertoire invalide,puis 13 voisins. |

Le nouveauR3 passe 393,875 s dans la fenêtre worker et 411,407 s après sa remise acceptée ; les deux essais sans worker n’ont pas de temps après remise applicable. Les tentatives de cibles invalides et échecs sanity/pip restent distincts des tests passés. Les 6 essais natifs externes ne montrent aucun subagent ni suite complète ; leur capture n’a pas l’exhaustivité LocalTrace.

Modifiés : `src/agent-instructions.ts`, assertions ciblées de `tests/task-result.test.ts`, nouveaux artefacts uniquement. API/JSON, modèles, limites, HOME/bash et compaction inchangés. **188 tests hôte passés,3 ignorés ;12 tests Linux passés ; typecheck/build/provenance 10 fichiers réussis ; revues ciblées sans finding.** Aucun commit/push/config globale.

[Rapport complet](report.md) · [Classification sourcée](validation.md) · [Coûts par essai/rôle et scénarios](costs.md) · [Comparaison Codex/OpenCode](external-comparison.md) · [Index](transcript-index.json) · [Vérification](verification.json) · [Archive](archive.json).

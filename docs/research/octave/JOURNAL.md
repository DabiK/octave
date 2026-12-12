# Journal de recherche du 12 décembre 2026

[Vision](VISION.md) · [Évaluation](BENCHMARK.md) · [Compaction stable](../../compaction.md)

La campagne est close. Les essais utilisent Sol et Astra 6.2 en effort maximal sur l’abonnement ChatGPT d’Octave. Les données ci-dessous sont agrégées. Les journaux, archives, requêtes fournisseur et sauvegardes des sessions privées restent hors du dépôt.

## Tableau de progression

| Hypothèse et comparaison | Observations | Décision |
|---|---|---|
| H1 · Un inventaire détaillé réduirait la génération après synthèse de 15 % sur chaque modèle face aux noms seuls. | Sur les six sessions F2, 42 étapes sur 42. Affichage automatique, −25,92 % sur Sol et −0,64 % sur Astra. À la demande, −18,37 % et +6,91 %. | Garder les noms seuls. |
| H2 · Octave minimal gagnerait deux missions sur dix ou réduirait la sortie des suites de 15 % face à Pi. | Pi 8/9, minimal et stable 9/9. Sur quatre familles à réussite égale, le minimal génère 5,4 % de plus. Le dernier bloc Astra n’a pas été lancé. | La décision sur dix blocs reste ouverte. |
| H3 · Reporter les synthèses prématurées ferait gagner 15 % de temps sur les tours 4 à 7 et 10 % au total sur chaque modèle. | Deux expirations évitées. Sol gagne 19,04 % puis 11,92 %. Astra gagne 2,59 % puis 16,10 %. Sur Astra, 178 des 199 secondes d’écart précèdent le traitement. | Retenir le diagnostic. La règle expérimentale de report reste hors de la version stable. |
| H4 · Un registre de références vivantes faciliterait la réutilisation après compaction. | Stocks, comparaison Sol incomplète et +21,01 % de sortie sur les suites Astra. CI, +25,34 % après passation sur Sol et −14,903 % sur Astra. Sur la mission complète, +1,21 % et +38,61 %. | Les deux variantes Astra reprennent des simulations par nom. Le gain de 15 % avec au plus 5 % de surcoût total manque sur la CI. Écarter le registre. |
| H5 · L’héritage sélectif allégerait la transmission au worker à qualité égale. | 8/8 missions réussies. Entrées cumulées des enfants de 36 758 à 8 636 jetons, soit −76,5 % bruts et −18,9 % hors cache lu. Coût estimé du second tour de +123,7 % sur Sol et −29,1 % sur Astra. Sur Astra le délai augmente de 16,3 %, au-delà des 10 % tolérés. | Conserver le fork intégral et son préfixe commun. Le fork imposé ne renseigne pas sur son adoption spontanée. |

## Incidents et portée

Les six tentatives de code du premier lot F ont échoué. Le courtier du banc propageait l’expiration d’une synthèse à toute la mission. La relance F2, comptabilisée séparément, a repris après les dix expirations. Une synthèse supplémentaire a été refusée. Les onze tentatives non publiées représentent 1 952 secondes sur 8 227. La version stable reprend le principe d’annulation par requête dans son propre banc et son moteur. Le montage Docker expérimental reste sur sa branche.

Pour H2, le rapport évolutif avec Sol a donné sept étapes validées en 21 appels sur Octave stable et en 22 sur le minimal. Pi Core 1.8.0 a validé cinq étapes avant le plafond de 30 appels. Sur les cinq étapes communes, Octave stable a généré 33 311 jetons en 15 appels et Pi 28 228 en 29 appels. Les outils et les instructions varient ensemble. Le rôle du seul REPL reste incertain. Le [face-à-face historique avec Codex](../../validation/team-cooperation-paired-2026-12-11.md) portait sur une seule mission répétée. La version livrée n’a pas été comparée à Codex.

| Lot | Missions résolues | Étapes | Appels | Usages absents |
|---|---:|---:|---:|---:|
| F2 | 6/6 | 42/42 | 158 | 10 |
| Références | 26/27 | 85/87 | 289 | 0 |
| Compaction | 4/4 | 28/28 | 100 | 2 |
| Mémoire, stocks et CI | 8/8 | 32/32 | 78 | 0 |
| Fork | 8/8 | 16/16 | 32 | 0 |
| Total administratif | 52/53 | 203/205 | 657 | 12 |

L’équivalent catalogue des usages connus atteint 29,02 dollars. Aucune facturation API supplémentaire. Les 388 appels du lot F antérieur restent séparés. Les tâches et les plafonds diffèrent selon les pilotes. Le total ne mesure donc pas un taux de réussite produit. Aucune nouveauté n’a démontré un gain reproductible sur les deux modèles selon les critères retenus.

Versions de travail locales pour retrouver les essais dans les archives de recherche du projet, indépendamment de la livraison stable. Le moteur de référence était `56b7f9a17`, les corrections F2 `2ed044f48`, le protocole H2 `5e8d2704d`, la démonstration intégrée `032ad36e8` et le bilan `1694e5206`. Les branches expérimentales ne sont pas nécessaires pour installer Octave.

# Coût par tâche acceptée avec Astra 6.3 et JEV

## Deux avis réellement donnés par Astra

Sur les deux corrections courtes, le worker rend un résultat conforme et Astra enregistre `accepted` dans la cellule de clôture. **Le deuxième choix utilise bien le premier avis.** La probabilité de réussite estimée de Terra monte de 69,9 % à 77,4 %. Le coût estimé par succès passe de 0,04470 à 0,01628 USD, sous l’effet combiné de la première dépense mesurée et de l’avis. Ces estimations concernent le worker et JEV. Les dépenses réelles du parent sont présentées séparément.

| Mission | Avis antérieurs | Worker USD | Astra USD | Total avec JEV USD | Durée totale | Avis |
|---|---:|---:|---:|---:|---:|---|
| Quicksort | 0 | 0,01750 | 0,03108 | 0,04861 | 55,8 s | accepté |
| Invoice | 1 | 0,01643 | 0,03050 | 0,04696 | 57,0 s | accepté |

Le coût total par mission acceptée s’élève à 0,04778 USD. Les deux appels au parent pour relire et conclure représentent 64,4 % de la dépense totale du banc court. Il serait trompeur d’attribuer toute cette dépense à la notation seule. En fonctionnement normal, le parent peut noter dans une cellule qu'il allait déjà exécuter. La campagne ne mesure pas le surcoût marginal de cette instruction.

### Sensibilité du choix au feedback

En rejouant hors ligne le choix d’Invoice à partir du [catalogue et du coût observé sur Quicksort](routage-adaptatif-court.jsonl), on peut faire varier uniquement le verdict du parent. Le rejeu utilise les percentiles arrondis du fichier et une observation récente de poids 1. Aucune des lignes simulées ne constitue une évaluation réelle de M4.

| Avis sur Quicksort | Terra, USD par succès | MiniMax M4, USD par succès | Premier |
|---|---:|---:|---|
| Accepté, constaté | 0,01628 | 0,01873 | Terra |
| Sans avis, simulé | 0,01804 | 0,01873 | Terra |
| À reprendre ou rejeté, simulé | 0,02405 | 0,01873 | MiniMax M4 |

Les cinq missions réelles ont toutes retenu Terra. Un changement de modèle est démontré par ce rejeu et les tests hors ligne. Une amélioration de la qualité ou du prix grâce à ce changement reste à mesurer. Pondérer différemment les tâches simples et les tâches multi-fichiers serait particulièrement utile car les cinq missions ont reçu la même compétence.

## Trois missions multi-fichiers

Les trois livrables réussissent leurs vérifications indépendantes. **Aucun worker ne remet un résultat dans les 360 secondes.** Le coût observé par livrable conforme s’élève à 0,14428 USD. Le coût par remise acceptée demeure indéterminé avec zéro acceptation. Les coûts interrompus peuvent être incomplets.

| Mission | Vérification | Remise | Worker USD | Astra USD | Total avec JEV USD | Durée totale |
|---|---:|---|---:|---:|---:|---:|
| Fieldlog | 8/8 | délai dépassé | 0,10301 | 0,03180 | 0,13485 | 366,4 s |
| Parcelquote | 4/4 | délai dépassé | 0,11867 | 0,03354 | 0,15226 | 364,7 s |
| Revue de régression | 8/8 et référence verte | délai dépassé | 0,11179 | 0,03390 | 0,14573 | 369,7 s |
| Ensemble | 3 livrables conformes | 0/3 | 0,33347 | 0,09924 | 0,43284 | 1 100,8 s |

JEV a classé chaque mission en `coding`, y compris la rédaction d’une suite de tests de régression. Ses trois décisions totalisent 0,00013 USD et les trois sélections 1,308 s. Le classement a retenu GPT-6.1 Terra chaque fois. Le tarif de référence de MiniMax M4 est inférieur (0,0063 contre 0,009 USD). À froid, les indicateurs de programmation et d’efficacité d’outillage favorisent Terra. Le coût estimé par tentative, environ 0,031 USD, sous-estime ici la dépense du worker d’un facteur supérieur à trois.

À expiration, le banc annule explicitement le travail. L'historique ignore ces interruptions, aucun verdict n'est attribué rétroactivement aux fichiers. Un modèle qui dépasse régulièrement un délai externe peut donc garder son rang. Le coût des trois appels d’évaluation d’Astra représente environ 23 % du total. Ce banc demande une évaluation même après l’expiration. Octave n'ajoute pas d’appel automatique de ce type aux sessions ordinaires.

## Quelle version choisir ?

Pour les délégations automatiques d’Octave, la version avec apprentissage et réserve permet de tenir compte des avis et des quotas disponibles. Sur ces trois missions difficiles, la [première campagne](routage-astra.md) avec Hy4 reste la meilleure observation en coût, délai et nombre de remises correctes parmi les deux politiques JEV. Elle a produit trois livrables conformes, dont une remise terminée, pour 0,23045 USD en 684,9 secondes. La politique adaptative a produit trois livrables conformes sans remise terminée pour 0,43284 USD en 1 100,8 secondes. Les conditions diffèrent et aucun des deux essais ne mesure l’effet de la réserve de quota.

Pour isoler le **choix** à froid, on peut comparer les classements hors ligne à partir de la première ligne du [catalogue Astra original](routage-astra.jsonl). Les deux stratégies ont le même seuil de 60 en programmation, aucune observation locale, aucune contrainte de quota et le même effort. Le coût de décision est fixé à 0,00004 USD pour le calcul adaptatif.

| Candidats avant seuil | Prix de référence minimal | Coût estimé par succès minimal |
|---|---|---|
| Liste d’origine (25) | Hy4 | Terra 6.1 |
| Hy4 exclu (24) | MiniMax M4 | Terra 6.1 |

La politique adaptative place Terra à 0,04472 USD par succès estimé, devant Hy4 à 0,04880 et M4 à 0,05773. Le rejeu indique quel modèle aurait été sélectionné. Il ne fournit aucune mesure de qualité, de coût réel ou de durée pour M4 sur ces trois missions. Pour les [six missions courtes de la campagne DeepSeek](routage-jev.md), l’héritage direct reste le meilleur résultat mesuré.

## Protocole

Les essais correspondent au [commit `07478eb47`](https://github.com/DabiK/octave/tree/07478eb47cc7ef062e21f106a7ae7515662a2009), antérieur à la réserve de quota. Exécuter les commandes depuis cette version dans une copie isolée pour retrouver la même politique. Les coûts et les modèles dépendent aussi de l’offre disponible au moment de l’essai.

- [Mesures des missions courtes](routage-adaptatif-court.jsonl). Exécution avec `node tools/bench-routing.ts --live --adaptive-short quicksort invoice`.
- [Mesures détaillées des missions complexes](routage-adaptatif.jsonl). Exécution avec `node tools/bench-routing.ts --live --adaptive`. Chaque commande en mode live consomme du quota.
- Même corpus et mêmes contrôles Docker que la [campagne précédente](routage-astra.md). L’expérience actuelle porte sur le routage automatique. La liste exclut Hy4, la limite worker passe de 240 à 360 secondes, le parent évalue la remise. Ces différences empêchent d’attribuer une variation de qualité, de prix ou de temps au seul algorithme.
- Le banc utilise un catalogue Arena frais, les connexions d’Octave, le passage inter-fournisseurs autorisé pour cette expérience et un historique en mémoire initialement vide par commande. Le tirage exploratoire est désactivé. Les préférences personnelles et l’historique des sessions courantes restent inchangés.
- La première cellule est identique et scriptée. Elle lance un worker sans modèle explicite et attend sa remise. Le banc fige ensuite le verdict indépendant **avant** de le présenter à GPT-6.3 Astra, parent effectif chargé de juger la livraison. L’invite lui demande explicitement d’utiliser le mécanisme de notation si la remise est éligible. Cet essai ne mesure donc pas la fréquence spontanée des avis. La durée totale comprend le lancement, la sélection, le worker, les contrôles, la lecture d’Astra et la fermeture.
- Le montant affiché additionne les coûts rapportés par les fournisseurs pour JEV, le worker et le parent. Ces montants sont des équivalents tarifaires, la facturation d’un abonnement peut différer. Une seule exécution par mission ne suffit pas à démontrer la supériorité d’une politique.

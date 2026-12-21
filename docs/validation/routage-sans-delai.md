# Trois stratégies avec Astra 6.3 sans délai de mission

Le 21 décembre 2026, les neuf workers ont rendu un résultat. Les trois stratégies réussissent chacune les 20 contrôles indépendants. Le routage JEV obtient le coût le plus bas par livrable conforme et l’héritage d’Astra la durée la plus courte. [Mesures individuelles et catalogue](routage-sans-delai.jsonl).

| Stratégie | Contrôles | Remises `done` | USD cumulés | USD par `done` | USD par livrable conforme remis | Durée cumulée |
|---|---:|---:|---:|---:|---:|---:|
| JEV adaptatif | 20/20 | 2/3 | 0,68318 | 0,34159 | 0,22773 | 28 min 35 s |
| Choix d’Astra | 20/20 | 3/3 | 1,41019 | 0,47006 | 0,47006 | 24 min 30 s |
| Héritage d’Astra | 20/20 | 3/3 | 2,34846 | 0,78282 | 0,78282 | 16 min 18 s |

Les deux coûts unitaires divisent toute la dépense de la série par le nombre de remises déclarées terminées ou par celui des remises qui passent les contrôles, respectivement. Sur Parcelquote, Terra lancé par JEV a rendu `partial`. Les tests existants et les quatre contrôles cachés passent. Astra a accepté le travail. Le détail de la réserve exprimée par le worker n’est pas conservé.

| Mission | JEV adaptatif | Choix d’Astra | Héritage d’Astra |
|---|---|---|---|
| Fieldlog | Terra · 0,247 USD · 628 s | Terra · 0,235 USD · 511 s | Astra · 0,965 USD · 404 s |
| Parcelquote | Terra · 0,220 USD · 558 s | Terra · 0,256 USD · 588 s | Astra · 0,450 USD · 174 s |
| Huit régressions | Terra · 0,217 USD · 529 s | Astra · 0,920 USD · 371 s | Astra · 0,933 USD · 400 s |

JEV a classé les trois missions en programmation. Les trois avis positifs d’Astra ont été enregistrés. La sélection suivante a utilisé chaque fois les avis antérieurs. Conserver Terra systématiquement aurait abouti aux mêmes choix. Un seul essai par cas ne permet pas d’établir un gain causal du classement.

## Reproduction

Le banc utilise le moteur de la révision `a63fa572e` et les [missions et contrôles Docker](routage-astra.md) de la première campagne. La commande ci-dessous reproduit les trois séries parallèles de l’essai avec le mode intégré depuis. Elle consomme des quotas réels.

```sh
for arm in jev parent inherit; do
  node tools/bench-routing.ts --live --unlimited "$arm" > "result-$arm.jsonl" &
done
wait
```

Chaque série enchaîne les trois missions dans des dossiers indépendants et commence avec un historique en mémoire vide. Le banc exclut `opencode-go/hy4`, désactive l’exploration, autorise le passage entre fournisseurs et conserve la réserve habituelle quand le quota est connu. Les sélections explicites restent prioritaires. Le catalogue était identique dans les trois séries, avec 24 candidats. Les préférences personnelles restent inchangées.

Le lancement est scripté. Les trois séries attendent la remise sans limite de durée ni plafond du nombre d’appels, puis font vérifier les résultats par Docker et relire la remise par Astra. Les protections du classifieur et des vérificateurs restent actives. Les temps incluent la sélection, le worker, les contrôles et la clôture, hors préparation commune du catalogue. Les séries concurrentes peuvent partager les limites des fournisseurs. Les montants sont les équivalents tarifaires de tous les appels rapportés, dont la sélection et la relecture, et peuvent différer de la facturation de l’abonnement.

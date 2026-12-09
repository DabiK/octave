# Comparaison LinguaNomad après correction

Essai terminé le 9 décembre 2026, après renouvellement de la clé fournisseur.

Demande exacte dans les deux cas : « etudie moi la structure de projet linguanomad V3 qui est dans mon folder document ».

Même modèle `opencode-go/deepseek-v4.1-flash`, raisonnement demandé `max`, mode chat. Les deux conversations commencent par « yo mec ». Les mesures excluent ce premier tour et l'initialisation du processus. Aucun plafond d'appels ni délai global propre au test n'a été appliqué au nouvel essai.

| Mesure du tour LinguaNomad | Avant | Après |
| --- | ---: | ---: |
| Durée | 3 593,065 s — 59 min 53 s | 195,477 s — 3 min 15 s |
| Appels modèle, principal + enfants | 420 | 42 |
| Appels d'outil Python, principal + enfants | 419 | 41 |
| Erreurs Python observées | 13 | 0 |
| Répartition des appels modèle | principal 17, worker 403 | principal 42, aucun worker |

Gain observé : durée divisée par **18,38** (−94,56 %), appels modèle divisés par **10** (−90 %).

## Comportement observé

- Les 16 cellules utilisant `bash` fournissent toutes un `timeout` explicite.
- Aucun `subprocess`, `find`, `du` récursif ni lecture de `origin/main` dans les 41 cellules enregistrées.
- Des manifestes, répertoires et contrôles sont regroupés par cellule ; les données d'inventaire sont conservées en Python. Il reste des lectures successives et plusieurs comptages de fichiers/LOC.
- Les outils occupent environ **6,009 s** cumulées, dont **3,022 s** pour le plus long. Les intervalles entre début d'appel modèle et fin de réponse occupent **189,411 s** ; ils incluent attente fournisseur, raisonnement et génération.
- Une réponse finale structurée de **8 552 unités UTF-16** a été fournie. Elle couvre structure du monorepo, contextes métier, back, front, tests, documentation, outillage et état local du checkout. Ces résultats n'ont pas fait l'objet d'un audit d'exactitude indépendant.

## Portée de la comparaison

Il s'agit d'une observation avant/après, pas d'un benchmark répété sur un dépôt figé. Le premier essai avait élargi la demande en audit de neuf volets et 300–500 lignes, puis délégué à un worker. Le nouveau a répondu depuis le principal, sur le checkout local. Le gain ne permet donc pas d'isoler l'effet du regroupement, des exclusions ou de la délégation ; le comportement d'un worker avec les nouvelles consignes reste à mesurer. Le principal n'a pas suivi la consigne de déléguer d'abord.

## Preuves

- [Mesures agrégées](metrics.json), sans clés ni contenu du projet analysé.
- Référence : session `4612bc4e-3a2a-441e-bc66-fead4562834c`, tour 2.
- Nouvel essai : session `33890dc2-a5da-4dd2-96ad-f041e1d21cf5`, tour 2.
- Les journaux, captures et réponses restent locaux dans `.harness-state/`. Ils ne sont pas inclus dans le dépôt.

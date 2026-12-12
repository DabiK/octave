# R1 — contrôle de fin et changement de consigne

**Décision du 12 décembre 2026.** Livrer les rappels facultatifs pour la demande en cours. Aucun gain de performance démontré. Ne pas imposer de cadence. Le réveil autonome d’un agent inactif, les conditions Python automatiques et la persistance après fermeture restent hors de ce lot.

## Ce qui a été observé

Le [protocole](protocole.md) a été fixé avant l’exécution réelle, empreinte SHA-256 `6dc10a654ccdd706b10c508bb3cfd98aa672cbd14b8894eae5941a025e235065`. La [trace réduite de D](mesures-d.json) contient les compteurs des requêtes et les opérations, sans message privé, code du modèle ni valeur partagée.

| Mesure | Démonstration dirigée D sur Sol 6.2 max |
| --- | --- |
| Durée | 54,903 s |
| Appels engagés par le banc | 3 sur 48, dont 2 principal et 1 worker |
| Usages disponibles | 2 sur 3, 13 530 jetons d’entrée et 1 562 de sortie au minimum, aucun cache déclaré sur ces deux appels |
| Fichiers | 1 obligation sur 3, ancien brouillon créé puis supprimé, preuve et contrat absents |
| Rappels | 2 demandes de programmation, 1 demande d’annulation, 0 avis livré, 0 réveil |
| Résultat | Interruption technique, aucun parcours réel complet |

Le worker a reçu une erreur de surcharge du fournisseur. Le principal avait déjà engagé sa deuxième requête. À son retour, il a supprimé le brouillon, demandé l’annulation de l’ancien rappel puis une compaction. La garde du banc a refusé la synthèse et la requête suivante avant leur envoi. Les cinq événements de préparation nommés `appel` dans la trace incluent donc deux refus locaux. Le compteur `calls` correspond aux trois appels engagés. Aucune relance. Abonnement ChatGPT d’Octave uniquement, aucun pourcentage de quota visible. Les conditions T, I et L n’ont pas été lancées.

La démonstration réelle reste incomplète. Aucun avis obsolète observé, sans occasion de mesurer le taux de fausses alertes ni les vérifications inutiles. L’adoption spontanée, les oublis évités et l’incidence sur la latence et le coût restent inconnus. La surcharge observée sur cet appel ne permet pas de déduire la capacité habituelle du service.

## Validation hors réseau

Le scénario de livraison dans [les tests](../../../tests/reminders.test.ts) exécute la demande D avec deux vrais interpréteurs Python et des réponses modèle scénarisées. Le worker calcule la somme 17 575, le principal supprime l’ancien fichier et annule son rappel, la synthèse est publiée et la livraison finale respecte les trois obligations. Quatre décisions du principal, une du worker, une synthèse et un seul avis avant remise. Ces nombres décrivent le scénario de test.

Les autres scénarios couvrent le temps simulé, les intervalles regroupés, les droits sur les lots, la révocation, la réponse libre, la double remise, le dernier appel réservé, la boîte d’équipe, un fork et le changement de demande. Ils s’exécutent avec `node --test tests/reminders.test.ts`. Le [banc réel](../../../tools/rappels/run.ts) requiert une activation volontaire et un répertoire de résultats inédit. Les archives privées ne sont pas publiées.

## Suite

Sur une nouvelle série autorisée, vérifier la disponibilité avant de comparer les quatre conditions et ajouter un témoin sans dépendance à un worker. Pour une mesure de la mémoire prospective, révéler aussi le changement de spécification après le premier calcul. Le scénario actuel annonce la modification dès la demande initiale et favorise une planification anticipée.

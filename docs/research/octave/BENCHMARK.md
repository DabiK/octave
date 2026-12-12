# Octave Benchmark V1 · protocole permanent

Version 0.1 du 12 décembre 2026 · [Vision](VISION.md) · [Journal des cinq hypothèses](JOURNAL.md). Neuf blocs de développement réalisés sur dix. Validation et réserve encore ouvertes.

## Décision de référence

L’unité est **une mission commencée**. Elle compte pour un succès si tous les critères obligatoires sont vérifiés dans le budget et si aucune aide humaine n’a été nécessaire. Un scénario peut demander plusieurs tours, des spécifications nouvelles et un transfert. Les demandes scriptées font partie du scénario. Une relance manuelle, l’indication d’un fichier, la correction d’un test, le déblocage d’un processus ou un conseil après démarrage sont des interventions à consigner. Publier séparément le taux obtenu avec aide.

Fixer avant le départ la version de la mission, les droits, le modèle, l’effort, les budgets, le vérificateur et les variantes. Pour chaque famille et chaque budget B, publier le rapport entre le nombre de succès autonomes dans B et le nombre de tentatives affectées à B. Une interruption après démarrage reste au dénominateur, y compris si un second essai aboutit. Garder la première tentative comme résultat principal. Une panne empêchant tout démarrage est un problème de disponibilité distinct, à publier. Toute exclusion technique doit être justifiée par une règle préenregistrée et visible dans le registre.

**Coût par succès** = coût de toutes les tentatives du bras / nombre de succès autonomes. Même calcul pour le temps, en utilisant le temps réel de chaque mission, enfants en parallèle inclus une seule fois dans la durée. Si le dénominateur est nul, la mesure est indéfinie. Si l’usage d’un appel manque, publier le sous-total connu et le nombre de manquants. Un tarif catalogue n’est ni une facture ni une mesure du quota.

## Corpus à stabiliser

| Famille | Horizon indicatif en appels | Mission type à constituer | Preuve indépendante |
|---|---:|---|---|
| Exploration | 20–40 | Reconstituer le trajet d’une opération dans un dépôt inconnu et localiser un défaut | Relations et causes confrontées à une trace de référence, faux positifs suivis |
| Ingénierie | 30–80 | Réparer un défaut transversal de synchronisation ou de comptage | Tests cachés, contrat public et suite de non-régression |
| Évolution | 50–150 | Ajouter une capacité puis changer son contrat et migrer les usages | Vérification cumulative après chaque étape, préservation des cas historiques |
| Recherche | 80–200 | Comparer plusieurs explications d’un ralentissement et proposer une correction mesurable | Prédictions sur données masquées, réplication et contrôle négatif |
| Projet autonome | 150–500 | Livrer un sous-système complet avec nouvelles contraintes et passage de relais | Installation propre, tests d’intégration, changement tardif et reprise vérifiée |

Les plages servent au choix des tâches. Une solution plus courte est acceptée immédiatement. Un domaine ne devient pas inédit parce que sa graine change. Les deux missions utilisant les mesures D/E appartiennent à **un même domaine de développement**. Elles sont déjà exposées et ne pourront pas servir de réserve.

Établir trois ensembles au niveau du problème et de son dépôt source. Séparer les scénarios avant de concevoir les variantes.

- **Développement** pour les itérations courantes, les diagnostics et la calibration des budgets.
- **Validation** pour une décision de maintien ou d’abandon sur des problèmes distincts. Limiter les consultations, consigner chaque exposition. Une tâche exploitée pour adapter le mécanisme rejoint le développement.
- **Réserve** scellée, avec vérificateurs indépendants, pour une confirmation ponctuelle. Enregistrer ses empreintes hors du contexte agent. Remplacer les missions exposées au cycle suivant. L’ensemble est encore à constituer.

Geler les interfaces, missions et oracles V1 sur plusieurs mois. Une correction de notation crée une nouvelle version, avec réévaluation uniforme des artefacts disponibles ou rupture de série documentée. Ne jamais corriger seulement le bras favorisé.

## Matrice de référence

| Identité | Ce qu’elle isole | État actuel |
|---|---|---|
| Pi classique | Outils de lecture, modification, recherche et shell, sans mémoire Python implicite | Pi Core 1.8.0 pour H2 |
| Octave minimal | Un agent, REPL persistant, sans délégation ni mémoire additionnelle. Témoin de redémarrage avec fichiers et historique préservés | Protocole partiellement exercé, profil permanent à figer |
| Octave stable | Version produit choisie et épinglée avant le lot, avec options documentées | 56b7f9a17 pour H2. Figer une nouvelle référence pour la prochaine campagne |
| Octave expérimental | Une différence fonctionnelle annoncée face au témoin pertinent | Inventaire à la demande et rappel enrichi testés en développement, sans promotion |
| Référence externe | Codex ou Claude Code si les conditions d’usage le permettent | Hors comparaison tant que modèles, droits et budgets ne sont pas comparables |

Sol et Astra constituent le panel principal, Terra un contrôle utile. Comparer à effort identique, puis croiser l’effort au sein d’un modèle si la question le demande. Le travail réel utilise exclusivement l’abonnement ChatGPT configuré dans Octave. Ce document n’accorde aucune autorisation de facturation, d’accès externe ou de lancement automatique.

## Budgets et exécution

1. **Préparer et figer.** Épingler le commit, le diff expérimental ou l’empreinte du moteur, l’image, le SDK et les outils. Archiver les empreintes des consignes, entrées et oracles, le modèle demandé et constaté, l’effort effectif, la politique de cache, les limites et la méthode de chronométrage. Vérifier les oracles avec une solution correcte et des mutants avant campagne.
2. **Apparier.** Mêmes entrées, graines, droits, arbre initial et modèle. Alterner ou randomiser l’ordre des bras dans chaque bloc. Éviter la concurrence pour les comparaisons confirmatoires de latence. Pour une bifurcation, contrôler les empreintes du préfixe et restaurer les fichiers. Compter la préparation dans chaque mission comparée et une seule fois dans le registre physique.
3. **Tracer la courbe.** Budgets communs de 10, 30, 100 et 300 appels modèle. Compter parent, enfants, synthèses, reprises et appels échoués. Fixer aussi temps maximum, plafond de jetons et règles d’arrêt. Un plafond n’impose aucune durée minimale. Relever les points intermédiaires à 50, 100 et 300 appels pour la capitalisation si la mission les atteint. Ne pas prolonger une solution terminée. Les scénarios au-delà de 300 appels ont un plafond supplémentaire annoncé.
4. **Distinguer deux courbes.** Un état vérifié à un jalon donne une observation de progression, à condition de disposer de l’artefact exact à ce jalon. Pour tester une stratégie adaptée à un budget visible, mener des essais séparés par budget. Aucun score rétrospectif inventé pour un plafond non évalué. Ne jamais attribuer l’état final à un point antérieur.
5. **Noter sans guider.** Vérificateurs hors du périmètre de l’agent. Ne pas lui révéler les échecs cachés entre étapes. Les tests publics restent disponibles. Quand une appréciation humaine est indispensable, masquer la variante, définir la grille à l’avance et conserver les désaccords. Mesurer aussi les régressions sur fonctions intactes.
6. **Rendre les échecs auditables.** Registre des tentatives, arrêts, causes observées et coûts incomplets. Les journaux publics ne contiennent ni valeurs d’objets, ni secrets, ni sorties brutes, ni raisonnement privé. Ne jamais conclure à l’usage d’une primitive sur la seule présence de son rappel.

## Mesurer le rendement du travail accumulé

Enchaîner compréhension, diagnostic, correction, évolution connexe, changement de spécification puis transfert à un nouvel agent. À chaque transition garder l’artefact produit identique et comparer une nouvelle équipe sans acquis supplémentaires, les sources et un script vérifié, le REPL vivant et, si pertinent, une restauration d’état. Dans un sous-test distinct, supprimer la conversation pour isoler le transfert entre agents. Le contenu accessible et le coût de la passation sont explicités pour chaque condition.

Pour une même qualité vérifiée et une mesure positive C, le gain au jalon j vaut

```text
G(j) = 1 − C(j avec acquis) / C(j sans acquis)
G(cumulé) = 1 − (construction + entretien + validation + suites avec acquis)
                / (préparation témoin + suites sans acquis)
```

Calculer séparément durée, coût estimé et génération. Le premier jalon où la somme des économies couvre le surcoût initial donne le seuil de rentabilité observé. Vérifier que le gain reste positif à la fin. Si la qualité diverge, afficher les deux taux de succès et le coût par succès, sans sélectionner uniquement les tâches où une variante gagne. Refaire le test avec une entrée obsolète et une hypothèse héritée erronée. Mesurer les recalculs évités, les relectures justifiées, les décisions réutilisées et les erreurs propagées.

## Règles de décision

Préenregistrer l’effet minimal, le nombre de missions et répétitions, les arrêts, le critère principal, les contrôles de régression et le traitement des données manquantes. Dimensionner la validation après mesure de variance en développement. Fournir les résultats par famille et modèle, les différences appariées, la médiane et l’incertitude groupée par problème. Une cellule, une graine ou une répétition d’un même cas ne représente pas une famille indépendante.

**Promouvoir** après dépassement du seuil préenregistré sur validation, sans régression critique et après contrôle de généralisation sur réserve. **Répliquer** si le signal est utile mais incertain, les trajectoires changent déjà avant le traitement ou un plafond de qualité empêche de conclure. **Simplifier ou abandonner** si le témoin simple rejoint les performances, si l’effet disparaît à budget comparable ou si le coût d’entretien annule le bénéfice. Si l’exposition échoue, traiter d’abord la fiabilité et publier à part le résultat en conditions effectivement exposées.

## Enseignements pour les exécutions suivantes

Le [journal](JOURNAL.md) documente la reprise après expiration. La priorité donnée aux prototypes a arrêté H2 après neuf blocs et reporté la comparaison de la référence à elle-même. La matrice ne permet pas de trancher le critère à dix blocs.

Séparer la taille estimée localement, la consommation mesurée, le cache et le nombre de requêtes. Les limites demandées au SDK ne valent pas forcément comme limites appliquées par le fournisseur. En particulier, le transport ChatGPT de Pi 1.8.0 utilisé ici omet le champ `max_output_tokens` dans le chemin de connexion étudié. Une synthèse a déclaré 6 697 jetons de sortie pour 4 096 demandés. Conserver le montant déclaré complet. Dans une comparaison de reprise, enregistrer la publication effective, la quantité de travail disponible à l’agent et les appels réels au code antérieur. Un nom cité dans une cellule ne suffit pas.

## Avant le prochain essai

Consigner dans le journal la dimension visée, le problème et sa version, le témoin, l’hypothèse falsifiable, les mesures, le seuil minimal et les motifs d’arrêt. Après l’essai, ajouter les données manquantes, l’incertitude, les explications concurrentes, la décision et la version du code.

Qualifier les annulations sur transport simulé. Exiger deux publications successives en situation normale, la reprise sur la dernière vue valide après expiration de la première ou de la deuxième synthèse, le rejet des réponses tardives et l’arrêt de la mission sur annulation globale. Vérifier séparément la conservation des variables et la validité des résultats relus. Les tests hors réseau sont inclus dans `npm run check`.

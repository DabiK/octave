# language: fr
Fonctionnalité: Suivi des workflows à côté du chat

  Scénario: Les quatre modèles de fonctions se composent dans une copie autonome du skill
    Quand je combine surveillance, correction, refactorisation et revue sans le dépôt
    Alors le lanceur retrouve les appels imbriqués dans une seule exécution

  Scénario: Deux tâches concurrentes conservent leurs parents sans publier leurs données
    Quand une coroutine termine et une autre échoue pendant une observation
    Alors leurs durées et leurs états sont distincts et les données privées restent absentes

  Scénario: Une observation en cours devient interrompue après la mort du processus
    Quand le contrôleur disparaît sans terminer son appel
    Alors une nouvelle lecture distingue la coupure de la réussite

  Scénario: Une panne du journal laisse intactes la valeur et l’exception métier
    Quand les écritures et la fermeture du journal échouent
    Alors le code observé conserve son comportement

  Scénario: La vue des workflows retrouve une correction en pause puis ses anciennes tentatives
    Quand le lanceur lit le dossier de la Factory et que la validation est rejouée
    Alors il sépare preuve du défaut, diff du candidat, étapes à venir et historique

  Scénario: Le lecteur écarte les liens et les observations invalides sans charger le projet
    Quand le dossier héberge une observation externe ou mal formée
    Alors la réponse reste limitée aux traces valides du dossier

  Scénario: Le score distingue un décorateur quelconque d’une instrumentation complète
    Quand une étape échoue ou manque pendant les contrôles
    Alors une réponse fonctionnelle peut rester partiellement instrumentée

  Scénario: Le correcteur de composition distingue plusieurs modules des appels répétés
    Quand je rejoue les témoins de préparation de colis et d’alerte de froid
    Alors le correcteur écarte les imports seuls et les répétitions d’un même module

  Scénario: Les 62 appels du suivi de pipelines se lisent en deux étapes dépliables
    Quand les revues alimentent deux surveillances
    Alors le bilan distingue les contrôles des incidents et conserve le détail de chaque appel

  Scénario: Le suivi distingue les passages successifs et les échecs imbriqués
    Quand deux branches se chevauchent et qu’une étape reprend plus tard
    Alors la synthèse conserve la chronologie, les erreurs internes et les étapes encore actives

  Scénario: Le compte rendu du tour reste distinct des résultats d’une exécution
    Quand plusieurs observations coïncident avec la même cellule
    Alors seul le compte rendu du tour correspondant est disponible et les rapprochements ambigus sont écartés

  Scénario: Les grandes étapes se mettent à jour avant la fin du workflow
    Quand une fonction reste active entre deux relevés
    Alors la vue distingue la première étape terminée, la deuxième en cours puis la fin

# language: fr
Fonctionnalité: Atelier de correction et de refactorisation en arrière-plan

  Scénario: Le chat reste disponible pendant un exercice et la pause conserve la correction
    Quand une cellule lance le contrôleur et que le tour se termine
    Alors le tour suivant peut calculer et interroger la progression puis demander une pause
    Et la reprise termine le travail sans répéter la correction enregistrée

  Scénario: Une coupure brutale conserve les preuves et interdit deux propriétaires
    Quand le contrôleur meurt pendant une étape
    Alors la tentative interrompue est visible et la reprise conserve le préfixe validé

  Scénario: Une correction fausse ou refusée bloque la livraison et reste consultable
    Quand une nouvelle correction remplace la tentative refusée
    Alors les preuves dépendantes sont recalculées et les anciennes restent accessibles

  Scénario: Les cinq exercices reproduisent un défaut puis passent le contrôle indépendant
    Quand les rôles utilisent des réponses scénarisées dans leurs kernels
    Alors les tests de comportement et le critère de refactorisation passent

  Scénario: Une reprise incertaine exige un choix explicite avant un nouvel appel réel
    Quand le contrôleur est tué avant une remise réelle
    Alors une reprise ordinaire et un retour en arrière sont bloqués

  Scénario: Une écriture du rôle sans remise ne devient jamais un candidat validé
    Quand le contrôleur est tué après écriture dans le dossier du rôle
    Alors la reprise écarte le fichier sans remise et exécute une nouvelle tentative

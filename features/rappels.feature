# language: fr
Fonctionnalité: Rappels personnels dans le Python d’Octave

  Scénario: Les rappels passifs suivent une horloge contrôlée et regroupent les échéances manquées
    Étant donné quatre échéances et une annulation
    Quand trois intervalles se sont écoulés
    Alors le prochain avis regroupe les trois occurrences et l’annulation est respectée

  Scénario: Le changement de version vérifie les droits à la création et à la livraison
    Quand le lot observé change ou que son accès est révoqué
    Alors seul un agent autorisé obtient son rappel personnel

  Scénario: Un rappel survit à la compaction sans compter la synthèse ni polluer le transcript
    Quand la deuxième décision prévue intervient après une synthèse
    Alors seul cet appel reçoit le rappel

  Scénario: Le contrôle de fin fonctionne une seule fois pour le texte et la remise structurée
    Quand un contrôle est explicitement demandé
    Alors une réponse définitive peut suivre la première tentative de remise

  Scénario: La remise au plafond reste terminale et les rappels expirent avec la demande
    Quand le dernier appel autorisé fournit le résultat
    Alors celui-ci est accepté sans rappel dans la demande suivante

  Scénario: Un worker et un fork ne reçoivent pas les rappels privés du principal
    Quand les trois agents programment des avis distincts
    Alors chaque file reste indépendante

  Scénario: Une double remise ne court-circuite pas le rappel et le dernier appel lui reste réservé
    Quand une compaction est demandée juste avant deux tentatives dans la même cellule
    Alors le contrôle final reste prioritaire sur la synthèse

  Scénario: La boîte et les rappels personnels partagent un seul contrôle de fin
    Quand une demande de contrôle suit un premier report d’équipe
    Alors le report supplémentaire est refusé

  Scénario: Un message tardif après un contrôle personnel ne provoque aucun second report
    Quand un worker écrit pendant le contrôle final
    Alors la remise suivante est acceptée

  Scénario: Sans rappel activé le témoin ne dispose ni du service ni de la façade Python
    Quand le banc désactive la primitive
    Alors même un import manuel ne permet pas de programmer un rappel

  Scénario: La livraison change de spécification avec un worker, une annulation et une compaction
    Étant donné une preuve en cours de calcul et une obligation remplacée
    Quand l’agent annule son ancien rappel puis compacte
    Alors le contrat final est exact et seul le contrôle de fin demandé est présenté

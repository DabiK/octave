# language: fr
Fonctionnalité: Réorientation d'un tour en cours
  Pendant un tour, la zone de saisie réoriente l'agent. Une réorientation acceptée s'affiche aussitôt dans le fil,
  en attente : l'agent la lit à sa prochaine décision, et elle devient alors un message du fil. Si le tour se termine
  avant de la lire, il s'arrête en échec et elle revient dans la zone de saisie avec un avis, même quand la page
  était coupée du moteur.

  Contexte:
    Étant donné une connexion entre la page et le moteur qui peut tomber
    Et un agent dont le tour attend sa prochaine décision
    Et l'interface ouverte sur la session
    Et j'envoie le message « Relis la MR »

  Scénario: une réorientation reste en attente jusqu'à sa lecture, et celle que le tour n'a pas lue l'arrête et revient dans la saisie
    Quand je réoriente le tour avec « utilise glab »
    Et je réoriente le tour avec « et sois bref »
    Alors le fil montre les réorientations « utilise glab » et « et sois bref » en attente
    Quand l'agent lit la prochaine réorientation
    Alors le fil montre la réorientation « utilise glab » lue par l'agent
    Et le fil montre la réorientation « et sois bref » toujours en attente
    Quand l'agent termine son tour sans lire d'autre réorientation
    Alors le fil montre l'arrêt du tour avec la raison « Your correction did not reach the agent before the turn ended. Please send it again. »
    Et le fil ne montre plus de réorientation en attente
    Et la zone de saisie contient de nouveau « et sois bref » avec l'avis que le tour s'est terminé avant de la lire
    Et le fil ne montre pas « et sois bref » comme lue par l'agent
    Et la session est de nouveau au repos

  Scénario: la réorientation d'un autre onglet ne retire pas la mienne de l'attente
    Quand je réoriente le tour avec « la mienne »
    Et l'agent lit une réorientation « celle d'un autre onglet » envoyée depuis un autre onglet
    Alors le fil montre la réorientation « celle d'un autre onglet » lue par l'agent
    Et le fil montre la réorientation « la mienne » toujours en attente

  Scénario: une réorientation lue pendant une coupure quitte l'attente au retour de la connexion
    Quand je réoriente le tour avec « utilise glab »
    Et la connexion au moteur tombe
    Alors le bandeau de connexion dit « Lost connection to the engine »
    Quand l'agent lit la prochaine réorientation
    Et le moteur redevient joignable
    Alors le bandeau de connexion a disparu
    Et le fil montre la réorientation « utilise glab » lue par l'agent
    Et le fil ne montre plus de réorientation en attente

  Scénario: une réorientation que le tour n'a pas lue pendant une coupure l'arrête et revient dans la saisie
    Quand je réoriente le tour avec « jamais lue »
    Et la connexion au moteur tombe
    Alors le bandeau de connexion dit « Lost connection to the engine »
    Quand l'agent termine son tour sans lire d'autre réorientation
    Et le moteur redevient joignable
    Alors le bandeau de connexion a disparu
    Et le fil montre l'arrêt du tour avec la raison « Your correction did not reach the agent before the turn ended. Please send it again. »
    Et le fil ne montre plus de réorientation en attente
    Et la zone de saisie contient de nouveau « jamais lue » avec l'avis que le tour s'est terminé avant de la lire

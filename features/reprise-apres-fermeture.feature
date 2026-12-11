# language: fr
Fonctionnalité: Reprise d'une session après fermeture (lot L2)
  Une session de chat ou de moteur détaché se sauvegarde à chaque fin de tour : transcript du principal,
  historique des cellules et variables Python quand elles se sérialisent. Après fermeture, on la relance
  avec --resume et le principal retrouve ses messages et ses variables ; ce qui n'a pas pu être restauré
  lui est dit.

  Scénario: fermer, relancer, retrouver un fait ancien et une variable Python
    Étant donné une session dont le premier tour a établi un fait et rangé une valeur dans une variable Python
    Quand on ferme la session puis on la relance avec --resume
    Alors le principal reçoit l'historique de la conversation précédente
    Et la variable Python a sa valeur d'avant la fermeture
    Et la numérotation des cellules continue

  Scénario: une variable non sérialisable est signalée
    Étant donné une session dont l'espace Python contient une valeur que dill ne sait pas copier
    Quand on la relance avec --resume
    Alors le premier message envoyé au principal nomme cette variable comme non restaurée
    Et le journal de la nouvelle session enregistre la reprise avec la liste des noms non restaurés

  Scénario: un échec de sauvegarde ne casse pas le tour
    Étant donné une session dont la sauvegarde de reprise ne peut pas s'écrire
    Quand un tour se termine
    Alors la réponse du tour est rendue normalement
    Et le journal enregistre l'échec de la sauvegarde sans fermer la session

  Scénario: une session encore ouverte ne se reprend pas
    Étant donné une session dont le processus est toujours vivant
    Quand on tente de la relancer avec --resume
    Alors la commande refuse avec un message qui l'explique, sans rien démarrer

  Scénario: les fichiers de reprise restent privés et hors du journal
    Étant donné une session sauvegardée
    Alors les fichiers de reprise ne sont lisibles que par l'utilisateur
    Et le journal ne contient ni le transcript ni les valeurs Python

  Scénario: le moteur détaché reprend une session
    Étant donné une session de moteur détaché fermée après un tour
    Quand on relance le moteur avec --resume
    Alors un client attaché voit la reprise dans le journal et le principal se souvient du tour précédent

  Scénario: le mode one-shot et les benchmarks ne sauvegardent rien
    Étant donné une exécution one-shot
    Quand elle se termine
    Alors aucun fichier de reprise n'est écrit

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

  Scénario: les classes, les méthodes et les objets partagés reviennent à l'identique
    Étant donné une session dont l'espace Python contient une classe définie en cellule, une instance, une fonction rangée dans une liste et deux noms pour une même liste
    Quand on la relance avec --resume
    Alors l'instance est encore une instance de sa classe et ses méthodes lisent et modifient les variables vivantes
    Et la fonction rangée dans la liste est la même fonction
    Et les deux noms désignent encore la même liste
    Et une méthode liée à une liste agit encore sur cette liste

  Scénario: une valeur non sérialisable n'emporte que les noms qui en dépendent
    Étant donné une session dont une liste partagée par deux noms est aussi rangée avec un socket dans une troisième variable
    Et une autre liste partagée de la même façon est rangée avec un compteur itertools.count
    Quand on la relance avec --resume
    Alors seules les variables qui contiennent le socket ou le compteur sont signalées comme non restaurées
    Et les noms partagés désignent encore la même liste

  Scénario: une classe reconstruite au chargement retrouve les noms dont elle dépend
    Étant donné une session dont une classe se reconstruit par une fonction définie en cellule
    Et dont une autre classe relit son état avec un module importé en cellule
    Quand on la relance avec --resume
    Alors leurs instances sont restaurées et aucune variable n'est signalée comme non restaurée

  Scénario: une variable qui ne se relit pas n'emporte que les noms qui en dépendent
    Étant donné une session dont un fichier ouvert par descripteur est rangé dans une liste avec d'autres objets
    Et dont d'autres variables n'ont aucun lien avec ce fichier
    Quand on la relance avec --resume
    Alors seuls le fichier et la liste qui le contient sont signalés comme non restaurés
    Et les autres variables sont restaurées

  Scénario: un fichier restauré fermé se sauvegarde encore à la reprise suivante
    Étant donné une session dont un fichier ouvert est revenu fermé d'une première reprise
    Quand on la relance une seconde fois avec --resume
    Alors le fichier fermé est encore là et aucune variable n'est signalée comme non restaurée

  Scénario: le budget total garde les variables qui y tiennent
    Étant donné un espace Python dont les variables dépassent ensemble le budget total de la copie
    Quand on le sauvegarde
    Alors les variables qui tiennent dans le budget sont gardées
    Et seules les autres sont écartées, pour dépassement du budget total

  Scénario: un objet qui laisse lui-même sa ressource vivante de côté est restauré
    Étant donné une session dont une instance garde un socket mais ne sauvegarde que ses autres champs
    Et dont une variable garde une exception levée
    Quand on la relance avec --resume
    Alors aucune variable n'est signalée comme non restaurée

  Scénario: un objet qui refuse l'inspection ne bloque pas la sauvegarde
    Étant donné une session dont l'espace Python contient un weakref.proxy mort et une valeur ordinaire
    Et une classe dont la métaclasse lève quand on la compare
    Quand on la relance avec --resume
    Alors la valeur ordinaire et l'instance de cette classe sont restaurées

  Scénario: une copie Python d'un ancien format reprend la conversation et nomme les variables perdues
    Étant donné une session dont la copie Python a été écrite dans un format que le kernel ne relit plus
    Quand on la relance avec --resume
    Alors le tour se déroule normalement
    Et le premier message envoyé au principal nomme chaque variable sauvegardée comme non restaurée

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

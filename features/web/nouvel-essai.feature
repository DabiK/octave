# language: fr
Fonctionnalité: Nouvel essai et échec du fournisseur
  Pendant l'attente d'un nouvel essai d'un appel au modèle, le bas du fil de l'agent concerné le dit à la place
  de « Réflexion… », jusqu'à la réponse. Un worker ou un tour en échec affiche la catégorie de l'erreur et son statut HTTP,
  jamais le message du fournisseur.

  Scénario: le fil montre le nouvel essai en attente puis le retire à la réponse
    Étant donné un principal dont l'appel au modèle attend son nouvel essai 2 sur 3 dans 4 s après une erreur « limite de débit » de statut 429
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Bonjour »
    Alors le fil annonce « Nouvel essai 2/3 dans 4 s · limite de débit (429) » à la place de « Réflexion… »
    Quand le modèle répond enfin « Bonjour à toi. »
    Alors le fil montre la réponse « Bonjour à toi. »
    Et le fil n'annonce plus de nouvel essai
    Et la session est de nouveau au repos

  Scénario: un worker en échec et le tour du principal affichent la catégorie de l'échec du fournisseur
    Étant donné un worker « ouvrier » dont l'appel au modèle attend son nouvel essai 3 sur 3 dans 8 s après une erreur « limite de débit » de statut 429
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Lance l'ouvrier »
    Et j'ouvre l'agent « ouvrier » dans la barre latérale
    Alors le fil annonce « Nouvel essai 3/3 dans 8 s · limite de débit (429) » à la place de « ouvrier travaille… »
    Quand l'agent « ouvrier » échoue après 3 nouveaux essais sur une erreur « limite de débit » de statut 429
    Et le tour du principal échoue sur une erreur « accès refusé » de statut 401
    Et je reviens au fil de la session par le bandeau du worker
    Alors la remise de « ouvrier » dit « Échec du fournisseur après 3 nouveaux essais : limite de débit (429). »
    Et la remise de « ouvrier » dit « Python du worker fermé »
    Et la barre latérale montre « ouvrier » à « échec »
    Et le fil montre l'arrêt du tour avec la raison « Échec du fournisseur : accès refusé (401). »
    Et la session est de nouveau au repos

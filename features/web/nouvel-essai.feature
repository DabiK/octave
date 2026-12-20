# language: fr
Fonctionnalité: Nouvel essai et échec du fournisseur
  Pendant l'attente d'un nouvel essai d'un appel au modèle, le bas du fil de l'agent concerné le dit à la place
  de « Thinking… », jusqu'à la réponse. Un worker ou un tour en échec affiche la catégorie de l'erreur et son statut HTTP,
  jamais le message du fournisseur.

  Scénario: le fil montre le nouvel essai en attente puis le retire à la réponse
    Étant donné un principal dont l'appel au modèle attend son nouvel essai 2 sur 3 dans 4 s après une erreur « rate limit » de statut 429
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Bonjour »
    Alors le fil annonce « Retry 2/3 in 4 s · rate limit (429) » à la place de « Thinking… »
    Quand le modèle répond enfin « Bonjour à toi. »
    Alors le fil montre la réponse « Bonjour à toi. »
    Et le fil n'annonce plus de nouvel essai
    Et la session est de nouveau au repos

  Scénario: un worker en échec et le tour du principal affichent la catégorie de l'échec du fournisseur
    Étant donné un worker « ouvrier » dont l'appel au modèle attend son nouvel essai 3 sur 3 dans 8 s après une erreur « rate limit » de statut 429
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Lance l'ouvrier »
    Et j'ouvre l'agent « ouvrier » dans le panneau Agents
    Alors le fil annonce « Retry 3/3 in 8 s · rate limit (429) » à la place de « ouvrier is working… »
    Quand l'agent « ouvrier » échoue après 3 nouveaux essais sur une erreur « rate limit » de statut 429
    Et le tour du principal échoue sur une erreur « access denied » de statut 401
    Et je ferme le panneau des agents
    Alors la remise de « ouvrier » dit « Provider error after 3 retries: rate limit (429). »
    Et la remise de « ouvrier » dit « The worker's Python runtime has closed »
    Quand je choisis la vue Agents
    Alors le panneau montre « ouvrier » à « Failed »
    Et le fil montre l'arrêt du tour avec la raison « Provider error: access denied (401). »
    Et la session est de nouveau au repos

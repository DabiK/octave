# language: fr
Fonctionnalité: Nouveaux essais et échecs du fournisseur dans l'interface web
  La page lit dans le journal les nouveaux essais d'un appel au modèle et la catégorie d'un échec final.
  Elle ne reçoit jamais le message du fournisseur.

  Scénario: la page montre le nouvel essai en attente puis le retire
    Étant donné un journal qui annonce le deuxième nouvel essai d'un appel du principal
    Alors la page dit « Nouvel essai 2/3 dans 4 s · limite de débit (429) »
    Et la réponse de l'assistant retire cette ligne

  Scénario: la page affiche la catégorie de l'échec d'un worker
    Étant donné un worker dont les appels au modèle ont échoué après ses nouveaux essais
    Alors sa remise affiche la catégorie de l'échec et dit que son Python est fermé
    Et l'échec du tour du principal affiche lui aussi la catégorie

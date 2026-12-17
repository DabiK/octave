# language: fr
Fonctionnalité: Analytique du fournisseur depuis l'interface web
  La page dit ce que le moteur sait du fournisseur du modèle : les limites que le fournisseur annonce dans les en-têtes
  de ses réponses, et la consommation de la session par modèle. Pour OpenCode Go, qui n'annonce rien dans ses en-têtes,
  le moteur lit aussi le point d'usage documenté du fournisseur, avec la clé qu'il détient, à la demande d'un client et
  au plus une fois par minute. Il n'invente ni fenêtre ni chiffre. Sans limite reçue, la page le dit.

  Scénario: la page range les fenêtres de quota et la consommation du fournisseur
    Étant donné une page qui reçoit l'analytique du fournisseur
    Alors elle donne pour chaque fenêtre la part utilisée, le restant et la remise à zéro en temps relatif
    Et la consommation de la session par modèle
    Et sans limite reçue elle le dit, sans rien inventer
    Et une fenêtre ou un compteur mal formé est écarté
    Et une autre session repart sans analytique

  Scénario: la page montre les fenêtres d'OpenCode Go, leur source et une limite atteinte
    Étant donné une page qui reçoit les fenêtres lues au point d'usage
    Alors elle les range comme les autres fenêtres, avec « limite atteinte » sur une fenêtre épuisée
    Et elle dit qu'elles viennent du point d'usage du fournisseur et depuis quand
    Et sans fenêtre elle montre la raison de l'indisponibilité
    Et une fenêtre ou une raison mal formée est écartée

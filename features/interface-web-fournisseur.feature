# language: fr
Fonctionnalité: Analytique du fournisseur depuis l'interface web
  La page dit ce que le moteur sait du fournisseur du modèle : les limites que le fournisseur annonce dans les en-têtes
  de ses réponses, et la consommation de la session par modèle. Le moteur ne lit que ce qu'il reçoit : il n'interroge
  aucun point d'accès de quota et n'invente ni fenêtre ni chiffre. Sans limite reçue, la page le dit.

  Scénario: le moteur range les en-têtes de limite d'une réponse en fenêtres de quota
    Étant donné une réponse d'un fournisseur qui porte des en-têtes de limite
    Alors les limites de débit en requêtes et en jetons deviennent des fenêtres avec limite, restant et remise à zéro
    Et les fenêtres en pourcentage utilisé prennent leur libellé de leur durée annoncée
    Et une valeur illisible n'entre dans aucune fenêtre et reste visible telle quelle
    Et une réponse sans fenêtre de quota garde les fenêtres déjà vues

  Scénario: un en-tête d'authentification, d'identifiant ou de cookie n'est jamais retenu
    Étant donné une réponse qui porte une autorisation, un cookie, un identifiant de requête et un identifiant de compte
    Alors aucun de ces en-têtes ni aucune de leurs valeurs n'est gardé
    Et un en-tête de limite dont le nom contient « tokens » reste reconnu

  Scénario: les en-têtes de limite non reconnus sont gardés bornés
    Étant donné une réponse qui porte des en-têtes de limite que le moteur ne sait pas ranger
    Alors leur nom et une valeur courte sont gardés pour être montrés
    Et leur nombre et leur longueur sont bornés
    Et un en-tête sans rapport avec une limite est écarté

  Scénario: le moteur compte la consommation de la session par fournisseur et par modèle
    Étant donné des appels au modèle du principal et d'un sous-agent, sur deux modèles
    Alors chaque modèle a son nombre d'appels et ses jetons d'entrée, de sortie et de cache
    Et un usage absent ou illisible compte l'appel sans inventer de jetons
    Et les en-têtes d'une réponse reçue par le transport du fournisseur sont captés sans gêner l'appel

  Scénario: le moteur rend l'analytique du fournisseur au seul client qui la demande
    Étant donné un moteur qui a reçu des limites et compté des appels
    Quand un client demande l'analytique du fournisseur, y compris pendant un tour
    Alors il reçoit les fenêtres, les en-têtes non reconnus et la consommation, masqués
    Et un autre client ne reçoit rien
    Et un moteur qui n'offre pas cette lecture la refuse par un accusé négatif

  Scénario: la page range les fenêtres de quota et la consommation du fournisseur
    Étant donné une page qui reçoit l'analytique du fournisseur
    Alors elle donne pour chaque fenêtre la part utilisée, le restant et la remise à zéro en temps relatif
    Et la consommation de la session par modèle
    Et sans limite reçue elle le dit, sans rien inventer
    Et une fenêtre ou un compteur mal formé est écarté
    Et une autre session repart sans analytique

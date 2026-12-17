# language: fr
# Fournisseur du modèle tel que la page le montre : indicateur de la zone de saisie et panneau des quotas et de la consommation.
Fonctionnalité: Quotas et consommation du fournisseur dans la page
  À côté de l'indicateur de contexte, un second indicateur nomme le fournisseur du modèle de la session, avec la part
  utilisée de sa fenêtre la plus entamée. Un clic ouvre ses quotas, tels que le fournisseur les a annoncés ou que son
  point d'usage les a donnés, puis la consommation de la session par modèle. La page n'invente ni fenêtre ni chiffre :
  sans limite reçue, elle le dit. Dans les textes attendus, « … » tient la place d'un nombre qui dépend de l'heure.

  Scénario: la page range les fenêtres de quota et la consommation du fournisseur
    Étant donné un moteur réglé sur le modèle « openai/gpt-essai », avec ChatGPT et OpenCode Go connectés
    # « Sans chiffre » n'a rien à montrer et « Négative » est mal formée : la page n'affiche ni l'une ni l'autre.
    Et des limites annoncées par ChatGPT il y a 10 secondes :
      | fenêtre                    | unité    | utilisé | limite | restant | remise à zéro dans |
      | 5 heures                   | pourcent | 42,5    |        |         | 2 h 04             |
      | Requêtes (limite de débit) | requêtes |         | 60     | 15      | 40 s               |
      | Jetons (limite de débit)   | jetons   |         | 150000 | 149984  |                    |
      | Restant seul               | jetons   |         |        | 1200    |                    |
      | Sans chiffre               | jetons   |         |        |         |                    |
      | Négative                   | jetons   |         | -3     | 1       |                    |
    # Le dernier modèle annonce un nombre d'appels négatif : la page l'écarte.
    Et la consommation de la session chez ChatGPT :
      | modèle    | appels | entrée | sortie | cache lu |
      | gpt-essai | 3      | 1200   | 300    | 118000   |
      | gpt-autre | 1      | 10     | 5      | 0        |
      | mauvais   | -1     | 1      | 1      | 0        |
    Et l'interface ouverte sur la session
    Alors l'indicateur du fournisseur affiche « ChatGPT · 75 % »
    Quand j'ouvre le panneau du fournisseur
    Alors le panneau du fournisseur titre « Limites annoncées par le fournisseur · reçues il y a … s »
    Et le panneau du fournisseur montre ces fenêtres :
      | fenêtre                    | détail                                     |
      | 5 heures                   | 43 % utilisés · remise à zéro dans 2 h …   |
      | Requêtes (limite de débit) | 15 / 60 restantes · remise à zéro dans … s |
      | Jetons (limite de débit)   | 150 k / 150 k restants                     |
      | Restant seul               | 1,2 k restants                             |
    Et le panneau du fournisseur compte cette consommation :
      | modèle    | appels   | entrée  | dont cache lu | sortie |
      | gpt-essai | 3 appels | 119,2 k | 118 k         | 300    |
      | gpt-autre | 1 appel  | 10      | 0             | 5      |

  Scénario: le panneau du fournisseur dit qu'aucune limite n'est encore arrivée
    Étant donné un moteur réglé sur le modèle « openai/gpt-essai », avec ChatGPT et OpenCode Go connectés
    Et aucune limite ni consommation reçue des fournisseurs
    Et l'interface ouverte sur la session
    Quand j'ouvre le panneau du fournisseur
    Alors le panneau du fournisseur dit « Aucune limite reçue de ce fournisseur pour l’instant : elles apparaissent après le premier appel, si le fournisseur les envoie. »
    Et le panneau du fournisseur dit « Aucun appel à ce fournisseur depuis le lancement du moteur. »
    Et l'indicateur du fournisseur affiche « ChatGPT »

  Scénario: la page montre les fenêtres d'OpenCode Go, leur source et une limite atteinte
    Étant donné un moteur réglé sur le modèle « opencode-go/deepseek-v4.1-flash », avec ChatGPT et OpenCode Go connectés
    # « Hors bornes » donne une part négative : la page l'écarte.
    Et le point d'usage d'OpenCode Go lu il y a 20 secondes :
      | fenêtre     | utilisé | remise à zéro dans | état            |
      | 5 heures    | 30      | 4 h 59             |                 |
      | Semaine     | 100     | 4 jours            | limite atteinte |
      | Mois        | 50      | 15 jours           |                 |
      | Hors bornes | -4      |                    |                 |
    Et l'interface ouverte sur la session
    Alors l'indicateur du fournisseur affiche « OpenCode Go · 100 % »
    Quand j'ouvre le panneau du fournisseur
    Alors le panneau du fournisseur titre « Point d’usage du fournisseur · lu il y a … s »
    Et le panneau du fournisseur montre ces fenêtres :
      | fenêtre                   | détail                                      |
      | 5 heures                  | 30 % utilisés · remise à zéro dans 4 h …    |
      | Semaine · limite atteinte | 100 % utilisés · remise à zéro dans 4 jours |
      | Mois                      | 50 % utilisés · remise à zéro dans 15 jours |

  Scénario: le panneau d'OpenCode Go dit pourquoi ses quotas manquent
    Étant donné un moteur réglé sur le modèle « opencode-go/deepseek-v4.1-flash », avec ChatGPT et OpenCode Go connectés
    Et le point d'usage d'OpenCode Go lu il y a 20 secondes, sans fenêtre : « Quotas indisponibles : hors abonnement »
    Et l'interface ouverte sur la session
    Quand j'ouvre le panneau du fournisseur
    Alors le panneau du fournisseur titre « Point d’usage du fournisseur · lu il y a … s »
    Et le panneau du fournisseur dit « Quotas indisponibles : hors abonnement »
    Et l'indicateur du fournisseur affiche « OpenCode Go »

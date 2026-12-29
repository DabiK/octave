# language: fr
# Fournisseur du modèle tel que la page le montre : indicateur de la zone de saisie et panneau des quotas et de la consommation.
Fonctionnalité: Quotas et consommation du fournisseur dans la page
  À côté de l'indicateur de contexte, un second indicateur nomme le fournisseur du modèle de la session, avec la part
  utilisée de sa fenêtre la plus entamée ou, pour ChatGPT, les parts sur cinq heures et la semaine si elles sont connues.
  Un clic ouvre ses quotas, tels que le fournisseur les a annoncés ou que son point d’usage les a donnés, puis la consommation de la session par modèle. La page n'invente ni fenêtre ni chiffre :
  sans limite reçue, elle le dit. Dans les textes attendus, « … » tient la place d'un nombre qui dépend de l'heure.

  Scénario: la page range les fenêtres de quota et la consommation du fournisseur
    Étant donné un moteur réglé sur le modèle « openai/gpt-essai », avec ChatGPT et OpenCode Go connectés
    # « Sans chiffre » n'a rien à montrer et « Négative » est mal formée : la page n'affiche ni l'une ni l'autre.
    Et des limites annoncées par ChatGPT il y a 10 secondes :
      | fenêtre                    | unité    | utilisé | limite | restant | remise à zéro dans |
      | 5 hours                    | pourcent | 42,5    |        |         | 2 h 04             |
      | Requests (rate limit)      | requêtes |         | 60     | 15      | 40 s               |
      | Tokens (rate limit)        | jetons   |         | 150000 | 149984  |                    |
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
    Alors l'indicateur du fournisseur affiche « ChatGPT »
    Quand j'ouvre le panneau du fournisseur
    Alors le panneau du fournisseur titre « Provider limits · received … s ago »
    Et le panneau du fournisseur montre ces fenêtres :
      | fenêtre                    | détail                                     |
      | 5 hours                    | 43% used · resets in 2 h …                 |
      | Requests (rate limit)      | 15 / 60 remaining · resets in … s          |
      | Tokens (rate limit)        | 150 k / 150 k remaining                    |
      | Restant seul               | 1.2 k remaining                            |
    Et le panneau du fournisseur compte cette consommation :
      | modèle    | appels   | entrée  | dont cache lu | sortie |
      | gpt-essai | 3 calls  | 119.2 k | 118 k         | 300    |
      | gpt-autre | 1 call   | 10      | 0             | 5      |

  Scénario: l'indicateur ChatGPT distingue la semaine et les cinq heures des limites de débit
    Étant donné un moteur réglé sur le modèle « openai/gpt-essai », avec ChatGPT et OpenCode Go connectés
    Et des limites annoncées par ChatGPT il y a 10 secondes :
      | fenêtre               | id              | unité    | minutes | utilisé | limite | restant | remise à zéro dans |
      | Week                  | codex:secondary | pourcent | 10080   | 61      |        |         | 3 jours            |
      | 5 hours               | codex:primary   | pourcent | 300     | 24      |        |         | 2 h 04             |
      | Requests (rate limit) | requests        | requêtes |         |         | 100    | 1       |                    |
    Et l'interface ouverte sur la session
    Alors l'indicateur du fournisseur affiche « ChatGPT · 5h 24% · Week 61% »
    Quand j'ouvre le panneau du fournisseur
    Alors le panneau du fournisseur propose de gérer les quotas dans ChatGPT
    Et le panneau du fournisseur montre ces fenêtres :
      | fenêtre               | détail                      |
      | 5 hours               | 24% used · resets in 2 h …  |
      | Week                  | 61% used · resets in 3 days |
      | Requests (rate limit) | 1 / 100 remaining           |

  Scénario: les quotas du compte précédent disparaissent même quand la session reste au repos
    Étant donné un moteur réglé sur le modèle « openai/gpt-essai », avec ChatGPT et OpenCode Go connectés
    Et une page dont on peut avancer l'horloge
    Et des limites annoncées par ChatGPT il y a 10 secondes :
      | fenêtre | id              | unité    | minutes | utilisé |
      | Week    | codex:secondary | pourcent | 10080   | 61      |
    Et l'interface ouverte sur la session
    Quand j'ouvre le panneau du fournisseur
    Alors l'indicateur du fournisseur affiche « ChatGPT · Week 61% »
    Quand une autre session change le compte ChatGPT et que 31 secondes passent
    Alors l'indicateur du fournisseur affiche « ChatGPT »
    Et le panneau du fournisseur dit « Check ChatGPT for weekly and 5-hour limits where applicable. »

  Scénario: le panneau du fournisseur donne accès aux quotas ChatGPT avant le premier appel
    Étant donné un moteur réglé sur le modèle « openai/gpt-essai », avec ChatGPT et OpenCode Go connectés
    Et aucune limite ni consommation reçue des fournisseurs
    Et l'interface ouverte sur la session
    Quand j'ouvre le panneau du fournisseur
    Alors le panneau du fournisseur propose de gérer les quotas dans ChatGPT
    Et le panneau du fournisseur dit « Check ChatGPT for weekly and 5-hour limits where applicable. »
    Et le panneau du fournisseur dit « No calls to this provider since engine startup. »
    Et l'indicateur du fournisseur affiche « ChatGPT »

  Scénario: la page montre les fenêtres d'OpenCode Go, leur source et une limite atteinte
    Étant donné un moteur réglé sur le modèle « opencode-go/deepseek-v4.1-flash », avec ChatGPT et OpenCode Go connectés
    # « Hors bornes » donne une part négative : la page l'écarte.
    Et le point d'usage d'OpenCode Go lu il y a 20 secondes :
      | fenêtre     | utilisé | remise à zéro dans | état            |
      | 5 hours     | 30      | 4 h 59             |                 |
      | Week        | 100     | 4 jours            | limite atteinte |
      | Month       | 50      | 15 jours           |                 |
      | Hors bornes | -4      |                    |                 |
    Et l'interface ouverte sur la session
    Alors l'indicateur du fournisseur affiche « OpenCode Go · 100% »
    Quand j'ouvre le panneau du fournisseur
    Alors le panneau du fournisseur titre « Provider usage endpoint · read … s ago »
    Et le panneau du fournisseur montre ces fenêtres :
      | fenêtre                   | détail                                      |
      | 5 hours                   | 30% used · resets in 4 h …                  |
      | Week · limit reached      | 100% used · resets in 4 days                |
      | Month                     | 50% used · resets in 15 days                |

  Scénario: le panneau d'OpenCode Go dit pourquoi ses quotas manquent
    Étant donné un moteur réglé sur le modèle « opencode-go/deepseek-v4.1-flash », avec ChatGPT et OpenCode Go connectés
    Et le point d'usage d'OpenCode Go lu il y a 20 secondes, sans fenêtre : « Quotas unavailable: outside subscription »
    Et l'interface ouverte sur la session
    Quand j'ouvre le panneau du fournisseur
    Alors le panneau du fournisseur titre « Provider usage endpoint · read … s ago »
    Et le panneau du fournisseur dit « Quotas unavailable: outside subscription »
    Et l'indicateur du fournisseur affiche « OpenCode Go »

  Scénario: une limite conservée affiche son âge depuis sa réception initiale
    Étant donné un moteur réglé sur le modèle « openai/gpt-essai », avec ChatGPT et OpenCode Go connectés
    Et des limites annoncées par ChatGPT il y a 10 secondes :
      | fenêtre | unité    | utilisé | âge   |
      | 5 hours | pourcent | 20      |       |
      | Week    | pourcent | 99      | 250 s |
    Et l'interface ouverte sur la session
    Quand j'ouvre le panneau du fournisseur
    Alors le panneau du fournisseur montre ces fenêtres :
      | fenêtre | détail                        |
      | 5 hours | 20% used                      |
      | Week    | 99% used · received 4 min ago |

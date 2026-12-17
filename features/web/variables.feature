# language: fr
# Vue Variables de la page : les variables Python de chaque agent, relues au repos et suivies en direct pendant un tour.
Fonctionnalité: Variables Python des agents
  L'onglet Variables montre les variables du Python d'un agent : nom, type, taille et aperçu, puis le contenu d'une
  variable au clic. Au repos, la page les relit à la demande. Pendant un tour, la liste suit les cellules de l'agent
  et un point repère ce qui est nouveau ou a changé depuis l'instantané précédent.

  Scénario: la page range les variables lues par agent
    Étant donné le Python de la session qui contient :
      | nom      | type | aperçu            |
      | fichiers | list | <14 éléments> […] |
      | notes    | dict | <2 éléments> {…}  |
    Et le Python du worker « revue » qui contient :
      | nom        | type | aperçu |
      | trouvaille | int  | 42     |
    Et l'interface ouverte sur la session
    Quand j'ouvre la vue des variables
    Alors le panneau des variables montre :
      | nom      | type | taille      | aperçu            |
      | fichiers | list | 14 éléments | <14 éléments> […] |
      | notes    | dict | 2 clés      | <2 éléments> {…}  |
    Quand j'ouvre la variable « fichiers »
    Alors le détail de la variable « fichiers » est ouvert, de type « list · 14 éléments »
    Quand je relis les variables
    Alors aucune variable n'est ouverte dans le panneau des variables
    Quand je choisis le Python de « revue »
    Alors le panneau des variables montre :
      | nom        | type | taille | aperçu |
      | trouvaille | int  |        | 42     |

  Scénario: la page repère les variables nouvelles ou modifiées depuis l'instantané précédent
    Étant donné le Python de la session qui contient :
      | nom      | type | aperçu |
      | compteur | int  | 1      |
    Et un tour de la session qui reste ouvert entre ses cellules
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Compte »
    Alors le fil montre mon message « Compte »
    Quand j'ouvre la vue des variables
    Alors le panneau des variables suit le tour et attend la prochaine cellule
    Quand une cellule de la session change ces variables :
      | nom      | type | aperçu |
      | compteur | int  | 2      |
    Alors le panneau des variables montre :
      | nom      | type | taille | aperçu |
      | compteur | int  |        | 2      |
    Et le panneau des variables ne repère aucune variable
    Quand une cellule de la session change ces variables :
      | nom      | type | aperçu              |
      | compteur | int  | 3                   |
      | nouveau  | list | <2 éléments> [1, 2] |
    Alors le panneau des variables repère « compteur » et « nouveau » comme nouvelles ou modifiées
    Et le panneau des variables annonce un instantané de 2 noms dont 2 nouveaux ou modifiés
    Quand une cellule de la session change ces variables :
      | nom      | type  | aperçu |
      | compteur | float | 3      |
    Alors le panneau des variables repère seulement « compteur » comme nouvelle ou modifiée
    Quand la session termine le tour resté ouvert
    Alors le panneau des variables ne repère aucune variable
    Et le panneau des variables montre :
      | nom      | type  | taille     | aperçu              |
      | compteur | float |            | 3                   |
      | nouveau  | list  | 2 éléments | <2 éléments> [1, 2] |

  Scénario: un instantané en direct garde ouvert le détail lu au repos
    Étant donné le Python de la session qui contient :
      | nom      | type | aperçu |
      | compteur | int  | 1      |
    Et un tour de la session qui reste ouvert entre ses cellules
    Et l'interface ouverte sur la session
    Quand j'ouvre la vue des variables
    Et j'ouvre la variable « compteur »
    Et j'envoie le message « Compte » depuis le fil
    Et j'ouvre la vue des variables
    Alors le panneau des variables suit le tour et attend la prochaine cellule
    Quand une cellule de la session change ces variables :
      | nom      | type | aperçu |
      | compteur | int  | 2      |
    Alors le panneau des variables repère seulement « compteur » comme nouvelle ou modifiée
    Et le détail de la variable « compteur » montre toujours « 1 », lu avant le tour

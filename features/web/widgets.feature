# language: fr
# Widgets épinglés : nommés par leur titre, un seul affiché à la fois, à la largeur de leur contenu, réduits sans être déformés.
Fonctionnalité: Widgets épinglés
  Les widgets épinglés, par l'agent ou par la personne, vivent dans un panneau en haut à droite du fil. Une rangée
  d'onglets les nomme par leur titre, deux titres identiques étant numérotés. Le panneau n'en montre qu'un, celui
  qu'on choisit ; un widget nouvellement épinglé s'y affiche. Le panneau prend la largeur que réclame le contenu du
  widget affiché : un contenu plus large que le panneau d'origine l'élargit, dans la place que laisse le fil, et
  au-delà il est réduit en entier plutôt que coupé. Le bord gauche du panneau réduit ou ragrandit le widget, à la
  souris ou aux flèches du clavier, sans en changer les proportions : le contenu garde sa mise en page. La taille
  choisie reste dans ce navigateur ; un double-clic sur le bord revient à la taille d'origine.

  Scénario: le plein écran conserve la saisie dans le fil et la taille du widget épinglé au retour
    Étant donné l'agent qui a montré le widget « Notes » avec un champ de texte
    Et l'interface ouverte sur la session
    Quand je saisis « Bonjour » dans le widget « Notes »
    Et je mets le widget « Notes » en plein écran
    Alors le widget « Notes » occupe tout l'écran
    Et le widget « Notes » contient la saisie « Bonjour »
    Quand je quitte le plein écran du widget « Notes »
    Alors le fil montre le widget « Notes »
    Et le widget « Notes » contient la saisie « Bonjour »
    Quand j'épingle le widget « Notes » du fil
    Et j'appuie 2 fois sur la flèche droite du clavier, sur le bord des widgets épinglés
    Alors les widgets épinglés sont à 90 %
    Quand je mets le widget « Notes » en plein écran
    Alors le widget « Notes » occupe tout l'écran
    Quand je saisis « Suite » dans le widget « Notes »
    Et je quitte le plein écran du widget « Notes »
    Alors le panneau des widgets épinglés montre seulement le widget « Notes »
    Et les widgets épinglés sont à 90 %
    Et le widget « Notes » contient la saisie « Suite »

  Scénario: un widget épinglé plus large que le panneau s'y montre en entier, et se réduit sans être déformé
    Étant donné l'agent qui a épinglé le widget « Grille » d'un bloc de 700 pixels de large sur 280 de haut
    Et l'interface ouverte sur la session
    Quand la fenêtre passe à 1600 pixels de large
    Alors le panneau des widgets épinglés est ouvert
    Et le widget épinglé montre son bloc en entier, à 700 pixels de large sur 280 de haut
    Et les widgets épinglés sont à 100 %
    Quand la fenêtre passe à 1152 pixels de large
    Et j'ouvre la vue des cellules
    Alors le widget épinglé montre son bloc en entier, à 400 pixels de large sur 160 de haut, moins la gouttière de défilement
    Quand je ferme le panneau de session
    Et la fenêtre passe à 900 pixels de large
    Alors le widget épinglé montre son bloc en entier, à 548 pixels de large sur 219 de haut, moins la gouttière de défilement
    Quand la fenêtre passe à 1600 pixels de large
    Et je tire le bord des widgets épinglés de 210 pixels vers la droite
    Alors le widget épinglé montre son bloc en entier, à 490 pixels de large sur 196 de haut
    Et les widgets épinglés sont à 70 %
    Quand j'appuie 2 fois sur la flèche gauche du clavier, sur le bord des widgets épinglés
    Alors les widgets épinglés sont à 80 %
    Et le widget épinglé montre son bloc en entier, à 560 pixels de large sur 224 de haut
    Quand je rouvre l'adresse simple de la page dans un nouvel onglet
    Alors le panneau des widgets épinglés est ouvert
    Et le widget épinglé montre son bloc en entier, à 560 pixels de large sur 224 de haut
    Quand je double-clique sur le bord des widgets épinglés
    Alors le widget épinglé montre son bloc en entier, à 700 pixels de large sur 280 de haut
    Et les widgets épinglés sont à 100 %

  Scénario: un widget de texte garde ses lignes quand on le réduit
    Étant donné l'agent qui a épinglé le widget « Notes » d'un texte de 80 mots
    Et l'interface ouverte sur la session
    Quand la fenêtre passe à 1600 pixels de large
    Alors le panneau des widgets épinglés est ouvert
    Et le texte du widget épinglé, mis en page sur 464 pixels, s'affiche sur 464 pixels de large
    Quand je tire le bord des widgets épinglés de 116 pixels vers la droite
    Alors le texte du widget épinglé, mis en page sur 464 pixels, s'affiche sur 348 pixels de large
    Et les widgets épinglés sont à 75 %

  Scénario: les widgets épinglés se choisissent par leur nom, un seul à la fois
    Étant donné l'agent qui a épinglé les widgets :
      | Suivi  |
      | Notes  |
      | Widget |
      | Widget |
    Et l'interface ouverte sur la session
    Alors le panneau des widgets épinglés est ouvert
    Et les onglets des widgets épinglés sont, dans l'ordre :
      | Suivi      |
      | Notes      |
      | Widget     |
      | Widget (2) |
    Et le panneau des widgets épinglés montre seulement le widget « Widget (2) »
    Quand je choisis le widget épinglé « Suivi »
    Alors le panneau des widgets épinglés montre seulement le widget « Suivi »
    Quand j'appuie sur la flèche droite du clavier, sur les onglets des widgets épinglés
    Alors le panneau des widgets épinglés montre seulement le widget « Notes »
    Quand je ramène le widget épinglé « Notes » dans le fil
    Alors les onglets des widgets épinglés sont, dans l'ordre :
      | Suivi      |
      | Widget     |
      | Widget (2) |
    Et le panneau des widgets épinglés montre seulement le widget « Suivi »
    Et l'onglet du widget épinglé « Suivi » a le focus
    Et le fil montre le widget « Notes »
    Quand l'agent épingle le widget « Carte »
    Alors le panneau des widgets épinglés montre seulement le widget « Carte »

  Scénario: un widget ramené dans le fil sitôt affiché laisse le focus à l'onglet qui le remplace
    Étant donné l'agent qui a épinglé les widgets :
      | Suivi |
      | Notes |
    Et l'interface ouverte sur la session
    Alors le panneau des widgets épinglés montre seulement le widget « Notes »
    Quand je choisis le widget épinglé « Suivi »
    Alors le panneau des widgets épinglés montre seulement le widget « Suivi »
    Quand je choisis le widget épinglé « Notes » et le ramène dans le fil dès qu'il s'affiche
    Alors les onglets des widgets épinglés sont, dans l'ordre :
      | Suivi |
    Et le panneau des widgets épinglés montre seulement le widget « Suivi »
    Et l'onglet du widget épinglé « Suivi » a le focus
    Et le fil montre le widget « Notes »

  Scénario: un onglet choisi sitôt un nouveau widget épinglé reste choisi
    Étant donné l'agent qui a épinglé les widgets :
      | Suivi |
      | Notes |
    Et l'interface ouverte sur la session
    Alors le panneau des widgets épinglés montre seulement le widget « Notes »
    Quand l'agent épingle le widget « Carte » et je choisis « Suivi » dès que le nouvel onglet apparaît
    Alors les onglets des widgets épinglés sont, dans l'ordre :
      | Suivi |
      | Notes |
      | Carte |
    Et le panneau des widgets épinglés montre seulement le widget « Suivi »

  Scénario: un onglet choisi avant que toute la page soit redessinée reste choisi
    Étant donné l'agent qui a épinglé les widgets :
      | Suivi |
      | Notes |
    Et l'interface ouverte sur la session
    Alors le panneau des widgets épinglés montre seulement le widget « Notes »
    Quand l'agent épingle le widget « Carte » et je choisis « Suivi » avant que toute la page soit redessinée
    Alors les onglets des widgets épinglés sont, dans l'ordre :
      | Suivi |
      | Notes |
      | Carte |
    Et le panneau des widgets épinglés montre seulement le widget « Suivi »

  Scénario: le widget choisi reste affiché quand la connexion revient
    Étant donné une connexion entre la page et le moteur qui peut tomber
    Et l'agent qui a épinglé les widgets :
      | Suivi |
      | Notes |
    Et l'interface ouverte sur la session
    Alors le panneau des widgets épinglés montre seulement le widget « Notes »
    Quand je choisis le widget épinglé « Suivi »
    Et la connexion au moteur tombe
    Alors le bandeau de connexion dit « Lost connection to the engine »
    Quand le moteur redevient joignable
    Alors le bandeau de connexion a disparu
    Et le panneau des widgets épinglés montre seulement le widget « Suivi »

  Scénario: le widget choisi reste affiché quand les widgets reviennent un par un après une coupure
    Étant donné une connexion entre la page et le moteur qui peut tomber
    Et l'agent qui a épinglé les widgets :
      | Suivi |
      | Notes |
      | Carte |
    Et l'interface ouverte sur la session
    Alors le panneau des widgets épinglés montre seulement le widget « Carte »
    Quand je choisis le widget épinglé « Suivi »
    Alors le panneau des widgets épinglés montre seulement le widget « Suivi »
    Quand la connexion au moteur tombe
    Alors le bandeau de connexion dit « Lost connection to the engine »
    Quand le moteur redevient joignable, sans renvoyer encore ses widgets
    Alors aucun widget n'est épinglé
    Quand le moteur renvoie le widget « Suivi »
    Alors les onglets des widgets épinglés sont, dans l'ordre :
      | Suivi |
    Quand le moteur renvoie le widget « Notes »
    Alors les onglets des widgets épinglés sont, dans l'ordre :
      | Suivi |
      | Notes |
    Quand le moteur renvoie le widget « Carte »
    Alors les onglets des widgets épinglés sont, dans l'ordre :
      | Suivi |
      | Notes |
      | Carte |
    Et le panneau des widgets épinglés montre seulement le widget « Suivi »

  Scénario: un panneau de widgets fermé reste fermé quand les widgets reviennent un par un après une coupure
    Étant donné une connexion entre la page et le moteur qui peut tomber
    Et l'agent qui a épinglé les widgets :
      | Suivi |
      | Notes |
    Et l'interface ouverte sur la session
    Alors le panneau des widgets épinglés montre seulement le widget « Notes »
    Quand je ferme le panneau des widgets épinglés
    Alors le panneau des widgets épinglés est fermé
    Quand la connexion au moteur tombe
    Alors le bandeau de connexion dit « Lost connection to the engine »
    Quand le moteur redevient joignable, sans renvoyer encore ses widgets
    Alors aucun widget n'est épinglé
    Quand le moteur renvoie le widget « Suivi »
    Alors le bouton des widgets épinglés dit « Widgets · 1 »
    Quand le moteur renvoie le widget « Notes »
    Alors le bouton des widgets épinglés dit « Widgets · 2 »
    Et le panneau des widgets épinglés est fermé

  Scénario: l'épinglage choisi dans la page tient après une coupure
    Étant donné une connexion entre la page et le moteur qui peut tomber
    Et l'agent qui a épinglé les widgets :
      | Suivi |
      | Notes |
    Et l'agent qui a montré le widget « Carte » affichant « Paris »
    Et l'interface ouverte sur la session
    Alors le panneau des widgets épinglés montre seulement le widget « Notes »
    Quand je ramène le widget épinglé « Notes » dans le fil
    Et je ferme le panneau des widgets épinglés
    Et j'épingle le widget « Carte » du fil
    Alors le panneau des widgets épinglés montre seulement le widget « Carte »
    Quand la connexion au moteur tombe
    Alors le bandeau de connexion dit « Lost connection to the engine »
    Quand le moteur redevient joignable, sans renvoyer encore ses widgets
    Alors aucun widget n'est épinglé
    Quand le moteur renvoie le widget « Suivi »
    Et le moteur renvoie le widget « Notes »
    Alors le fil montre le widget « Notes »
    Quand le moteur renvoie le widget « Carte »
    Alors le panneau des widgets épinglés montre seulement le widget « Carte »
    Et les onglets des widgets épinglés sont, dans l'ordre :
      | Carte |
      | Suivi |

  Scénario: l'onglet du widget affiché reste en vue quand les onglets débordent
    Étant donné l'agent qui a épinglé les widgets :
      | Tableau de bord des workers   |
      | Suivi des lots en cours       |
      | Carte des agents et des liens |
      | Notes de la session           |
      | Coûts par fournisseur         |
      | Journal des erreurs du lot    |
    Et l'interface ouverte sur la session
    Alors le panneau des widgets épinglés est ouvert
    Et le panneau des widgets épinglés montre seulement le widget « Journal des erreurs du lot »
    Et l'onglet du widget épinglé « Journal des erreurs du lot » est en vue

  Scénario: un widget ouvert avant la reprise revient vivant à sa place dans le fil
    Étant donné une session passée « Suivi ouvert » du dossier « projet », qui a exécuté une cellule, montré dessous le widget « Suivi » affichant « Compteur : 3 », puis répondu « Trois. »
    Et la session de la page reprend la session « Suivi ouvert » avec ce widget rouvert
    Et l'interface ouverte sur la session
    Alors le fil d'avant la reprise montre le widget « Suivi » sous la cellule 1
    Et le widget « Suivi » d'avant la reprise affiche « Compteur : 3 »
    Et le fil après la reprise ne montre pas d'autre widget « Suivi »

  Scénario: un widget épinglé avant la reprise revient dans le panneau des widgets
    Étant donné une session passée « Suivi épinglé » du dossier « projet », qui a exécuté une cellule, montré dessous le widget « Suivi » épinglé affichant « Compteur : 3 », puis répondu « Trois. »
    Et la session de la page reprend la session « Suivi épinglé » avec ce widget rouvert
    Et l'interface ouverte sur la session
    Alors le panneau des widgets épinglés est ouvert
    Et le bouton des widgets épinglés dit « Widgets · 1 »
    Et le panneau des widgets épinglés montre seulement le widget « Suivi »
    Et le widget épinglé « Suivi » affiche « Compteur : 3 »
    Et le fil d'avant la reprise montre le widget « Suivi » épinglé à droite du fil

  Scénario: un widget fermé avant la reprise reste un repère inerte
    Étant donné une session passée « Suivi fermé » du dossier « projet », qui a exécuté une cellule, montré dessous le widget « Suivi » affichant « Compteur : 3 », puis répondu « Trois. »
    Et la session de la page reprend la session « Suivi fermé » sans rouvrir ce widget
    Et l'interface ouverte sur la session
    Alors le repère inerte du widget « Suivi » dit « no longer open in this session »

  Scénario: un widget fermé par l'agent dans une session non reprise n'est plus ouvert après rechargement
    Étant donné l'agent qui a montré le widget « Suivi » affichant « Compteur : 3 »
    Et l'interface ouverte sur la session
    Quand l'agent ferme le widget « Suivi »
    Alors le repère inerte du widget « Suivi » dit « closed by the agent »
    Quand je recharge la page du fil
    Alors le repère inerte du widget « Suivi » dit « no longer open in this session »

  Scénario: une session passée relue dit que le widget n'est pas dans son journal
    Étant donné une session passée « Suivi relu » du dossier « projet », qui a exécuté une cellule, montré dessous le widget « Suivi » affichant « Compteur : 3 », puis répondu « Trois. »
    Et l'interface ouverte sur la session
    Quand je déplie le dossier « projet » dans la liste des sessions
    Et j'ouvre la session « Suivi relu » dans la liste des sessions
    Alors la session passée « Suivi relu » montre le repère inerte du widget « Suivi » disant « content is not stored in the log. Resume the session to restore widgets that were open at the last save »

  Scénario: un widget repris puis fermé par l'agent le dit à sa place, une seule fois
    Étant donné une session passée « Suivi refermé » du dossier « projet », qui a exécuté une cellule, montré dessous le widget « Suivi » affichant « Compteur : 3 », puis répondu « Trois. »
    Et la session de la page reprend la session « Suivi refermé » avec ce widget rouvert
    Et l'interface ouverte sur la session
    Quand l'agent ferme le widget « Suivi »
    Alors le fil d'avant la reprise montre le repère inerte du widget « Suivi » sous la cellule 1
    Et le repère inerte du widget « Suivi » dit « closed by the agent »
    Et le fil ne montre qu'une fois le repère inerte du widget « Suivi »

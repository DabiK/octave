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

  Scénario: un widget épinglé plus large que le panneau s'y montre en entier, et se réduit sans être déformé
    Étant donné l'agent qui a épinglé le widget « Grille » d'un bloc de 700 pixels de large sur 280 de haut
    Et l'interface ouverte sur la session
    Quand la fenêtre passe à 1600 pixels de large
    Alors le panneau des widgets épinglés est ouvert
    Et le widget épinglé montre son bloc en entier, à 700 pixels de large sur 280 de haut
    Et les widgets épinglés sont à 100 %
    Quand la fenêtre passe à 900 pixels de large
    Alors le widget épinglé montre son bloc en entier, à 548 pixels de large sur 219 de haut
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

  Scénario: le widget choisi reste affiché quand la connexion revient
    Étant donné une connexion entre la page et le moteur qui peut tomber
    Et l'agent qui a épinglé les widgets :
      | Suivi |
      | Notes |
    Et l'interface ouverte sur la session
    Quand je choisis le widget épinglé « Suivi »
    Et la connexion au moteur tombe
    Et le moteur redevient joignable
    Alors le bandeau de connexion a disparu
    Et le panneau des widgets épinglés montre seulement le widget « Suivi »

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

# language: fr
# App de bureau sous macOS : ses boutons (fermer, réduire, agrandir) se posent sur la page, sans barre de titre au-dessus.
Fonctionnalité: Fenêtre sans barre de titre
  Sous macOS, la page occupe toute la fenêtre. Elle laisse la place aux boutons de la fenêtre dans son coin, sans ajouter
  de ligne au-dessus d'une session, et la fenêtre se déplace par le haut de la page. Dans un navigateur, rien ne change.

  Scénario: les boutons de la fenêtre partagent la ligne du titre de la session
    Étant donné une fenêtre de bureau sans barre de titre
    Et l'interface ouverte sur la session
    Alors la commande de la barre latérale et le titre de la session sont à la hauteur des boutons de la fenêtre
    Et rien ne passe sous les boutons de la fenêtre
    Et la fenêtre se déplace par le haut de la page, hors de ses commandes
    Quand je replie la barre des conversations
    Alors la commande de la barre latérale et le titre de la session sont à la hauteur des boutons de la fenêtre
    Et rien ne passe sous les boutons de la fenêtre
    Et la fenêtre se déplace par le haut de la page, hors de ses commandes
    Et aucun trait ne borde la barre des conversations repliée
    Quand j'ouvre la vue des cellules
    Et j'agrandis le panneau de session
    Alors rien ne passe sous les boutons de la fenêtre
    Et la fenêtre se déplace par le haut de la page, hors de ses commandes

  Scénario: une fenêtre étroite garde la place des boutons sans barre latérale
    Étant donné une fenêtre de bureau sans barre de titre
    Et l'interface ouverte sur la session
    Quand la fenêtre passe à 640 pixels de large
    Alors rien ne passe sous les boutons de la fenêtre
    Et la fenêtre se déplace par le haut de la page, hors de ses commandes
    Quand j'ouvre la vue des cellules
    Alors rien ne passe sous les boutons de la fenêtre

  Plan du Scénario: la page « <page> » laisse la place aux boutons de la fenêtre
    Étant donné une fenêtre de bureau sans barre de titre
    Et l'interface ouverte sur la session
    Quand j'ouvre la page « <page> » de la fenêtre
    Alors rien ne passe sous les boutons de la fenêtre
    Et la fenêtre se déplace par le haut de la page, hors de ses commandes
    Quand la fenêtre passe à 640 pixels de large
    Alors rien ne passe sous les boutons de la fenêtre
    Et la fenêtre se déplace par le haut de la page, hors de ses commandes

    Exemples:
      | page         |
      | accueil      |
      | réglages     |
      | plugins      |
      | introduction |

  Scénario: le premier lancement laisse la place aux boutons de la fenêtre
    Étant donné une fenêtre de bureau sans barre de titre
    Et un moteur dont aucun fournisseur n'est connecté
    Quand j'ouvre l'interface pour un premier lancement
    Alors la bienvenue présente Octave
    Et rien ne passe sous les boutons de la fenêtre
    Et la fenêtre se déplace par le haut de la page, hors de ses commandes

  Scénario: la conversation d'un bot et son panneau laissent la place aux boutons de la fenêtre
    Étant donné une fenêtre de bureau sans barre de titre
    Et le bot « Nestor » qui travaille depuis deux semaines
    Et l'interface ouverte sur la session
    Quand j'ouvre le bot « Nestor »
    Alors la conversation du bot « Nestor » est ouverte
    Quand je replie la barre des conversations
    Alors rien ne passe sous les boutons de la fenêtre
    Et la fenêtre se déplace par le haut de la page, hors de ses commandes
    Quand j'ouvre la vue « Goals » du bot
    Et la fenêtre passe à 640 pixels de large
    Alors la vue « Goals » du bot est affichée
    Et rien ne passe sous les boutons de la fenêtre
    Et la fenêtre se déplace par le haut de la page, hors de ses commandes

  Scénario: une session passée laisse la place aux boutons de la fenêtre
    Étant donné une fenêtre de bureau sans barre de titre
    Et une session passée « Teste le parseur » du dossier « projet », qui a répondu « Tout passe. »
    Et l'interface ouverte sur la session
    Quand je déplie le dossier « projet » dans la liste des sessions
    Et j'ouvre la session « Teste le parseur » dans la liste des sessions
    Alors la session passée « Teste le parseur » montre la réponse « Tout passe. »
    Quand je replie la barre des conversations
    Alors rien ne passe sous les boutons de la fenêtre
    Et la fenêtre se déplace par le haut de la page, hors de ses commandes

  Scénario: le bandeau de connexion laisse la place aux boutons de la fenêtre
    Étant donné une fenêtre de bureau sans barre de titre
    Et une connexion entre la page et le moteur qui peut tomber
    Et l'interface ouverte sur la session
    Quand je replie la barre des conversations
    Et la connexion au moteur tombe
    Alors le bandeau de connexion dit « Lost connection to the engine »
    Et rien ne passe sous les boutons de la fenêtre
    Et la fenêtre se déplace par le haut de la page, hors de ses commandes

  Scénario: sur une page sans en-tête, le bandeau de connexion se place plus bas que les boutons de la fenêtre
    Étant donné une fenêtre de bureau sans barre de titre
    Et une connexion entre la page et le moteur qui peut tomber
    Et l'interface ouverte sur la session
    Quand j'ouvre la page « réglages » de la fenêtre
    Et je replie la barre des conversations
    Et la connexion au moteur tombe
    Alors le bandeau de connexion dit « Lost connection to the engine »
    Et le bandeau de connexion garde sa marge ordinaire sous les boutons de la fenêtre
    Et rien ne passe sous les boutons de la fenêtre

  Scénario: une page en échec laisse la place aux boutons de la fenêtre
    Étant donné une fenêtre de bureau sans barre de titre
    Et l'interface ouverte sur la session
    Quand la page de la fenêtre échoue en entier
    Alors rien ne passe sous les boutons de la fenêtre
    Et la fenêtre se déplace par le haut de la page, hors de ses commandes

  Scénario: dans un navigateur, la page ne réserve aucune place
    Étant donné l'interface ouverte sur la session
    Alors la page ne réserve aucune place à des boutons de fenêtre

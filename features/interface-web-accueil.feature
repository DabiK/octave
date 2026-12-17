# language: fr
Fonctionnalité: Accueil, choix du dossier et sessions récentes dans l'interface web
  Le lanceur de l'interface supervise un moteur par session. La page lit sur l'accueil les dossiers et les sessions
  tirés des journaux, et lance ou reprend une session dans un dossier choisi. Chaque page ne joint que son moteur.

  Scénario: l'accueil liste les dossiers et les sessions récents tirés des journaux
    Étant donné deux dossiers ouverts, dont l'un a une session avec un premier message
    Quand la page lit l'accueil
    Alors elle voit les deux dossiers, leur nombre de sessions, et la session titrée par son premier message
    Et le fichier des dossiers est privé

  Scénario: Le même navigateur rouvre une adresse simple tant que le lanceur et le moteur vivent
    Quand je rouvre l’adresse sans fragment dans un autre onglet après un premier accès autorisé
    Alors je retrouve le même moteur sans réutiliser la clé initiale et chaque page a son propre secret
    Et le droit de réouverture ne vaut ni pour une autre origine, ni pour un autre moteur, ni après redémarrage

  Scénario: Le navigateur isole les droits de réouverture des moteurs et des profils
    Quand je change de session et reviens au premier moteur à partir de son adresse
    Alors chaque adresse utilise son propre droit et aucun jeton de moteur ne persiste dans le navigateur
    Et le premier accès reste possible quand le stockage est indisponible

  Scénario: une nouvelle session démarre sur le modèle et l'effort choisis, sinon sur ceux annoncés par défaut
    Étant donné un lanceur sans identifiants de modèle et un modèle par défaut dans l'environnement
    Quand la page lance une session avec un modèle et un effort choisis
    Alors le moteur démarre sur ce modèle et cet effort, avant PI_MODEL et les préférences
    Quand la page lance une session sans choix
    Alors l'accueil annonce le modèle et l'effort que le moteur prendra
    Et un modèle inconnu, un effort invalide ou un choix sur une reprise sont refusés sans session lancée

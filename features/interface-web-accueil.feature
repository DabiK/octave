# language: fr
Fonctionnalité: Accueil, choix du dossier et sessions récentes dans l'interface web
  Le lanceur de l'interface supervise un moteur par session. La page lit sur l'accueil les dossiers et les sessions
  tirés des journaux, et lance ou reprend une session dans un dossier choisi. Chaque page ne joint que son moteur.

  Scénario: le lanceur ne sert l'accueil et les lancements qu'à une page qui a échangé sa clé
    Étant donné un lanceur qui sert l'interface
    Quand une requête vers l'accueil ou le lancement arrive sans le secret de la page, d'une autre origine ou sans JSON
    Alors elle est refusée
    Quand la page échange sa clé et demande une nouvelle session
    Alors elle reçoit un lien à usage unique vers le moteur lancé, dont la page n'autorise que ce moteur

  Scénario: le lanceur refuse un dossier ou une session invalide
    Étant donné un lanceur de moteurs
    Quand la page demande un chemin relatif, absent, un fichier, ou une session mal formée ou étrangère au dossier
    Alors le lanceur refuse sans lancer de moteur

  Scénario: l'accueil liste les dossiers et les sessions récents tirés des journaux
    Étant donné deux dossiers ouverts, dont l'un a une session avec un premier message
    Quand la page lit l'accueil
    Alors elle voit les deux dossiers, leur nombre de sessions, et la session titrée par son premier message
    Et le fichier des dossiers est privé

  Scénario: le lanceur lance un moteur dans un autre dossier et les arrête tous avec lui
    Étant donné un lanceur sans identifiants de modèle
    Quand la page lance une session dans un autre dossier
    Alors un moteur prêt y travaille, et une reprise de sa session rouvre le même moteur
    Quand deux reprises simultanées d'une session passée arrivent
    Alors un seul moteur la reprend, et le plafond de moteurs refuse une session de plus
    Quand le lanceur s'arrête
    Alors aucun moteur ne lui survit, et il n'en lance plus

  Scénario: Le même navigateur rouvre une adresse simple tant que le lanceur et le moteur vivent
    Quand je rouvre l’adresse sans fragment dans un autre onglet après un premier accès autorisé
    Alors je retrouve le même moteur sans réutiliser la clé initiale et chaque page a son propre secret
    Et le droit de réouverture ne vaut ni pour une autre origine, ni pour un autre moteur, ni après redémarrage

  Scénario: Le navigateur isole les droits de réouverture des moteurs et des profils
    Quand je change de session et reviens au premier moteur à partir de son adresse
    Alors chaque adresse utilise son propre droit et aucun jeton de moteur ne persiste dans le navigateur
    Et le premier accès reste possible quand le stockage est indisponible

  Scénario: Entrée donne un lien utilisable dans un autre navigateur
    Quand le premier lien a ouvert le navigateur par défaut et que je demande un autre accès
    Alors le terminal affiche le nouveau lien sans l’ouvrir à ma place

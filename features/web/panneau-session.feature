# language: fr
Fonctionnalité: Panneau de session à droite du fil
  Scénario: agrandir les cellules jusqu’à la barre des conversations puis retrouver le fil
    Étant donné ces cellules déjà exécutées dans la session :
      | code          | sortie |
      | print("un")   | un     |
      | print("deux") | deux   |
    Et l'interface ouverte sur la session
    Alors les raccourcis Cells et Workflows ne flottent plus dans le fil
    Quand je tape « Brouillon » dans la zone de saisie
    Et j'ouvre la cellule 1 dans la vue des cellules
    Alors le panneau de session est à droite du fil
    Et la zone de saisie contient « Brouillon »
    Quand j'agrandis le panneau de session
    Alors le panneau de session remplit l'espace à droite des conversations
    Et la vue des cellules montre ouverte la cellule 1
    Quand je réduis le panneau de session
    Alors le panneau de session est à droite du fil
    Et la vue des cellules montre ouverte la cellule 1
    Quand je ferme le panneau de session
    Alors le fil de la session est affiché
    Et la zone de saisie contient « Brouillon »

  Scénario: le panneau laisse la place au fil dès que la fenêtre est assez large
    Étant donné l'interface ouverte sur la session
    Quand la fenêtre passe à 960 pixels de large
    Et j'ouvre la vue des cellules
    Alors le panneau de session remplit l'espace à droite des conversations
    Quand la fenêtre passe à 1440 pixels de large
    Alors le panneau de session est à droite du fil

  Scénario: consulter le contexte sans le couper quand le fil est étroit
    Étant donné l'interface ouverte sur la session
    Quand la fenêtre passe à 1152 pixels de large
    Et j'ouvre la vue des cellules
    Et j'ouvre le panneau du contexte
    Alors le panneau du contexte tient entre les conversations et le panneau de session

  Scénario: retrouver la fin de la réponse arrivée pendant la lecture en grand
    Étant donné un agent qui écrit « Je relis » en direct puis répond longuement de « Analyse détaillée » à « Fin de l'analyse. »
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Et le premier ? »
    Et j'ouvre la vue des cellules
    Et j'agrandis le panneau de session
    Et l'agent finit le texte en cours
    Alors la liste des conversations indique que la session est prête
    Quand je réduis le panneau de session
    Alors le fil montre une seule réponse complète, de « Analyse détaillée » à « Fin de l'analyse. »
    Et le fil est défilé jusqu'en bas

  Scénario: atteindre la saisie dans une fenêtre très basse
    Étant donné l'interface ouverte sur la session
    Quand la fenêtre passe à 180 pixels de haut
    Et je tape « / » dans la zone de saisie
    Alors la zone de saisie reste accessible en défilant
    Et la page elle-même ne défile pas : rien ne dépasse de la fenêtre

  Scénario: partir des cartes, retrouver une cellule et fermer les onglets un par un
    Étant donné ces cellules déjà exécutées dans la session :
      | code        | sortie |
      | print("un") | un     |
    Et l'interface ouverte sur la session
    Quand j'ouvre le panneau de session
    Alors le panneau propose ses cartes sans onglet ouvert
    Quand j'ouvre la cellule 1 dans la vue des cellules
    Et je demande un nouvel onglet du panneau
    Et je choisis la carte « Variables »
    Alors l'onglet actif du panneau est « Variables »
    Quand je demande un nouvel onglet du panneau
    Et je choisis la carte « Cells »
    Alors la vue des cellules montre ouverte la cellule 1
    Et le panneau contient 2 onglets
    Quand je ferme le panneau de session
    Et j'ouvre le panneau de session
    Alors la vue des cellules montre ouverte la cellule 1
    Quand je ferme l'onglet « Variables » du panneau
    Alors la vue des cellules montre ouverte la cellule 1
    Quand je ferme l'onglet « Cells » du panneau
    Alors le panneau propose ses cartes sans onglet ouvert

  Scénario: ouvrir les agents pendant une délégation et respecter la fermeture de leur onglet
    Étant donné un principal qui délègue à « lecteur » la consigne « Lis le guide »
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Résume le guide »
    Alors l'onglet actif du panneau est « Agents »
    Quand je ferme l'onglet « Agents » du panneau
    Et je choisis la carte « Cells »
    Alors l'onglet actif du panneau est « Cells »
    Et le panneau contient 1 onglet

  Scénario: ajouter les agents en arrière-plan sans changer la vue consultée
    Étant donné un principal qui délègue à « lecteur » la consigne « Lis le guide »
    Et l'interface ouverte sur la session
    Quand j'ouvre la vue des cellules
    Et j'envoie le message « Résume le guide »
    Alors le panneau contient 2 onglets
    Et l'onglet actif du panneau est « Cells »
    Quand je ferme l'onglet « Cells » du panneau
    Alors l'onglet actif du panneau est « Agents »

  Scénario: ouvrir une vue quand l'onglet Agents ouvre le panneau au même moment
    Étant donné l'interface ouverte sur la session
    Et un agent « lecteur » qui démarre à l'instant où je vais ouvrir le panneau
    Quand j'ouvre la vue des cellules
    Alors l'onglet actif du panneau est « Cells »
    Et le panneau contient 2 onglets

  Scénario: ouvrir une vue quand l'onglet Agents remplace les cartes au même moment
    Étant donné l'interface ouverte sur la session
    Et un agent « lecteur » qui démarre à l'instant où je vais choisir la carte « Cells »
    Quand j'ouvre la vue des cellules
    Alors l'onglet actif du panneau est « Cells »
    Et le panneau contient 2 onglets

  Scénario: ouvrir le suivi d'une exécution en cours et garder les cartes après sa fermeture
    Étant donné une exécution en cours « Relecture » de la session de la page
    Et l'interface ouverte sur la session
    Quand j'ouvre le panneau de session
    Alors l'onglet Workflows montre l'exécution « Relecture »
    Quand je ferme l'onglet « Workflows » du panneau
    Alors le panneau propose ses cartes sans onglet ouvert

  Scénario: passer d'un onglet à l'autre au clavier sans perdre une modification
    Étant donné un projet avec du code et un guide Markdown
    Et l'interface ouverte sur la session
    Quand j'ouvre les fichiers depuis le raccourci du fil
    Et je sélectionne « guide.md » dans l'explorateur
    Et je saisis « ma note » dans le fichier sans enregistrer
    Et j'ouvre la vue des cellules
    Et je reviens à l'onglet précédent du panneau avec la flèche gauche
    Alors l'onglet actif du panneau est « Files »
    Et la saisie du fichier contient encore « ma note »

  Scénario: fermer l'onglet d'un aparté sans effacer ses messages
    Étant donné un moteur qui répond en aparté
    Et l'interface ouverte sur la session
    Quand j'envoie le message « /btw Où en est la relecture ? »
    Alors l'aparté affiche « Aparté 1 – Où en est la relecture ? »
    Quand je ferme l'onglet « BTW » du panneau
    Et je choisis la carte « BTW »
    Alors l'aparté affiche « Aparté 1 – Où en est la relecture ? »

  Scénario: retrouver le brouillon de l'aparté après avoir consulté les cartes
    Étant donné un moteur qui répond en aparté
    Et l'interface ouverte sur la session
    Quand j'envoie le message « /btw »
    Et je prépare la question « Et les tests ? » dans l'aparté
    Et je demande un nouvel onglet du panneau
    Et je choisis la carte « BTW »
    Alors le brouillon de l'aparté contient « Et les tests ? »

  Scénario: retrouver le fichier sélectionné après avoir masqué le panneau
    Étant donné un projet avec du code et un guide Markdown
    Et l'interface ouverte sur la session
    Quand j'ouvre les fichiers depuis le raccourci du fil
    Et je sélectionne « guide.md » dans l'explorateur
    Et je ferme le panneau de session
    Et j'ouvre le panneau de session
    Alors l'aperçu du fichier montre le titre « Démarrage »

  Scénario: l'ouverture automatique respecte la navigation vers une autre page
    Étant donné un agent dont le tour attend sa prochaine décision
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Vérifie les tests »
    Et la page montre le tour en cours
    Et j'ouvre l'accueil
    Et un sous-agent démarre dans la session en arrière-plan
    Alors l'accueil est affiché
    Quand je reviens en arrière dans le navigateur
    Alors l'onglet actif du panneau est « Agents »
    Quand j'avance dans le navigateur
    Alors l'accueil est affiché

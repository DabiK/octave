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

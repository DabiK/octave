# language: fr
Fonctionnalité: Prises de parole d’Octave pendant le travail
  Scénario: retrouver une communication depuis les cellules sans perdre sa place dans le fil
    Étant donné un agent qui demande « Version ? », puis attend la fin de son tour
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Prépare la publication »
    Alors le panneau des questions montre « Version ? »
    Quand j'ouvre la vue des cellules
    Et l’agent annonce « Je vérifie le rendu sur mobile. »
    Alors la capsule affiche « Je vérifie le rendu sur mobile. »
    Quand j’active la capsule
    Alors le fil met en évidence la communication « Je vérifie le rendu sur mobile. »
    Et la capsule est repliée

  Scénario: lire deux communications sans empiler les capsules
    Étant donné un agent qui demande « Version ? », puis attend la fin de son tour
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Prépare la publication »
    Alors le panneau des questions montre « Version ? »
    Quand l’agent annonce « Première passe terminée. »
    Alors la capsule affiche « Première passe terminée. »
    Quand l’agent annonce « La version mobile est prête. »
    Alors la capsule affiche « La version mobile est prête. »
    Et la capsule se replie toute seule
    Quand j’active la capsule
    Alors le fil met en évidence la communication « La version mobile est prête. »
    Et le fil contient une seule communication « Première passe terminée. »

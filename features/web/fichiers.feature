# language: fr
Fonctionnalité: Fichiers du dossier ouvert

  Scénario: parcourir le projet et alterner entre aperçu et source du Markdown
    Étant donné un projet avec du code et un guide Markdown
    Et l'interface ouverte sur la session
    Quand j'ouvre l'explorateur de fichiers
    Et je sélectionne « src » dans l'explorateur
    Et je sélectionne « index.ts » dans l'explorateur
    Alors le fichier affiche en couleur « const total = 42; »
    Quand je retourne à l'arborescence
    Et je sélectionne « guide.md » dans l'explorateur
    Alors l'aperçu du fichier montre le titre « Démarrage »
    Quand j'affiche la source du fichier
    Alors le fichier affiche le texte « # Démarrage »

  Scénario: retrouver une modification enregistrée dans le fichier et dans le diff Git
    Étant donné un dépôt Git contenant une note « avant »
    Et l'interface ouverte sur la session
    Quand j'ouvre l'explorateur de fichiers
    Et je sélectionne « note.txt » dans l'explorateur
    Et je remplace le contenu du fichier par « après » et l'enregistre
    Et je retourne à l'arborescence
    Et je sélectionne « note.txt » dans l'explorateur
    Alors le fichier affiche le texte « après »
    Quand je retourne à l'arborescence
    Et j'ouvre les changements Git du projet
    Et je sélectionne « note.txt » dans l'explorateur
    Alors le diff du projet retire « avant » et ajoute « après »

  Scénario: ouvrir une image depuis le raccourci du fil et garder l'arbre dans le panneau agrandi
    Étant donné un projet avec du code et un guide Markdown
    Et l'interface ouverte sur la session
    Alors les deux boutons du panneau sont côte à côte dans le fil
    Quand j'ouvre les fichiers depuis le raccourci du fil
    Et je sélectionne « icone.png » dans l'explorateur
    Alors l'image « icone.png » est visible dans le panneau
    Quand j'agrandis l'explorateur
    Alors l'image « icone.png » et le dossier « src » sont visibles ensemble

  Scénario: retrouver une saisie temporaire en revenant au fichier
    Étant donné un projet avec du code et un guide Markdown
    Et l'interface ouverte sur la session
    Quand j'ouvre l'explorateur de fichiers
    Et je sélectionne « guide.md » dans l'explorateur
    Et je saisis « brouillon » dans le fichier sans enregistrer
    Et je retourne à l'arborescence
    Et je sélectionne « guide.md » dans l'explorateur
    Alors la saisie du fichier contient encore « brouillon »

  Scénario: retrouver une saisie non enregistrée au retour d'une autre session vivante
    Étant donné un projet avec du code et un guide Markdown
    Et la session de la page « Analyse du parseur »
    Et une autre session « Revue du parseur » servie par un second moteur du lanceur
    Et l'interface ouverte sur la session
    Quand j'ouvre l'explorateur de fichiers
    Et je sélectionne « guide.md » dans l'explorateur
    Et je saisis « brouillon local » dans le fichier sans enregistrer
    Et j'ouvre la session « Revue du parseur » dans la liste des sessions
    Alors l'onglet est en direct sur la session « Revue du parseur »
    Quand je reviens en arrière dans le navigateur
    Alors l'onglet est en direct sur la session « Analyse du parseur »
    Quand je sélectionne « guide.md » dans l'explorateur
    Alors la saisie du fichier contient encore « brouillon local »

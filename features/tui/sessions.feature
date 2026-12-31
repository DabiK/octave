# language: fr
Fonctionnalité: Sessions partagées entre le terminal et l'app
  La commande octave ouvre un écran relié au service d'arrière-plan, comme une fenêtre de l'app. Les deux montrent les mêmes
  sessions, les ouvrent et les gèrent. Le terminal n'a besoin ni de la page web ni d'Electron, donc un serveur suffit.

  Scénario: une session du terminal se voit et se continue dans l'app, puis survit au terminal
    Étant donné une session ouverte par la commande octave, avec une variable Python
    Quand la personne ouvre l'app et choisit cette session dans la barre latérale
    Alors l'app rejoint le même moteur et relit la variable
    Et le terminal montre ce tour en direct
    Et quitter le terminal laisse la session ouverte et dit comment y revenir

  Scénario: le terminal liste une session de l'app, l'ouvre, la renomme, l'archive et la restaure
    Étant donné une session ouverte dans l'app
    Quand la personne tape /sessions dans le terminal et la choisit
    Alors le terminal montre son fil et continue la conversation, que l'app suit
    Et la session vierge qu'il montrait se ferme
    Et Tab sur une ligne permet de la renommer, de l'archiver puis de la restaurer, et l'app voit chaque changement

  Scénario: le terminal crée une session, garde un message commencé, et ferme une session de l'app sans couper un tour
    Étant donné une session ouverte dans l'app et une autre dans le terminal
    Quand la personne tape /new
    Alors une nouvelle session s'ouvre dans le même dossier et l'app la voit
    Mais une session sans message reste celle qui est montrée
    Et un message commencé dans une session s'y retrouve au retour
    Et fermer une session pendant un tour est refusé, puis la sauvegarde au repos

  Scénario: l'app suit ce que fait le terminal, ferme sa session au repos, et le terminal rend la main
    Étant donné une session du terminal dont le tour est en cours
    Quand l'app demande si quelque chose a changé
    Alors elle apprend que cette session travaille
    Et elle ne peut pas la fermer pendant le tour
    Et une fois la session fermée, le terminal rend la main et dit comment la reprendre

  Scénario: le service et le terminal marchent sans la page web ; l'app la prend quand elle est construite
    Étant donné un serveur où la page web n'a jamais été construite
    Quand la personne lance octave
    Alors l'écran s'ouvre et le tour se déroule
    Et l'app dit que la page manque, sans toucher à la session
    Et une fois la page construite, l'app s'ouvre sur le même service

  Scénario: un service d'une autre version : le terminal le remplace s'il est vide, sinon demande et sauvegarde d'abord
    Étant donné un service lancé par une version précédente avec une session ouverte
    Quand la personne lance octave
    Alors le terminal dit ce que le service garde ouvert et demande avant de le redémarrer
    Et un refus ne change rien
    Et un accord sauvegarde la session, puis la reprend avec ses variables

  Scénario: changer de session ne perd ni un long collage, ni un message laissé dans une autre
    Étant donné un long texte collé dans la saisie et pas encore envoyé
    Quand la personne passe à une autre session puis revient
    Alors le texte entier est de nouveau dans la saisie
    Quand elle quitte le terminal depuis une session d'un autre dossier
    Alors le terminal rend le message laissé, et dit comment revenir à la session et depuis quel dossier

  Scénario: une session reprise laisse place à une nouvelle, et reste à reprendre si rien n'y est dit
    Étant donné une session sauvegardée puis reprise
    Quand la personne tape « /new »
    Alors une nouvelle session s'ouvre
    Quand une session reprise se ferme sans nouveau message
    Alors le terminal donne la commande qui reprend la session d'origine

  Scénario: une session sans sauvegarde indique comment lire son historique sans quitter la conversation
    Étant donné une conversation fermée sans point de reprise
    Quand je la choisis dans /sessions
    Alors la TUI donne la commande de consultation du journal dans son dossier
    Et je peux continuer à écrire dans la conversation en cours

  Scénario: Entrée ouvre le dossier saisi même si la liste de commandes est encore visible
    Étant donné que la liste propose la commande /new
    Quand je termine rapidement la ligne par un chemin puis Entrée
    Alors le dossier choisi s’ouvre sans remplacer le chemin par une suggestion
    Et aucun message ne part dans la conversation

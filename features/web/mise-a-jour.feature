# language: fr
Fonctionnalité: Mise à jour d’Octave depuis la barre latérale et les réglages
  Scénario: la version installée reste distincte de celle proposée après une annulation
    Étant donné une fenêtre de bureau avec une mise à jour disponible
    Et l'interface ouverte sur la session
    Quand j'ouvre les mises à jour dans les réglages
    Alors la version installée indique « Octave 0.1.0 · aaaaaaaaaa »
    Quand je vérifie les mises à jour d’Octave
    Alors les réglages proposent la mise à jour « bbbbbbbbbb »
    Quand je demande la mise à jour puis annule le redémarrage
    Alors la version installée indique « Octave 0.1.0 · aaaaaaaaaa »
    Et les réglages proposent la mise à jour « bbbbbbbbbb »

  Scénario: une copie téléchargée suit les versions publiées
    Étant donné une fenêtre de bureau téléchargée avec une nouvelle version publiée
    Et l'interface ouverte sur la session
    Quand j'ouvre les mises à jour dans les réglages
    Alors les réglages suivent les versions publiées, sans parler de branche ni de copie Git
    Et les réglages proposent la mise à jour « bbbbbbbbbb »

  Scénario: dans un navigateur les réglages renvoient à la commande sans proposer de redémarrage
    Étant donné l'interface ouverte sur la session
    Quand j'ouvre les mises à jour dans les réglages
    Alors les réglages indiquent la commande de mise à jour sans bouton de redémarrage
    Et la barre latérale ne propose aucune mise à jour

  Scénario: une nouvelle version s'annonce en bas de la barre latérale et s'installe de là
    Étant donné une fenêtre de bureau avec une mise à jour disponible
    Et l'interface ouverte sur la session
    Alors la barre latérale propose la mise à jour « bbbbbbbbbb »
    Quand je demande la mise à jour depuis la barre latérale puis annule le redémarrage
    Alors la confirmation de la mise à jour a été montrée 1 fois
    Et la barre latérale propose la mise à jour « bbbbbbbbbb »
    Quand je replie la barre des conversations
    Alors la barre latérale propose la mise à jour « bbbbbbbbbb »

  Scénario: une version publiée pendant que la fenêtre est ouverte s'annonce dans l'heure
    Étant donné une fenêtre de bureau à jour dont on peut avancer l'horloge
    Et l'interface ouverte sur la session
    Alors la barre latérale ne propose aucune mise à jour
    Quand une nouvelle version d’Octave est publiée
    Et une heure passe dans la fenêtre
    Alors la barre latérale propose la mise à jour « bbbbbbbbbb »

  Scénario: une session qui travaille est signalée avant toute installation
    Étant donné une fenêtre de bureau avec une mise à jour disponible
    Et l'interface ouverte sur la session
    Quand un terminal ouvre la session « Revue du parseur » dans le dossier « parseur »
    Et un tour commence dans la session « Revue du parseur » du terminal
    Et je demande la mise à jour depuis la barre latérale
    Alors la barre latérale avertit qu'une session travaille
    Et la confirmation de la mise à jour a été montrée 0 fois
    Quand le tour de la session « Revue du parseur » du terminal finit
    Et je demande la mise à jour depuis la barre latérale puis annule le redémarrage
    Alors la confirmation de la mise à jour a été montrée 1 fois
    Et la barre latérale n'avertit plus de rien

  Scénario: une vérification automatique impossible ne dérange pas et se dit quand on la demande
    Étant donné une fenêtre de bureau qui ne joint pas GitHub
    Et l'interface ouverte sur la session
    Alors la barre latérale ne propose aucune mise à jour
    Quand j'ouvre les mises à jour dans les réglages
    Alors la version installée indique « Octave 0.1.0 · aaaaaaaaaa »
    Et les réglages ne signalent aucun échec de mise à jour
    Quand je vérifie les mises à jour d’Octave
    Alors les réglages signalent l'échec « Could not fetch main from GitHub. »

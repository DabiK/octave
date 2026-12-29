# language: fr
Fonctionnalité: Mise à jour depuis les réglages d’Octave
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

  Scénario: dans un navigateur les réglages renvoient à la commande sans proposer de redémarrage
    Étant donné l'interface ouverte sur la session
    Quand j'ouvre les mises à jour dans les réglages
    Alors les réglages indiquent la commande de mise à jour sans bouton de redémarrage

# language: fr
# Thème de la page : il suit le système tant que rien n'est choisi, puis garde le choix fait dans les réglages.
Fonctionnalité: Thème de la page
  La page s'affiche en sombre ou en clair. Sans choix, elle suit le réglage du système ; le thème choisi dans la
  rubrique Apparence des réglages l'emporte sur le système et reste dans ce navigateur.

  Scénario: la page suit le thème du système puis garde le thème choisi
    Étant donné un système réglé en sombre
    Et l'interface ouverte sur la session
    Alors la page s'affiche en sombre
    Et l'apparence des réglages indique le thème « Système »
    Quand le système passe en clair
    Alors la page s'affiche en clair
    Quand je choisis le thème « Sombre » dans l'apparence des réglages
    Alors la page s'affiche en sombre
    Quand je recharge l'onglet de la page
    Alors la page s'affiche en sombre
    Et l'apparence des réglages indique le thème « Sombre »

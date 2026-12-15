# language: fr
Fonctionnalité: Thème clair de l'interface web
  La page s'affiche en sombre ou en clair. Le choix se fait dans les réglages et reste dans le navigateur.

  Scénario: la page suit le thème du système puis garde le thème choisi
    Étant donné une page sans choix enregistré
    Quand le système passe du sombre au clair
    Alors la page passe en clair
    Quand l'utilisateur choisit le thème sombre
    Alors la page reste sombre malgré le système, et le choix est gardé pour la prochaine ouverture

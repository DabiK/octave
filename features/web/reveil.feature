# language: fr
# Réveil de l'agent par un widget : un clic de la personne lui ouvre un tour, que le fil distingue d'un message de sa part.
Fonctionnalité: Réveil de l'agent par un widget
  L'agent peut demander qu'un widget le réveille. Un clic de la personne, hors de son tour, sur un nom qu'il a choisi
  lui ouvre alors un tour sans qu'elle écrive. Le fil montre ce tour comme lancé par le widget, avec son titre et le
  nombre de ses événements, jamais comme un message de la personne. Un événement que le widget émet seul, sur une
  minuterie, ne réveille jamais l'agent : il attend dans la file et part avec le prochain réveil.

  Scénario: un clic dans le widget réveille l'agent, une minuterie non
    Étant donné l'agent qui a montré le widget « Analyse », qui le réveille sur « analyser » et émet ce nom 3 fois de lui-même puis à chaque clic sur « Analyser »
    Et l'agent qui répondra « Analyse faite. » à son réveil
    Et l'interface ouverte sur la session
    Quand le widget « Analyse » a émis 3 fois de lui-même
    Alors le fil ne montre aucun tour lancé par un widget
    Quand je clique sur « Analyser » dans le widget « Analyse »
    Alors le fil montre un tour lancé par le widget « Analyse » pour 4 événements, sans message de ma part
    Et le fil montre la réponse « Analyse faite. »
    Et le fil ne montre aucun message de ma part

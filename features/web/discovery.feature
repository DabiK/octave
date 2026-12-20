# language: fr
Fonctionnalité: Recherche locale des outils dans Octave
  L’installation est facultative. La page attend la confirmation du moteur avant
  d’annoncer que la recherche sera active dans les prochaines sessions.

  Scénario: activer Discover en connaissance du téléchargement et le désactiver en gardant le modèle
    Étant donné un moteur réglé sur le modèle « openai/gpt-essai », avec ChatGPT et OpenCode Go connectés
    Et l'interface ouverte sur la session
    Quand j'ouvre les réglages de Discover
    Alors Discover annonce son modèle local facultatif avant toute activation
    Quand je lance l'installation de Discover
    Alors Discover montre une installation en cours sans permettre de la relancer
    Quand le moteur termine l'installation de Discover
    Alors Discover est activé pour les prochaines sessions
    Quand je désactive Discover
    Alors Discover est désactivé et indique que le modèle local est conservé

  Scénario: réessayer l'installation de Discover après le démarrage d'Ollama
    Étant donné un moteur réglé sur le modèle « openai/gpt-essai », avec ChatGPT et OpenCode Go connectés
    Et Ollama indisponible à la première tentative
    Et l'interface ouverte sur la session
    Quand j'ouvre les réglages de Discover
    Et je lance l'installation de Discover
    Alors Discover reste désactivé et indique comment relancer Ollama
    Quand je réessaie l'installation de Discover
    Et le moteur termine l'installation de Discover
    Alors Discover est activé pour les prochaines sessions

  Scénario: retrouver le choix de Discover modifié depuis une autre session
    Étant donné un moteur réglé sur le modèle « openai/gpt-essai », avec ChatGPT et OpenCode Go connectés
    Et l'interface ouverte sur la session
    Quand j'ouvre les réglages de Discover
    Alors Discover annonce son modèle local facultatif avant toute activation
    Quand je quitte la rubrique Discover
    Et Discover est activé depuis une autre session
    Et je reviens dans la rubrique Discover
    Alors Discover est activé pour les prochaines sessions
    Quand je désactive Discover
    Alors Discover est désactivé et indique que le modèle local est conservé

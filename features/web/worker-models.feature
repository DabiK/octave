# language: fr
Fonctionnalité: Sélection globale des modèles pour les workers automatiques
  Scénario: exclure un modèle et conserver le filtre entre deux visites
    Étant donné un moteur réglé sur le modèle « openai/gpt-essai », avec ChatGPT et OpenCode Go connectés
    Et l'interface ouverte sur la session
    Quand j'ouvre la sélection des modèles des workers
    Alors les trois modèles connectés sont autorisés par défaut
    Quand j'exclus DeepSeek de la sélection automatique et j'enregistre globalement
    Alors le filtre global des workers est enregistré
    Quand je quitte puis rouvre la sélection des modèles des workers
    Alors les deux modèles ChatGPT restent cochés et DeepSeek reste exclu
    Quand je vide la sélection des modèles des workers
    Alors le filtre des workers annonce l'héritage du parent
    Quand je rétablis tous les modèles des workers et j'enregistre globalement
    Alors les trois modèles connectés sont autorisés par défaut

  Scénario: protéger une autorisation révoquée pendant la modification d’un filtre
    Étant donné un moteur réglé sur le modèle « openai/gpt-essai », avec ChatGPT et OpenCode Go connectés
    Et l'interface ouverte sur la session
    Quand j'ouvre la sélection des modèles des workers
    Et j’autorise les autres fournisseurs puis prépare une exclusion de modèle
    Et je révoque cette autorisation dans une autre fenêtre
    Alors la première fenêtre refuse d’écraser les nouveaux réglages
    Quand j’abandonne mes modifications du filtre
    Alors les autres fournisseurs restent désactivés et les trois modèles sont cochés

# language: fr
Fonctionnalité: Connexions ChatGPT sûres (corrections du lot travail-local)
  Les jetons des connexions ChatGPT ne sortent jamais en clair dans le journal ni dans la compaction,
  les tests n'utilisent jamais le vrai ~/.harness, et une connexion se retire sans toucher aux fichiers.

  Scénario: un jeton OAuth lu par une cellule est masqué dans le journal
    Étant donné une connexion ChatGPT enregistrée dans un HARNESS_AUTH_DIR temporaire
    Quand une cellule Python lit auth.json et que l'agent recopie le jeton d'accès et le jeton de rafraîchissement dans sa réponse
    Alors events.jsonl ne contient aucun des deux jetons en clair, ni dans le code de la cellule, ni dans l'extrait de la réponse

  Scénario: un jeton rafraîchi pendant la session est aussi masqué
    Étant donné une connexion dont le jeton est rafraîchi pendant la session
    Quand le nouveau jeton apparaît dans une réponse de l'agent
    Alors events.jsonl ne contient pas le nouveau jeton en clair
    Et la compaction ne le transmet pas non plus au modèle de synthèse

  Scénario: /logout retire une connexion
    Étant donné une connexion openai enregistrée et une clé OPENAI_API_KEY valide
    Quand l'utilisateur tape /logout openai
    Alors auth.json ne contient plus openai
    Et openai redevient utilisable par la clé de l'environnement sans redémarrer

  Scénario: un stockage de connexion non privé n'empêche pas le chat de démarrer
    Étant donné un HARNESS_AUTH_DIR en 0755 et une clé d'API valide dans l'environnement
    Quand le chat démarre
    Alors il démarre avec la clé de l'environnement
    Et une note dit que /login est indisponible tant que le dossier n'est pas en 0700

  Scénario: un HARNESS_AUTH_DIR relatif est refusé
    Quand HARNESS_AUTH_DIR vaut un chemin relatif
    Alors le stockage refuse de s'ouvrir avec un message qui demande un chemin absolu

  Scénario: choisir Astra 6.3 dans le chat avec l’abonnement ChatGPT
    Étant donné les catalogues OpenAI et Codex et une connexion ChatGPT openai
    Quand je passe de Sol 6.2 à openai/gpt-6.3-astra avec /model
    Alors la requête utilise Astra 6.3 en effort max avec la connexion ChatGPT

  Scénario: changer pour un modèle à fenêtre trop petite est refusé
    Étant donné une session avec compaction configurée pour une fenêtre plus grande que celle du modèle cible
    Quand l'utilisateur choisit ce modèle avec /model
    Alors le changement est refusé et le modèle courant est conservé

  Scénario: les workers héritent de l'effort par fork et par spawn imbriqué
    Étant donné une session dont l'effort est low
    Quand le principal lance un fork et qu'un worker lance un sous-worker sans thinking
    Alors le fork et le sous-worker appellent le modèle avec l'effort low

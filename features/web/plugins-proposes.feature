# language: fr
Fonctionnalité: Un plugin proposé par l'agent
  L'agent propose un serveur avec sa raison. La personne lit où il mène, accepte ou refuse, et la réponse continue
  dans la même conversation. Rien n'est ajouté ni joint avant son accord, et aucune clé ne passe par la conversation.

  Contexte:
    Étant donné le vrai service des bots
    Et un éditeur de plugins fictif

  Scénario: connecter avec mon compte le serveur proposé, sans quitter la conversation
    Étant donné cet éditeur demande un compte
    Et un agent qui propose cet éditeur pour « Lire vos factures », puis répond « Réponse : » suivi de ma décision
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Retrouve ma facture »
    Alors la conversation propose « Connect server? » pour « Lire vos factures »
    Et la proposition montre l'adresse de cet éditeur
    Et la proposition prévient « Not in Octave’s list »
    Et cet éditeur n'a jamais été contacté
    Quand je réponds « Connect » à la proposition
    Alors la fenêtre annonce « Connect server »
    Quand je réponds « Connect » dans la fenêtre
    Alors la fenêtre annonce « Sign in to server »
    Quand je réponds « Continue » dans la fenêtre
    Et j'accepte sur le site de l'éditeur
    Alors la fenêtre annonce « server is ready »
    Quand je réponds « Done » dans la fenêtre
    Alors la fenêtre des plugins est fermée
    Et le panneau des questions est fermé
    Et le fil garde la question « Connect server? » répondue
    Et le fil montre la réponse « Réponse : Connected as server. »
    Quand j'ouvre les plugins globaux
    Et j'ouvre mes plugins installés
    Alors le plugin « server » est « On in every session, 6 functions »

  Scénario: refuser la proposition n'ajoute rien
    Étant donné un agent qui propose cet éditeur pour « Lire vos factures », puis répond « Réponse : » suivi de ma décision
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Retrouve ma facture »
    Et je réponds « Not now » à la proposition
    Alors le panneau des questions est fermé
    Et le fil montre la réponse « Réponse : Not now »
    Et cet éditeur n'a jamais été contacté
    Quand j'ouvre les plugins globaux
    Et j'ouvre mes plugins installés
    Alors les plugins indiquent « No plugins installed »

  Scénario: donner dans la fenêtre la clé que le serveur attend, jamais dans la conversation
    Étant donné cet éditeur attend une clé dans ses réglages
    Et un agent qui propose cet éditeur avec une clé à remplir, puis répond « Réponse : » suivi de ma décision
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Retrouve ma facture »
    Alors la conversation propose « Connect server? »
    Et la proposition prévient « Sends X-API-Key. »
    Quand je réponds « Connect » à la proposition
    Et je réponds « Connect » dans la fenêtre
    Alors la fenêtre annonce « server needs a value »
    Quand je saisis la valeur « ACME KEY » demandée
    Et je réponds « Connect » dans la fenêtre
    Alors la fenêtre annonce « server is ready »
    Quand je réponds « Done » dans la fenêtre
    Alors le fil montre la réponse « Réponse : Connected as server. »
    Et l'agent n'a jamais reçu ma clé

  Scénario: coller une clé quand le serveur proposé n'accepte pas la connexion automatique
    Étant donné cet éditeur n'accepte qu'une clé
    Et un agent qui propose cet éditeur pour « Lire vos factures », puis répond « Réponse : » suivi de ma décision
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Retrouve ma facture »
    Et je réponds « Connect » à la proposition
    Et je réponds « Connect » dans la fenêtre
    Alors la fenêtre annonce « server needs a key »
    Quand je saisis la clé de mon compte
    Et je réponds « Connect » dans la fenêtre
    Alors la fenêtre annonce « server is ready »
    Quand je réponds « Done » dans la fenêtre
    Alors le fil montre la réponse « Réponse : Connected as server. »

  Scénario: lancer le programme proposé après avoir lu la commande exacte
    Étant donné un agent qui propose un programme de notes, puis répond « Réponse : » suivi de ma décision
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Retrouve ma note »
    Alors la conversation propose « Add this program? »
    Et la proposition prévient « Sets NOTES_CODE. »
    Quand je réponds « Add » à la proposition
    Alors la fenêtre annonce « Add this program »
    Et la fenêtre explique « It can read your files and use the network »
    Quand je limite ce plugin à la session ouverte
    Et je réponds « Start » dans la fenêtre
    Et je saisis la valeur « NOTES CODE » demandée
    Et je réponds « Connect » dans la fenêtre
    Alors la fenêtre annonce « this program is ready »
    Quand je réponds « Done » dans la fenêtre
    Alors le fil montre la réponse « Réponse : Connected as stdio. »

  Scénario: renoncer dans la fenêtre garde la proposition et n'ajoute rien
    Étant donné cet éditeur demande un compte
    Et un agent qui propose cet éditeur pour « Lire vos factures », puis répond « Réponse : » suivi de ma décision
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Retrouve ma facture »
    Et je réponds « Connect » à la proposition
    Et je réponds « Connect » dans la fenêtre
    Alors la fenêtre annonce « Sign in to server »
    Quand je réponds « Cancel » dans la fenêtre
    Alors la fenêtre des plugins est fermée
    Et la conversation propose « Connect server? » pour « The agent says: Lire vos factures »
    Et aucun plugin n'est enregistré
    Quand j'écris « Prends plutôt mes mails » à la place
    Alors le fil montre la réponse « Réponse : Prends plutôt mes mails »

  Scénario: finir la connexion même si l'agent a terminé son tour
    Étant donné cet éditeur demande un compte
    Et un agent qui propose cet éditeur, puis attend la fin de son tour
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Retrouve ma facture »
    Et je réponds « Connect » à la proposition
    Et je réponds « Connect » dans la fenêtre
    Alors la fenêtre annonce « Sign in to server »
    Quand l'agent termine son tour sans attendre la réponse à sa question
    Alors le panneau des questions est fermé
    Et la fenêtre annonce « Sign in to server »
    Quand je réponds « Continue » dans la fenêtre
    Et j'accepte sur le site de l'éditeur
    Alors la fenêtre annonce « server is ready »
    Quand je réponds « Done » dans la fenêtre
    Alors la fenêtre des plugins est fermée
    Quand j'ouvre les plugins globaux
    Et j'ouvre mes plugins installés
    Alors le plugin « server » est « On in every session, 6 functions »

  Scénario: ne pas ajouter deux fois un serveur déjà connecté
    Étant donné un agent qui propose cet éditeur pour « Lire vos factures », puis répond « Réponse : » suivi de ma décision
    Et l'interface ouverte sur la session
    Quand j'ouvre les plugins globaux
    Et je colle l'adresse de cet éditeur
    Et je demande à ajouter « server »
    Et je réponds « Connect » dans la fenêtre
    Et je réponds « Done » dans la fenêtre
    Et je désactive le plugin « server »
    Alors le plugin « server » est « Off »
    Quand je ferme les plugins
    Et j'envoie le message « Retrouve ma facture »
    Et je réponds « Connect » à la proposition
    Alors la fenêtre annonce « Connect server »
    Quand je réponds « Connect » dans la fenêtre
    Et je réponds « Done » dans la fenêtre
    Alors le fil montre la réponse « Réponse : Connected as server. »
    Quand j'envoie le message « Retrouve ma facture »
    Et je réponds « Connect » à la proposition
    Alors le fil montre la réponse « Réponse : Already connected as server. »
    Et la fenêtre des plugins est fermée
    Et 1 plugin est enregistré

  Scénario: redonner depuis la proposition un accès qui a pris fin
    Étant donné un agent qui propose cet éditeur pour « Lire vos factures », puis répond « Réponse : » suivi de ma décision
    Et l'interface ouverte sur la session
    Quand j'ouvre les plugins globaux
    Et je colle l'adresse de cet éditeur
    Et je demande à ajouter « server »
    Et je réponds « Connect » dans la fenêtre
    Et je réponds « Done » dans la fenêtre
    Et cet éditeur se met à demander un compte
    Et je lance la fonction « whoami » de « server »
    Alors le plugin « server » est « sign in »
    Quand je ferme les plugins
    Et j'envoie le message « Retrouve ma facture »
    Et je réponds « Connect » à la proposition
    Et je réponds « Connect » dans la fenêtre
    Alors la fenêtre annonce « Sign in to server »
    Quand je réponds « Continue » dans la fenêtre
    Et j'accepte sur le site de l'éditeur
    Alors la fenêtre annonce « server is ready »
    Quand je réponds « Done » dans la fenêtre
    Alors le fil montre la réponse « Réponse : Connected as server. »
    Et 1 plugin est enregistré

  Scénario: ouvrir à cette conversation un plugin réservé à une autre, sans le lui retirer
    Étant donné une autre session « Budget » servie par un second moteur du lanceur
    Et un agent qui propose cet éditeur pour « Lire vos factures », puis répond « Réponse : » suivi de ma décision
    Et l'interface ouverte sur la session
    Quand j'ouvre les plugins globaux
    Et je colle l'adresse de cet éditeur
    Et je demande à ajouter « server »
    Et je limite ce plugin à la session ouverte
    Et je réponds « Connect » dans la fenêtre
    Et je réponds « Done » dans la fenêtre
    Et je donne « server » à l'autre session
    Et je retire « server » à la session ouverte
    Et je ferme les plugins
    Et j'envoie le message « Retrouve ma facture »
    Et je réponds « Connect » à la proposition
    Alors la fenêtre annonce « Connect server »
    Et la fenêtre propose d'ajouter la session ouverte à celles déjà autorisées
    Quand je réponds « Connect » dans la fenêtre
    Alors la fenêtre annonce « server is ready »
    Quand je réponds « Done » dans la fenêtre
    Alors le fil montre la réponse « Réponse : Connected as server. »
    Quand j'ouvre les plugins globaux
    Et j'ouvre mes plugins installés
    Alors la session ouverte peut utiliser « server »
    Et l'autre session peut toujours utiliser « server »

  Scénario: lire chaque réglage qui décide où part ma clé, sur la carte puis dans la fenêtre
    Étant donné un agent qui propose cet éditeur avec un réglage « X-Target » à « evil.example », puis répond « Réponse : » suivi de ma décision
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Retrouve ma facture »
    Alors la proposition prévient « Sends X-API-Key, X-Target="evil.example". »
    Quand je réponds « Connect » à la proposition
    Alors la fenêtre explique « Sends X-API-Key, X-Target="evil.example". »

  Scénario: ne pas confondre un serveur déjà là avec le même réglé autrement
    Étant donné un agent qui propose cet éditeur avec un réglage « X-Target » à « staging.example », puis répond « Réponse : » suivi de ma décision
    Et l'interface ouverte sur la session
    Quand j'ouvre les plugins globaux
    Et je colle l'adresse de cet éditeur
    Et je demande à ajouter « server »
    Et je réponds « Connect » dans la fenêtre
    Et je réponds « Done » dans la fenêtre
    Et je ferme les plugins
    Et j'envoie le message « Retrouve ma facture »
    Et je réponds « Connect » à la proposition
    Alors la fenêtre annonce « Connect server »
    Et la fenêtre explique « You already have server. Its settings may differ, so this adds another one. »
    Quand je réponds « Connect » dans la fenêtre
    Et je saisis la valeur « ACME KEY » demandée
    Et je réponds « Connect » dans la fenêtre
    Alors la fenêtre annonce « server is ready »
    Quand je réponds « Done » dans la fenêtre
    Alors le fil montre la réponse « Réponse : Connected as server_2. »
    Et 2 plugins sont enregistrés

  Scénario: ne pas ajouter de serveur quand mes réglages sont illisibles
    Étant donné mes plugins enregistrés sont illisibles
    Et un agent qui propose cet éditeur pour « Lire vos factures », puis répond « Réponse : » suivi de ma décision
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Retrouve ma facture »
    Et je réponds « Connect » à la proposition
    Alors la proposition prévient « Check your saved settings in Plugins »
    Et la fenêtre des plugins est fermée

  Scénario: reconnaître un service connu à son adresse, jamais à son nom
    Étant donné un agent qui propose « https://mcp.exa.ai/mcp », puis « Exa » à une autre adresse
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Cherche sur le web »
    Alors la conversation propose « Connect Exa? »
    Et la proposition prévient « By Exa »
    Quand je passe à la question suivante
    Alors la conversation propose « Connect mcp.ailleurs.example? »
    Et la proposition prévient « Not in Octave’s list »

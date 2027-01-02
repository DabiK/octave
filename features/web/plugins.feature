# language: fr
Fonctionnalité: Les plugins sans bot
  Les outils du profil se testent sans les accorder à une conversation.

  Scénario: essayer les notes de démonstration sans bot ni projet et retrouver l’accueil
    Étant donné Octave ouvert sans projet
    Et le vrai service des bots
    Quand j'ouvre l'interface sans projet
    Alors l'accueil est affiché
    Quand j'ouvre les plugins globaux
    Alors le catalogue de plugins est accessible
    Et l'adresse de la page est « /plugins »
    Quand j'ouvre la démonstration de notes dans les options avancées
    Alors le plugin « Notes » est désactivé et ses outils sont masqués
    Quand j'active le plugin « Notes »
    Alors le plugin « Notes » propose de chercher « Paris »
    Quand j'essaie le plugin « Notes » avec son exemple
    Alors le plugin « Notes » trouve « Paris · Book the train on Friday. »
    Et le plugin « Notes » est « no session can use it yet »
    Quand je ferme les plugins
    Alors l'accueil est affiché

  Scénario: choisir parmi quelques plugins connus et vérifier la destination avant toute connexion
    Étant donné Octave ouvert sans projet
    Et un système réglé en sombre
    Et le vrai service des bots
    Quand j'ouvre l'interface sans projet
    Alors l'accueil est affiché
    Quand j'ouvre les plugins globaux
    Alors le catalogue de plugins est accessible
    Et le catalogue propose ces plugins, sans rien d'autre :
      | Projects | Linear, Notion, Jira Cloud         |
      | Web      | Playwright, Chrome DevTools, Exa   |
      | Code     | GitHub, Context7, Sentry, Supabase |
      | Research | PubMed, arXiv                      |
    Et le plugin « GitHub » annonce « Needs a token » avant tout ajout
    Et le plugin « Playwright » annonce « Runs on this computer » avant tout ajout
    Quand je cherche le plugin « introuvable »
    Alors les plugins indiquent « No matching plugins »
    Quand je cherche le plugin « database »
    Alors seul le plugin « Supabase » est proposé
    Quand je cherche le plugin « library »
    Alors seul le plugin « Context7 » est proposé
    Quand j'ajoute le plugin « Context7 » du catalogue
    Alors la fenêtre annonce « Connect Context7 »
    Et la fenêtre explique « Connects to mcp.context7.com »
    Quand je réponds « Cancel » dans la fenêtre
    Alors la fenêtre des plugins est fermée
    Quand j'ouvre mes plugins installés
    Alors les plugins indiquent « No plugins installed »

  Scénario: connecter un service avec mon compte en collant son adresse
    Étant donné le vrai service des bots
    Et un éditeur de plugins fictif
    Et cet éditeur demande un compte
    Et l'interface ouverte sur la session
    Quand j'ouvre les plugins globaux
    Et je colle l'adresse de cet éditeur
    Alors Octave reconnaît « server » sans rien lancer ni joindre
    Quand je demande à ajouter « server »
    Alors la fenêtre annonce « Connect server »
    Et la fenêtre explique « Functions that only read are turned on »
    Quand je réponds « Connect » dans la fenêtre
    Alors la fenêtre annonce « Sign in to server »
    Et la fenêtre explique « Octave never sees your password »
    Quand je réponds « Continue » dans la fenêtre
    Et j'accepte sur le site de l'éditeur
    Alors la fenêtre annonce « server is ready »
    Et la fenêtre explique « Not supported yet: météo »
    Et la fonction « create_issue », qui peut modifier quelque chose, attend mon choix
    Quand je choisis aussi la fonction « create_issue »
    Et je réponds « Turn on 1 » dans la fenêtre
    Alors la fenêtre explique « 7 functions ready »
    Quand je réponds « Done » dans la fenêtre
    Alors le plugin « server » est « On in every session, 7 functions »
    Et toutes les sessions peuvent utiliser « server »
    Quand je retire la fonction « create_issue » de « server »
    Alors le plugin « server » est « On in every session, 6 functions »
    Et toutes les sessions peuvent utiliser « server »

  Scénario: régler ce qu’un plugin peut faire sans jamais le laisser sans fonction
    Étant donné le vrai service des bots
    Et un éditeur de plugins fictif
    Et l'interface ouverte sur la session
    Quand j'ouvre les plugins globaux
    Et je colle l'adresse de cet éditeur
    Et je demande à ajouter « server »
    Et je réponds « Connect » dans la fenêtre
    Alors la fenêtre annonce « server is ready »
    Quand je réponds « Done » dans la fenêtre
    Alors « server » sépare ce qui lit seulement de la fonction « create_issue »
    Et « server » dit que la fonction « create_issue » sert à « Create an issue. »
    Quand je retire d'affilée les fonctions « whoami » et « search_docs » de « server »
    Alors le plugin « server » est « On in every session, 4 functions »
    Quand j'allume toutes les lectures de « server »
    Alors le plugin « server » est « On in every session, 6 functions »
    Quand j'éteins toutes les lectures de « server »
    Alors la fiche « server » dit « Keep at least one, or turn the plugin off. »
    Et le plugin « server » est « On in every session, 6 functions »

  Scénario: garder un second choix fait avant que la page ait relu sa liste
    Étant donné le vrai service des bots
    Et un éditeur de plugins fictif
    Et l'interface ouverte sur la session
    Quand j'ouvre les plugins globaux
    Et je colle l'adresse de cet éditeur
    Et je demande à ajouter « server »
    Et je réponds « Connect » dans la fenêtre
    Alors la fenêtre annonce « server is ready »
    Quand je réponds « Done » dans la fenêtre
    Alors le plugin « server » est « On in every session, 6 functions »
    Quand la page tarde à relire ses plugins
    Et je retire « whoami » de « server », puis « search_docs » dès que le premier choix est enregistré
    Alors le plugin « server » est « On in every session, 4 functions »
    Et « server » n'affiche aucun refus

  Scénario: ouvrir une fiche n’importe où sur sa ligne et la régler au clavier
    Étant donné le vrai service des bots
    Et un éditeur de plugins fictif
    Et l'interface ouverte sur la session
    Quand j'ouvre les plugins globaux
    Et je colle l'adresse de cet éditeur
    Et je demande à ajouter « server »
    Et je réponds « Connect » dans la fenêtre
    Alors la fenêtre annonce « server is ready »
    Quand je réponds « Done » dans la fenêtre
    Alors seule la fiche « server » est ouverte
    Quand je clique sur l'état de « server », à côté de son nom
    Alors aucune fiche n'est ouverte
    Quand j'ouvre la fiche « server » au clavier
    Alors seule la fiche « server » est ouverte
    Quand je choisis d'essayer la fonction « whoami » de « server » au clavier
    Alors le curseur reste sur le choix de la fonction de « server »

  Scénario: ne pas prendre un serveur importé pour celui dont il porte le nom
    Étant donné le vrai service des bots
    Et l'interface ouverte sur la session
    Quand j'ouvre les plugins globaux
    Et j'ouvre mes plugins installés
    Et j'importe un serveur nommé « github » qui mène ailleurs
    Et je reviens au catalogue de plugins
    Alors le plugin « GitHub » annonce « Name used by a custom plugin » avant tout ajout
    Et le catalogue ne dit pas que « GitHub » est installé

  Scénario: lire l’état de chaque plugin sans ouvrir sa fiche
    Étant donné le vrai service des bots
    Et un éditeur de plugins fictif
    Et l'interface ouverte sur la session
    Quand j'ouvre les plugins globaux
    Et je choisis un fichier mcp.json avec deux serveurs de cet éditeur
    Et je demande à ajouter « docs »
    Et je limite ce plugin à la session ouverte
    Et je réponds « Connect » dans la fenêtre
    Alors la fenêtre annonce « docs is ready »
    Quand je réponds « Done » dans la fenêtre
    Et je demande à ajouter « tickets »
    Et je réponds « Connect » dans la fenêtre
    Alors la fenêtre annonce « tickets is ready »
    Quand je réponds « Done » dans la fenêtre
    Alors seule la fiche « tickets » est ouverte
    Et le plugin « docs » est « On only in “Voyage”, 6 functions »
    Quand j'ouvre la fiche « docs »
    Alors seule la fiche « docs » est ouverte
    Et le plugin « tickets » est « On in every session, 6 functions »

  Scénario: créer un jeton GitHub depuis la fenêtre d’ajout
    Étant donné le vrai service des bots
    Et un éditeur de plugins fictif
    Et cet éditeur n'accepte qu'une clé
    Et l'interface ouverte sur la session
    Quand j'ouvre les plugins globaux
    Et j'ajoute le plugin « GitHub » du catalogue
    Alors la fenêtre annonce « Connect GitHub »
    Et la fenêtre mène à « https://github.com/settings/personal-access-tokens/new »
    Quand je réponds « Connect » dans la fenêtre
    Alors la fenêtre annonce « GitHub needs a key »
    Et la fenêtre mène à « https://github.com/settings/personal-access-tokens/new »
    Quand je saisis la clé de mon compte
    Et je réponds « Connect » dans la fenêtre
    Alors la fenêtre annonce « GitHub is ready »
    Quand je réponds « Done » dans la fenêtre
    Et je reviens au catalogue de plugins
    Alors le plugin « GitHub » du catalogue mène à sa fiche

  Scénario: ajouter un programme collé puis le couper et le rallumer sans ressaisir sa clé
    Étant donné le vrai service des bots
    Et un éditeur de plugins fictif
    Et l'interface ouverte sur la session
    Quand j'ouvre les plugins globaux
    Et je colle un mcp.json qui lance un programme de notes
    Alors Octave reconnaît « city-notes » sans rien lancer ni joindre
    Quand je demande à ajouter « city-notes »
    Alors la fenêtre annonce « Add city-notes »
    Et la fenêtre explique « It can read your files and use the network »
    Quand je limite ce plugin à la session ouverte
    Et je réponds « Start » dans la fenêtre
    Alors la fenêtre annonce « city-notes needs a value »
    Quand je saisis la valeur « NOTES CODE » demandée
    Et je réponds « Connect » dans la fenêtre
    Alors la fenêtre annonce « city-notes is ready »
    Quand je réponds « Done » dans la fenêtre
    Alors le plugin « city-notes » est « On only in “Voyage”, 1 function »
    Et seule la session ouverte peut utiliser « city-notes »
    Quand je désactive le plugin « city-notes »
    Alors le plugin « city-notes » est « Off »
    Quand j'active le plugin « city-notes »
    Et je réponds « Start » dans la fenêtre
    Alors la fenêtre annonce « city-notes is ready »
    Quand je réponds « Done » dans la fenêtre
    Et j'essaie le plugin « city-notes » avec son exemple
    Alors le plugin « city-notes » trouve « Paris · Book the train on Friday. · stdio »
    Quand je supprime le plugin « city-notes » après confirmation
    Alors les plugins indiquent « No plugins installed »

  Scénario: essayer aussitôt une demande après avoir ajouté un plugin du catalogue
    Étant donné le vrai service des bots
    Et un éditeur de plugins fictif
    Et l'interface ouverte sur la session
    Quand j'ouvre les plugins globaux
    Et je cherche le plugin « Exa »
    Et j'ajoute le plugin « Exa » du catalogue
    Alors la fenêtre annonce « Connect Exa »
    Quand je réponds « Connect » dans la fenêtre
    Alors la fenêtre annonce « Exa is ready »
    Quand je réponds « Ask it now » dans la fenêtre
    Alors la zone de saisie contient « Find recent articles on battery recycling and summarize them. »
    Quand j'ouvre les plugins globaux
    Et j'ouvre mes plugins installés
    Alors le plugin « Exa » est « On in every session, 6 functions »

  Scénario: donner une clé quand le service n’accepte pas la connexion automatique
    Étant donné le vrai service des bots
    Et un éditeur de plugins fictif
    Et cet éditeur n'accepte qu'une clé
    Et l'interface ouverte sur la session
    Quand j'ouvre les plugins globaux
    Et je colle l'adresse de cet éditeur
    Et je demande à ajouter « server »
    Et je réponds « Connect » dans la fenêtre
    Alors la fenêtre annonce « server needs a key »
    Quand je saisis une clé refusée par l'éditeur
    Et je réponds « Connect » dans la fenêtre
    Alors la fenêtre annonce « server needs a key »
    Et la fenêtre explique « did not accept the key saved here »
    Quand je saisis la clé de mon compte
    Et je réponds « Connect » dans la fenêtre
    Alors la fenêtre annonce « server is ready »

  Scénario: prévenir quand la page de connexion appartient à un autre site que le serveur
    Étant donné le vrai service des bots
    Et un éditeur de plugins fictif
    Et cet éditeur fait connecter ses comptes sur un autre site
    Et l'interface ouverte sur la session
    Quand j'ouvre les plugins globaux
    Et je colle l'adresse de cet éditeur
    Et je demande à ajouter « server »
    Et je réponds « Connect » dans la fenêtre
    Alors la fenêtre annonce « Sign in to server »
    Et la fenêtre explique « Continue only if you trust both »

  Scénario: redemander mon accord quand la page de connexion change en route
    Étant donné le vrai service des bots
    Et un éditeur de plugins fictif
    Et cet éditeur demande un compte
    Et l'interface ouverte sur la session
    Quand j'ouvre les plugins globaux
    Et je colle l'adresse de cet éditeur
    Et je demande à ajouter « server »
    Et je réponds « Connect » dans la fenêtre
    Alors la fenêtre annonce « Sign in to server »
    Et la fenêtre explique « should ask you to approve Octave »
    Quand cet éditeur change de site de connexion
    Et je réponds « Continue » dans la fenêtre
    Alors la fenêtre explique « now sends you to localhost »
    Et la fenêtre explique « Continue only if you trust both »
    Quand je réponds « Start again » dans la fenêtre
    Et j'accepte sur le site de l'éditeur
    Alors la fenêtre annonce « server is ready »

  Scénario: ressaisir une clé que l’éditeur n’accepte plus
    Étant donné le vrai service des bots
    Et un éditeur de plugins fictif
    Et cet éditeur attend une clé dans ses réglages
    Et l'interface ouverte sur la session
    Quand j'ouvre les plugins globaux
    Et je colle un mcp.json qui laisse cette clé à remplir
    Et je demande à ajouter « vendor »
    Et je réponds « Connect » dans la fenêtre
    Alors la fenêtre annonce « vendor needs a value »
    Quand je saisis la valeur « X-Api-Key » demandée
    Et je réponds « Connect » dans la fenêtre
    Alors la fenêtre annonce « vendor is ready »
    Quand je réponds « Done » dans la fenêtre
    Alors le plugin « vendor » est « On in every session, 6 functions »
    Quand cet éditeur remplace ma clé
    Et je lance la fonction « whoami » de « vendor »
    Alors le plugin « vendor » est « refused the key you gave »
    Quand je clique sur « Replace the key » dans la fiche « vendor »
    Et je réponds « Connect » dans la fenêtre
    Alors la fenêtre annonce « vendor needs a value »
    Quand je saisis la nouvelle clé « X-Api-Key »
    Et je réponds « Connect » dans la fenêtre
    Alors la fenêtre annonce « vendor is ready »
    Quand je réponds « Done » dans la fenêtre
    Alors le plugin « vendor » est « On in every session, 6 functions »

  Scénario: remettre à plus tard le choix des fonctions arrête le programme
    Étant donné le vrai service des bots
    Et l'interface ouverte sur la session
    Quand j'ouvre les plugins globaux
    Et je colle un mcp.json qui lance un programme capable seulement de modifier
    Et je demande à ajouter « cities »
    Et je réponds « Start » dans la fenêtre
    Alors la fenêtre annonce « Choose what cities can do »
    Quand je réponds « Later » dans la fenêtre
    Alors le plugin « cities » est « Off »
    Et ce programme est arrêté

  Scénario: coller une clé quand l’éditeur refuse Octave pendant la connexion
    Étant donné le vrai service des bots
    Et un éditeur de plugins fictif
    Et cet éditeur demande un compte mais refuse les nouvelles applications
    Et l'interface ouverte sur la session
    Quand j'ouvre les plugins globaux
    Et je colle l'adresse de cet éditeur
    Et je demande à ajouter « server »
    Et je réponds « Connect » dans la fenêtre
    Alors la fenêtre annonce « Sign in to server »
    Quand je réponds « Continue » dans la fenêtre
    Alors la fenêtre annonce « server needs a key »
    Et la fenêtre explique « did not accept Octave as an app »

  Scénario: renoncer pendant l’enregistrement ne laisse rien
    Étant donné le vrai service des bots
    Et un éditeur de plugins fictif
    Et un coffre du système lent
    Et l'interface ouverte sur la session
    Quand j'ouvre les plugins globaux
    Et je colle l'adresse de cet éditeur
    Et je demande à ajouter « server »
    Et je réponds « Connect » dans la fenêtre
    Et je réponds « Cancel » dans la fenêtre
    Alors la fenêtre des plugins est fermée
    Quand le coffre du système a fini d'enregistrer
    Et j'ouvre mes plugins installés
    Alors les plugins indiquent « No plugins installed »
    Et cet éditeur n'a jamais été contacté

  Scénario: quitter la page pendant une connexion ne laisse rien
    Étant donné le vrai service des bots
    Et un éditeur de plugins fictif
    Et cet éditeur demande un compte
    Et l'interface ouverte sur la session
    Quand j'ouvre les plugins globaux
    Et je colle l'adresse de cet éditeur
    Et je demande à ajouter « server »
    Et je réponds « Connect » dans la fenêtre
    Alors la fenêtre annonce « Sign in to server »
    Quand je reviens en arrière dans le navigateur
    Et j'ouvre les plugins globaux
    Et j'ouvre mes plugins installés
    Alors les plugins indiquent « No plugins installed »

  Scénario: rallumer un plugin réservé à une session ne l’ouvre pas aux autres
    Étant donné le vrai service des bots
    Et un éditeur de plugins fictif
    Et l'interface ouverte sur la session
    Quand j'ouvre les plugins globaux
    Et je colle l'adresse de cet éditeur
    Et je demande à ajouter « server »
    Et je limite ce plugin à la session ouverte
    Et je réponds « Connect » dans la fenêtre
    Alors la fenêtre annonce « server is ready »
    Quand je réponds « Done » dans la fenêtre
    Et je désactive le plugin « server »
    Et j'active le plugin « server »
    Et je réponds « Connect » dans la fenêtre
    Alors la fenêtre annonce « server is ready »
    Quand je réponds « Done » dans la fenêtre
    Alors seule la session ouverte peut utiliser « server »

  Scénario: se reconnecter garde l’accès déjà donné à une autre session
    Étant donné le vrai service des bots
    Et un éditeur de plugins fictif
    Et une autre session « Budget » servie par un second moteur du lanceur
    Et l'interface ouverte sur la session
    Quand j'ouvre les plugins globaux
    Et je colle l'adresse de cet éditeur
    Et je demande à ajouter « server »
    Et je limite ce plugin à la session ouverte
    Et je réponds « Connect » dans la fenêtre
    Alors la fenêtre annonce « server is ready »
    Quand je réponds « Done » dans la fenêtre
    Et je donne « server » à l'autre session
    Et cet éditeur se met à demander un compte
    Et je lance la fonction « whoami » de « server »
    Alors le plugin « server » est « sign in »
    Quand je clique sur « Sign in » dans la fiche « server »
    Alors la fenêtre propose de garder les sessions déjà autorisées
    Quand je réponds « Connect » dans la fenêtre
    Alors la fenêtre annonce « Sign in to server »
    Quand je réponds « Continue » dans la fenêtre
    Et j'accepte sur le site de l'éditeur
    Alors la fenêtre annonce « server is ready »
    Quand je réponds « Done » dans la fenêtre
    Alors l'autre session peut toujours utiliser « server »

  Plan du Scénario: suivre un plugin laissé allumé dont le serveur ne répond plus, quand il <suite>
    Étant donné le vrai service des bots
    Et un éditeur de plugins fictif
    Et cet éditeur attend une clé dans ses réglages
    Et l'interface ouverte sur la session
    Quand j'ouvre les plugins globaux
    Et je colle un mcp.json qui laisse cette clé à remplir
    Et je demande à ajouter « vendor »
    Et je réponds « Connect » dans la fenêtre
    Et je saisis la valeur « X-Api-Key » demandée
    Et je réponds « Connect » dans la fenêtre
    Alors la fenêtre annonce « vendor is ready »
    Quand je réponds « Done » dans la fenêtre
    Et cet éditeur remplace ma clé
    Et je lance la fonction « whoami » de « vendor »
    Alors le plugin « vendor » est « refused the key you gave »
    Quand cet éditeur ne répond plus
    Et je clique sur « Replace the key » dans la fiche « vendor »
    Et je réponds « Connect » dans la fenêtre
    Et je saisis la valeur « X-Api-Key » demandée
    Et je réponds « Connect » dans la fenêtre
    Alors Octave attend cet éditeur
    Quand cet éditeur <suite>
    Et je réponds « Cancel » dans la fenêtre
    Et <geste>
    Alors le plugin « vendor » est « <état> »

    Exemples:
      | suite                               | geste                                               | état             |
      | accepte de nouveau mon ancienne clé | j'attends sans rien faire                           | On in every session, 6 functions |
      | reste muet                          | je désactive le plugin « vendor » | Off              |

  Scénario: garder ce que j’écris pendant qu’Octave attend un serveur absent
    Étant donné le vrai service des bots
    Et un éditeur de plugins fictif
    Et cet éditeur attend une clé dans ses réglages
    Et l'interface ouverte sur la session
    Quand j'ouvre les plugins globaux
    Et je colle un mcp.json qui laisse cette clé à remplir
    Et je demande à ajouter « vendor »
    Et je réponds « Connect » dans la fenêtre
    Et je saisis la valeur « X-Api-Key » demandée
    Et je réponds « Connect » dans la fenêtre
    Alors la fenêtre annonce « vendor is ready »
    Quand je réponds « Done » dans la fenêtre
    Et cet éditeur remplace ma clé
    Et je lance la fonction « whoami » de « vendor »
    Alors le plugin « vendor » est « refused the key you gave »
    Quand cet éditeur ne répond plus
    Et je clique sur « Replace the key » dans la fiche « vendor »
    Et je réponds « Connect » dans la fenêtre
    Et je saisis la valeur « X-Api-Key » demandée
    Et je réponds « Connect » dans la fenêtre
    Alors Octave attend cet éditeur
    Quand je réponds « Cancel » dans la fenêtre
    Et je commence à écrire un serveur nommé « brouillon »
    Et la page ne joint plus le service pendant quelques secondes
    Alors le serveur que j'écris s'appelle toujours « brouillon »
    Quand j'abandonne ce serveur
    Et la page ne joint plus le service pendant quelques secondes
    Alors la fiche « vendor » dit « Octave will try again »
    Quand je commence à changer l'adresse de « vendor » pour « https://brouillon.example/mcp »
    Et cet éditeur accepte de nouveau mon ancienne clé
    Alors le plugin « vendor » est « On in every session, 6 functions »
    Et l'adresse que j'écris est toujours « https://brouillon.example/mcp »
    Quand je referme puis rouvre la fiche « vendor »
    Alors l'adresse que j'écris est toujours « https://brouillon.example/mcp »

  Scénario: voir les réglages d’un programme collé avant de l’accepter
    Étant donné le vrai service des bots
    Et l'interface ouverte sur la session
    Quand j'ouvre les plugins globaux
    Et je colle un mcp.json qui règle aussi le dossier et le réseau d'un programme
    Et je demande à ajouter « relay »
    Alors la fenêtre annonce « Add relay »
    Et la fenêtre explique « Works in /tmp. Sets HTTPS_PROXY, RELAY_CODE. »
    Et la fenêtre ne montre pas « private-demo-value »

  Scénario: renoncer à rallumer un plugin arrête l’essai et le laisse éteint
    Étant donné le vrai service des bots
    Et un éditeur de plugins fictif
    Et l'interface ouverte sur la session
    Quand j'ouvre les plugins globaux
    Et je colle l'adresse de cet éditeur
    Et je demande à ajouter « server »
    Et je réponds « Connect » dans la fenêtre
    Alors la fenêtre annonce « server is ready »
    Quand je réponds « Done » dans la fenêtre
    Et je désactive le plugin « server »
    Et cet éditeur ne répond plus
    Et j'active le plugin « server »
    Et je réponds « Connect » dans la fenêtre
    Alors Octave attend cet éditeur
    Quand je réponds « Cancel » dans la fenêtre
    Alors la fenêtre des plugins est fermée
    Et Octave n'attend plus cet éditeur
    Et le plugin « server » est « Off »

  Scénario: modifier un plugin connu sans perdre son nom
    Étant donné le vrai service des bots
    Et l'interface ouverte sur la session
    Quand j'ouvre les plugins globaux
    Et j'ouvre mes plugins installés
    Et j'importe Chrome DevTools sans le lancer
    Et je modifie le plugin « Chrome DevTools » sans rien changer
    Alors le plugin « Chrome DevTools » est « Off »

  Scénario: ajouter l’un après l’autre les serveurs d’un même fichier
    Étant donné le vrai service des bots
    Et un éditeur de plugins fictif
    Et l'interface ouverte sur la session
    Quand j'ouvre les plugins globaux
    Et je choisis un fichier mcp.json avec deux serveurs de cet éditeur
    Et je demande à ajouter « docs »
    Et je réponds « Connect » dans la fenêtre
    Alors la fenêtre annonce « docs is ready »
    Quand je réponds « Done » dans la fenêtre
    Alors il reste « tickets » à ajouter
    Quand je demande à ajouter « tickets »
    Et je réponds « Connect » dans la fenêtre
    Alors la fenêtre annonce « tickets is ready »
    Quand je réponds « Done » dans la fenêtre
    Alors le plugin « tickets » est « On in every session, 6 functions »
    Et le plugin « docs » est « On in every session, 6 functions »

  Scénario: réessayer après une panne, ou renoncer sans rien laisser
    Étant donné le vrai service des bots
    Et un éditeur de plugins fictif
    Et cet éditeur est en panne
    Et l'interface ouverte sur la session
    Quand j'ouvre les plugins globaux
    Et je colle l'adresse de cet éditeur
    Et je demande à ajouter « server »
    Et je réponds « Connect » dans la fenêtre
    Alors la fenêtre explique « answered with an error (HTTP 503) »
    Quand je réponds « Cancel » dans la fenêtre
    Et j'ouvre mes plugins installés
    Alors les plugins indiquent « No plugins installed »
    Quand je reviens au catalogue de plugins
    Et je colle l'adresse de cet éditeur
    Et je demande à ajouter « server »
    Et je réponds « Connect » dans la fenêtre
    Alors la fenêtre explique « answered with an error (HTTP 503) »
    Quand cet éditeur fonctionne de nouveau
    Et je réponds « Try again » dans la fenêtre
    Alors la fenêtre annonce « server is ready »

  Scénario: choisir un fichier mcp.json sans montrer les clés qu’il contient
    Étant donné le vrai service des bots
    Et l'interface ouverte sur la session
    Quand j'ouvre les plugins globaux
    Et je choisis un fichier sans serveur
    Alors les plugins indiquent « Octave did not find a server in this file »
    Quand je choisis un fichier mcp.json avec deux serveurs
    Alors Octave reconnaît les serveurs « first » et « second » sans montrer leurs clés

  Scénario: ne rien enregistrer tant que le coffre du système reste fermé
    Étant donné le vrai service des bots
    Et un éditeur de plugins fictif
    Et un coffre du système fermé
    Et l'interface ouverte sur la session
    Quand j'ouvre les plugins globaux
    Et je colle l'adresse de cet éditeur
    Et je demande à ajouter « server »
    Et je réponds « Connect » dans la fenêtre
    Alors la fenêtre explique « Check your keychain »
    Quand j'ouvre le coffre du système
    Et je réponds « Try again » dans la fenêtre
    Alors la fenêtre annonce « server is ready »

  Scénario: lire sur téléphone pourquoi un plugin est en panne, à côté du bouton qui le répare
    Étant donné une fenêtre étroite comme un téléphone
    Et le vrai service des bots
    Et un éditeur de plugins fictif
    Et cet éditeur attend une clé dans ses réglages
    Et l'interface ouverte sur la session
    Quand j'ouvre les plugins globaux
    Et je colle un mcp.json qui laisse cette clé à remplir
    Et je demande à ajouter « vendor »
    Et je réponds « Connect » dans la fenêtre
    Et je saisis la valeur « X-Api-Key » demandée
    Et je réponds « Connect » dans la fenêtre
    Alors la fenêtre annonce « vendor is ready »
    Quand je réponds « Done » dans la fenêtre
    Et cet éditeur remplace ma clé
    Et je lance la fonction « whoami » de « vendor »
    Alors le plugin « vendor » est « refused the key you gave »
    Et l'état de « vendor » tient en quatre lignes au plus
    Quand je clique sur « Replace the key » dans la fiche « vendor »
    Alors la fenêtre annonce « Connect vendor »

  Scénario: retrouver la session après avoir consulté le catalogue sur téléphone
    Étant donné une fenêtre étroite comme un téléphone
    Et le vrai service des bots
    Et l'interface ouverte sur la session
    Quand j'ouvre les plugins globaux
    Alors le catalogue de plugins est accessible
    Quand je ferme les plugins
    Alors la session est de nouveau au repos

  Scénario: connecter Gmail avec mon compte Google et savoir ce qu’Octave pourra faire
    Étant donné le vrai service des bots
    Et l'app Google d'Octave et un Google simulé
    Et l'interface ouverte sur la session
    Quand j'ouvre les plugins globaux
    Alors le catalogue propose ces plugins, sans rien d'autre :
      | Google   | Gmail, Google Drive, Google Calendar |
      | Code     | GitHub, Context7, Sentry, Supabase   |
      | Projects | Linear, Notion, Jira Cloud           |
      | Web      | Playwright, Chrome DevTools, Exa     |
      | Research | PubMed, arXiv                        |
    Et le plugin « Gmail » annonce « Your account » avant tout ajout
    Quand j'ajoute le plugin « Gmail » du catalogue
    Alors la fenêtre annonce « Connect Gmail »
    Et la fenêtre explique « Connects to gmailmcp.googleapis.com »
    Et la fenêtre explique « You sign in on Google’s site »
    Quand je réponds « Connect » dans la fenêtre
    Alors la fenêtre annonce « Sign in to Gmail »
    Et la fenêtre explique « It prepares drafts only if you turn that on, and has no function to send. »
    Et la fenêtre explique « goes to the AI model you use there »
    Et la fenêtre ne montre pas « is on another site »
    Quand je réponds « Continue » dans la fenêtre
    Et j'accepte Octave sur la page de Google simulée
    Alors la fenêtre annonce « Gmail is ready »
    Et la fonction « create_draft », qui peut modifier quelque chose, attend mon choix
    Et la fenêtre ne montre pas « send message »
    Quand je réponds « Ask it now » dans la fenêtre
    Alors la zone de saisie contient « Which emails from this week still need a reply from me? »
    Quand j'ouvre les plugins globaux
    Et j'ouvre mes plugins installés
    Alors le plugin « Gmail » est « On in every session, 6 functions »
    Et aucun bouton « Set up Gmail » n'est proposé dans les options avancées

  @jira
  Scénario: vérifier Jira Cloud sans donner automatiquement accès à mes tickets
    Étant donné Octave ouvert sans projet
    Et le vrai service des bots
    Et une connexion Jira simulée
    Quand j'ouvre l'interface sans projet
    Et j'ouvre les plugins globaux
    Et je cherche le plugin « Jira »
    Alors seul le plugin « Jira Cloud » est proposé
    Quand j'ajoute le plugin « Jira Cloud » du catalogue
    Alors le plugin « Jira Cloud » attend mon accord pour la connexion
    Et le plugin « Jira Cloud » ne peut pas être activé
    Quand je confirme la connexion Jira sur le site de démonstration
    Alors les plugins indiquent « Demo · octave-demo.atlassian.net »
    Quand j'active le plugin « Jira Cloud »
    Alors le plugin « Jira Cloud » est « no session can use it yet »
    Quand je consulte le ticket Jira de démonstration
    Alors les plugins indiquent « Keep drafts when offline »
    Quand je déconnecte Jira Cloud
    Alors le plugin « Jira Cloud » ne peut pas être activé
    Et le plugin « Jira Cloud » attend mon accord pour la connexion

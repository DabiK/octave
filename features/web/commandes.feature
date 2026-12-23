# language: fr
# Commandes de la zone de saisie : /compact, /context, /advisor et /help, proposées dès qu'on tape « / ».
Fonctionnalité: Commandes de la zone de saisie
  Un message qui commence par une commande ne part pas à l'agent : la page l'exécute. Taper « / » propose les
  commandes avec ce qu'elles font. /compact demande au principal de résumer son contexte, avec une consigne
  facultative sur ce qu'il faut garder : la synthèse a lieu au prochain appel du modèle, et le fil dit ce qu'elle a
  donné. /context ouvre la répartition du contexte. /advisor dit quel modèle les agents consultent et permet d'en
  changer. Un texte qui commence par un chemin, comme « /usr/bin », part
  comme un message ; pour un chemin court qui ressemble à une commande, l'avis offre de l'envoyer tel quel.

  Scénario: taper « / » propose les commandes ; Tab complète, Entrée exécute, Échap ferme la liste
    Étant donné un principal dont le fournisseur a mesuré le contexte à 117 900 jetons sur 400 000
    Et l'interface ouverte sur la session
    Quand je tape « / » dans la zone de saisie
    Alors la zone de saisie propose les commandes « /compact », « /context », « /advisor », « /help » et « /btw »
    Quand je ferme la liste des commandes par Échap
    Alors la zone de saisie ne propose plus de commande
    Quand je tape « /co » dans la zone de saisie
    Alors la zone de saisie propose les commandes « /compact » et « /context »
    Quand je complète par Tab la commande qui suit la première
    Alors la zone de saisie contient « /context »
    Et la zone de saisie ne propose plus de commande
    Quand je tape « /cont » dans la zone de saisie
    Et je valide par Entrée la commande proposée
    Alors le panneau du contexte donne le total « 117.9 k / 400 k tokens · 29% », « measured by provider »
    Et la zone de saisie est vide

  Scénario: au repos, /compact demande une synthèse pour le prochain message, et le fil montre ce qu'elle a donné
    Étant donné un principal dont le fournisseur a mesuré le contexte à 117 900 jetons sur 400 000
    Et un moteur dont la compaction ramène le contexte à 21 400 jetons
    Et l'interface ouverte sur la session
    Quand j'envoie le message « /compact garde les chemins et les résultats vérifiés »
    Alors la zone de saisie dit « Compaction requested. It will run before the reply to your next message. »
    Et la zone de saisie est vide
    Et le fil ne montre aucun message
    Quand j'envoie le message « Continue »
    Alors le fil dit « Context compacted at your request, with your instructions · 117.9 k → 21.4 k tokens »
    Et le fil montre la réponse « Réponse à Continue »
    Et le fil ne montre que mon message « Continue »
    Et l'indicateur de contexte affiche « 21.4 k / 400 k · 5% »

  Scénario: pendant un tour, /compact ne réoriente pas l'agent
    Étant donné un moteur dont la compaction ramène le contexte à 21 400 jetons
    Et un agent dont le tour attend sa prochaine décision
    Et l'interface ouverte sur la session
    Et j'envoie le message « Relis la MR »
    Et la page montre le tour en cours
    Quand j'envoie le message « /compact »
    Alors la zone de saisie dit « Compaction requested. It will run on the next model call. »
    Et le fil ne montre plus de réorientation en attente
    Quand l'agent termine son tour sans lire d'autre réorientation
    Alors le fil dit « Context compacted at your request · 21.4 k tokens »
    Et le fil ne montre que mon message « Relis la MR »
    Et la session est de nouveau au repos

  Scénario: une compaction refusée le dit dans le fil
    Étant donné un moteur dont la compaction est refusée faute d'historique
    Et l'interface ouverte sur la session
    Quand j'envoie le message « /compact »
    Alors la zone de saisie dit « Compaction requested. It will run before the reply to your next message. »
    Quand j'envoie le message « Continue »
    Alors le fil dit « Compaction declined: history too short. »

  Scénario: un moteur sans compaction refuse /compact et garde la saisie
    Étant donné un moteur dont la session n'a pas de compaction
    Et l'interface ouverte sur la session
    Quand j'envoie le message « /compact garde tout »
    Alors la zone de saisie signale « Compaction is disabled for this session. »
    Et la zone de saisie contient « /compact garde tout »
    Et le fil ne montre aucun message

  Scénario: hors ligne, /compact n'attend pas la reconnexion et ne part jamais comme message
    Étant donné une connexion entre la page et le moteur qui peut tomber
    Et un moteur dont la compaction ramène le contexte à 21 400 jetons
    Et l'interface ouverte sur la session
    Quand la connexion au moteur tombe
    Et j'envoie le message « /compact »
    Alors la zone de saisie signale « Offline. The command was not sent. »
    Et la zone de saisie contient « /compact »
    Quand le moteur redevient joignable
    Alors le bandeau de connexion a disparu
    Quand j'envoie le message « Bonjour »
    Alors le fil montre la réponse « Réponse à Bonjour »
    Et le fil ne montre que mon message « Bonjour »
    Et le fil ne dit pas « Context compacted at your request · 21.4 k tokens »

  Scénario: /compact status ouvre la répartition du contexte, comme dans le chat du terminal
    Étant donné un principal dont le fournisseur a mesuré le contexte à 117 900 jetons sur 400 000
    Et un moteur dont la compaction ramène le contexte à 21 400 jetons
    Et l'interface ouverte sur la session
    Quand j'envoie le message « /compact status »
    Alors le panneau du contexte donne le total « 117.9 k / 400 k tokens · 29% », « measured by provider »
    Et la zone de saisie est vide
    Quand j'envoie le message « Continue »
    Alors le fil montre la réponse « Réponse à Continue »
    Et le fil ne dit pas « Context compacted at your request, with your instructions · 117.9 k → 21.4 k tokens »

  Scénario: /help propose la liste des commandes
    Étant donné l'interface ouverte sur la session
    Quand j'envoie le message « /help »
    Alors la zone de saisie propose les commandes « /compact », « /context », « /advisor », « /help » et « /btw »

  Scénario: /advisor dit quel modèle les agents consultent, le remplace ou le coupe
    Étant donné un moteur réglé sur le modèle « opencode-go/deepseek-v4.1-flash », avec ChatGPT et OpenCode Go connectés
    Et l'interface ouverte sur la session
    Quand j'envoie le message « /advisor »
    Alors la zone de saisie dit « Current advisor: openai/gpt-essai-pro. Change it with /advisor provider/model or turn it off with /advisor off. »
    Et la zone de saisie est vide
    Quand j'envoie le message « /advisor openai/gpt-essai »
    Alors la zone de saisie dit « Advisor: openai/gpt-essai. Workers inherit it. »
    Quand j'envoie le message « /advisor »
    Alors la zone de saisie dit « Current advisor: openai/gpt-essai. Change it with /advisor provider/model or turn it off with /advisor off. »
    Quand j'envoie le message « /advisor openai/inconnu »
    Alors la zone de saisie signale « Modèle inconnu : openai/inconnu. »
    Et la zone de saisie contient « /advisor openai/inconnu »
    Quand j'envoie le message « /advisor off »
    Alors la zone de saisie dit « Advisor off. Workers inherit this setting. »
    Et le fil ne montre aucun message

  Scénario: une commande inconnue reste dans la saisie, et l'avis offre de l'envoyer comme message
    Étant donné l'interface ouverte sur la session
    Quand j'envoie le message « /compcat »
    Alors la zone de saisie signale « Unknown command: /compcat. Type / to see commands. »
    Et la zone de saisie contient « /compcat »
    Et le fil ne montre aucun message
    Quand j'envoie le message « /tmp est plein »
    Alors la zone de saisie signale « Unknown command: /tmp. Type / to see commands. »
    Quand je tape « /compact garde tout » dans la zone de saisie
    Alors l'avis n'offre plus d'envoyer ma saisie comme message
    Quand je tape « /tmp est plein » dans la zone de saisie
    Et j'envoie quand même ma saisie comme message
    Alors le fil montre mon message « /tmp est plein »
    Quand j'envoie le message « /usr/bin est en lecture seule »
    Alors le fil montre mon message « /usr/bin est en lecture seule »

  Scénario: une commande tapée à l'accueil s'exécute dans la session au lieu de partir à l'agent
    Étant donné la fenêtre de choix de dossier du système, où l'on choisira le dossier « site »
    Et l'interface ouverte sur la session
    Quand j'ouvre l'accueil
    Et je choisis un dossier dans la fenêtre du système depuis l'accueil
    Et je lance depuis l'accueil la session « /compcat »
    Alors la zone de saisie signale « Unknown command: /compcat. Type / to see commands. »
    Et la zone de saisie contient « /compcat »
    Et le fil ne montre aucun message

  Scénario: discuter dans un aparté pendant le tour et après sa fin, puis effacer le fil
    Étant donné un agent dont le tour attend sa prochaine décision
    Et un moteur qui répond en aparté
    Et l'interface ouverte sur la session
    Et j'envoie le message « Relis la MR »
    Et la page montre le tour en cours
    Quand j'envoie le message « /btw Pourquoi SQLite ? »
    Alors l'aparté affiche « Aparté 1 – Pourquoi SQLite ? »
    Et le fil ne montre plus de réorientation en attente
    Quand l'agent termine son tour sans lire d'autre réorientation
    Et la session est de nouveau au repos
    Et je demande en aparté « Et la concurrence ? »
    Alors l'aparté affiche « Aparté 2 – Et la concurrence ? »
    Et le fil ne montre que mon message « Relis la MR »
    Quand je ferme l'aparté
    Et j'envoie le message « /btw »
    Alors l'aparté est vide

  Scénario: une réorientation rendue ne se mélange pas à une question en aparté
    Étant donné un agent dont le tour attend sa prochaine décision
    Et un moteur qui répond en aparté
    Et l'interface ouverte sur la session
    Et j'envoie le message « Relis la MR »
    Et je réoriente le tour avec « sois bref »
    Et le fil montre la réorientation « sois bref » toujours en attente
    Quand je tape « /btw Question privée » dans la zone de saisie
    Et l'agent termine son tour sans lire d'autre réorientation
    Alors la session est de nouveau au repos
    Et la zone de saisie contient « /btw Question privée »
    Quand je valide par Entrée la commande proposée
    Alors l'aparté affiche « Aparté 1 – Question privée »
    Et la zone de saisie contient de nouveau « sois bref » avec l'avis que le tour s'est terminé avant de la lire

  Scénario: transmettre au principal sans demander une réponse à l’aparté et distinguer attente et remise
    Étant donné un moteur qui répond en aparté
    Et l'interface ouverte sur la session
    Quand j'envoie le message « /btw question confidentielle »
    Alors l'aparté affiche « Aparté 1 – question confidentielle »
    Et le fil ne montre aucun message
    Quand je transmets directement au principal « Vérifie SQLite » depuis l'aparté
    Alors le principal affiche le message BTW « Vérifie SQLite » avec le statut « Queued »
    Et l'aparté affiche « Queued for main »
    Et la session est de nouveau au repos
    Quand j'envoie le message « Continue »
    Alors le principal affiche le message BTW « Vérifie SQLite » avec le statut « Delivered »
    Et l'aparté affiche « Delivered to main »
    Et le fil ne montre que mon message « Continue »
    Quand je demande en aparté « Et après ? »
    Alors l'aparté affiche « Aparté 2 – Et après ? »

  Scénario: demander une réponse immédiate au principal depuis l’aparté au repos
    Étant donné un moteur qui répond en aparté
    Et l'agent qui répondra « PONG » à son réveil
    Et l'interface ouverte sur la session
    Quand j'envoie le message « /btw »
    Et je demande directement au principal « Réponds seulement PONG » depuis l'aparté
    Alors le fil montre la réponse « PONG »
    Et le principal affiche le message BTW « Réponds seulement PONG » avec le statut « Delivered »
    Et le fil ne montre aucun message de ma part
    Et la session est de nouveau au repos

# language: fr
Fonctionnalité: Comprendre comment Octave travaille
  Deux écrans expliquent la session Python et les agents qu'elle lance. Ils ne changent aucun réglage et se rouvrent quand
  on veut. Après un premier lancement, trois repères montrent les mêmes idées dans la première session.

  Scénario: suivre l'introduction depuis la bienvenue jusqu'à la connexion
    Étant donné un moteur dont aucun fournisseur n'est connecté
    Quand j'ouvre l'interface pour un premier lancement
    Et je demande comment Octave travaille
    Alors l'introduction montre « One tool. It stays open. »
    Et la session de l'introduction garde « files »
    Quand j'avance dans l'introduction par « Ask a second question »
    Alors la session de l'introduction garde « files, top, total »
    Quand j'avance dans l'introduction par « Ask for a check »
    Et j'avance dans l'introduction par « Let the conversation fill up »
    Alors l'introduction résume la conversation
    Et la session de l'introduction garde « files, top, total, diagnose »
    Quand j'avance dans l'introduction par « Next: the agents it starts »
    Alors l'introduction montre « It writes its own team. »
    Quand j'avance dans l'introduction par « Set up Octave »
    Alors le premier lancement propose ChatGPT, Claude et OpenCode Go, tous « Not connected »

  Scénario: comparer un worker et un fork
    Étant donné l'interface ouverte sur la session
    Quand j'ouvre l'adresse « /introduction/agents » dans le même onglet
    Alors l'introduction donne à chaque agent « A fresh Python session »
    Quand je choisis « Fork » dans l'introduction
    Alors l'introduction donne à chaque agent « Its own copy of files, diagnose »

  Scénario: fermer l'introduction rend la page quittée
    Étant donné un moteur réglé sur le modèle « openai/gpt-essai », avec ChatGPT seul connecté
    Et l'interface ouverte sur la session
    Quand j'ouvre les réglages de la sandbox
    Et j'ouvre l'introduction depuis la barre latérale
    Alors l'adresse de la page est « /introduction »
    Quand je passe aux agents de l'introduction
    Et je termine l'introduction
    Alors les réglages sont ouverts sur la section « Subagent sandbox »

  Scénario: Précédent revient des agents à la session Python
    Étant donné l'interface ouverte sur la session
    Quand j'ouvre l'introduction depuis la barre latérale
    Et je passe aux agents de l'introduction
    Alors l'adresse de la page est « /introduction/agents »
    Quand je reviens en arrière dans le navigateur
    Alors l'introduction montre « One tool. It stays open. »
    Quand je ferme l'introduction
    Alors le fil de la session est affiché

  Scénario: trois repères accompagnent la première session
    Étant donné un moteur dont aucun fournisseur n'est connecté
    Et une page ouverte sans le lanceur
    Et un agent qui exécute une cellule affichant « 3 fichiers » puis répond « Voilà. »
    Quand j'ouvre l'interface pour un premier lancement
    Et je termine le premier lancement avec ChatGPT
    Alors aucun repère n'est affiché
    Quand j'envoie le message « Classe les fichiers par taille »
    Alors le repère 1 sur 3 dit « This is the only tool it has »
    Et un lecteur d'écran annonce le premier repère
    Quand je passe au repère suivant
    Alors le repère 2 sur 3 dit « This is what it keeps »
    Et le repère 2 a le focus
    Et le panneau des variables est ouvert
    Quand je passe au repère suivant
    Alors le repère 3 sur 3 dit « Ask a second question »
    Quand je ferme le dernier repère
    Alors aucun repère n'est affiché

  Scénario: passer les repères les fait tous disparaître
    Étant donné un moteur dont aucun fournisseur n'est connecté
    Et une page ouverte sans le lanceur
    Et un agent qui exécute une cellule affichant « 3 fichiers » puis répond « Voilà. »
    Quand j'ouvre l'interface pour un premier lancement
    Et je termine le premier lancement avec ChatGPT
    Et j'envoie le message « Classe les fichiers par taille »
    Et je passe les repères
    Alors aucun repère n'est affiché

  Scénario: une session ordinaire n'affiche aucun repère
    Étant donné un agent qui exécute une cellule affichant « 3 fichiers » puis répond « Voilà. »
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Classe les fichiers par taille »
    Alors le fil montre la réponse « Voilà. »
    Et aucun repère n'est affiché

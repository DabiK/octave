# language: fr
Fonctionnalité: Pièces jointes des messages
  Une image collée ou des fichiers choisis accompagnent un message, sans être envoyés avant validation.

  Scénario: coller une image, choisir deux fichiers et retirer le dernier avant l'envoi
    Étant donné l'interface ouverte sur la session
    Quand je colle une image dans le message
    Alors je vois la miniature de l'image collée
    Quand je joins les fichiers « notes.txt » et « oubli.csv »
    Et je retire la pièce jointe « oubli.csv »
    Et j'envoie le message « Compare ces documents »
    Alors le fil montre mon message « Compare ces documents »
    Et le fil montre mon message « capture.png »
    Et le fil montre mon message « notes.txt »
    Et le fil n'a pas reçu mon message « oubli.csv »
    Et le message n'a plus de pièces jointes

  Scénario: une image seule suffit pour le premier message d'une nouvelle session
    Étant donné l'interface ouverte sur la session
    Quand je joins les fichiers « ancien.txt » et « secret.csv »
    Et j'ouvre l'accueil
    Alors le message n'a plus de pièces jointes
    Quand je colle une image dans le message
    Alors je vois la miniature de l'image collée
    Quand je lance la session sans saisir de texte
    Alors le fil montre mon message « capture.png »
    Et le fil n'a pas reçu mon message « ancien.txt »
    Et le message n'a plus de pièces jointes

  Scénario: une sélection trop volumineuse et une commande laissent l'image prête à envoyer
    Étant donné l'interface ouverte sur la session
    Quand je colle une image dans le message
    Et je joins un fichier de 12 Mio
    Alors la zone de saisie signale « Attachments cannot exceed 12 MiB in total. »
    Quand j'envoie le message « /compact »
    Alors la zone de saisie signale « Attachments cannot be sent with slash commands. »
    Et la zone de saisie contient « /compact »
    Et je vois la miniature de l'image collée
    Et le fil ne montre aucun message

  Scénario: un refus du moteur rend la demande avec sa pièce jointe
    Étant donné l'interface ouverte sur la session
    Et un moteur qui refuse ma demande avec « Model unavailable. »
    Quand je colle une image dans le message
    Alors je vois la miniature de l'image collée
    Quand j'envoie le message « Décris cette image »
    Alors la zone de saisie signale « Model unavailable. »
    Et la zone de saisie contient « Décris cette image »
    Et je vois la miniature de l'image collée

  Scénario: une image ne peut pas réorienter un tour en cours
    Étant donné un agent dont le tour attend sa prochaine décision
    Et l'interface ouverte sur la session
    Quand j'envoie le message « Compare »
    Alors la saisie propose de réorienter et d'arrêter le tour
    Quand je colle une image dans le message
    Alors je vois la miniature de l'image collée
    Quand j'envoie le message « Voici la capture »
    Alors la zone de saisie signale « Wait for the turn to end or remove the attachments to steer. »
    Quand l'agent termine son tour sans lire d'autre réorientation
    Alors la session est de nouveau au repos
    Et la zone de saisie contient « Voici la capture »
    Et je vois la miniature de l'image collée

  Scénario: une image en attente hors ligne part à la reconnexion
    Étant donné une connexion entre la page et le moteur qui peut tomber
    Et l'interface ouverte sur la session
    Quand la connexion au moteur tombe
    Alors le bandeau de connexion dit « Lost connection to the engine »
    Quand je colle une image dans le message
    Alors je vois la miniature de l'image collée
    Quand j'envoie le message « Regarde »
    Alors la saisie hors ligne dit « Attachments are held in this tab until you reconnect. »
    Quand le moteur redevient joignable
    Alors le fil montre mon message « Regarde »
    Et le fil montre mon message « capture.png »
    Et le message n'a plus de pièces jointes

  Scénario: déposer un fichier dans la zone de saisie
    Étant donné l'interface ouverte sur la session
    Quand je dépose le fichier « budget.csv » sur le message
    Alors je peux retirer la pièce jointe « budget.csv »
    Quand j'envoie le message « Additionne »
    Alors le fil montre mon message « budget.csv »

  Scénario: les pièces jointes du brouillon suivent leur session dans l’onglet
    Étant donné la session de la page « Analyse du parseur »
    Et une autre session « Revue du parseur » servie par un second moteur du lanceur
    Et l'interface ouverte sur la session
    Quand je garde le brouillon « Brouillon A » dans la session
    Et je colle une image dans le message
    Alors je vois la miniature de l'image collée
    Quand j'ouvre la session « Revue du parseur » dans la liste des sessions
    Alors l'onglet est en direct sur la session « Revue du parseur »
    Et le message n'a plus de pièces jointes
    Quand je reviens en arrière dans le navigateur
    Alors l'onglet est en direct sur la session « Analyse du parseur »
    Et la zone de saisie contient « Brouillon A »
    Et je vois la miniature de l'image collée

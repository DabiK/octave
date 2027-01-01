# language: fr
# Création d'un bot en trois étapes : qui il est, comment il travaille, puis un canal facultatif.
Fonctionnalité: Création d'un bot
  La personne nomme le bot, règle son travail si elle le veut, puis peut le relier à une messagerie avant d'ouvrir sa conversation.
  Seul le nom est demandé. Le bot existe dès la fin de la deuxième étape : la troisième ne fait que lui ajouter un canal.

  Scénario: décrire un bot et régler son travail avant qu'il démarre
    Étant donné un service sans aucun bot
    Et l'app dont la fenêtre de choix rend le dossier « boutique »
    Et l'interface ouverte sur la session
    Quand j'accepte l'invitation à créer un premier bot
    Alors la création en est à l'étape « Identity »
    Et le formulaire de création tient sans défiler
    Quand je choisis l'exemple « Follow a project » pour décrire le bot
    Et je propose le nom « Iris » pour ce bot
    Alors la création en est à l'étape « Work »
    Quand je choisis un dossier pour ce bot
    Alors la règle d'envoi « Ask me first » se voit choisie
    Quand je laisse ce bot envoyer ses messages sans accord
    Alors la règle d'envoi « Send freely » se voit choisie
    Quand je valide la création du bot
    Alors la création en est à l'étape « Channel »
    Quand je passe l'étape du canal
    Alors la conversation du bot « Iris » est ouverte
    Quand j'ouvre la vue « Settings » du bot
    Alors le panneau dit « boutique »
    Et le panneau dit « They leave on their own. »
    Et le réglage « Identity » commence par « Follow this project. »

  Scénario: pendant que le bot est créé, ses réglages ne bougent plus
    Étant donné un service des bots qui tarde à créer
    Et l'interface ouverte sur la session
    Quand j'accepte l'invitation à créer un premier bot
    Et je propose le nom « Iris » pour ce bot
    Et je valide la création du bot
    Alors le dossier et la règle d'envoi ne se changent plus
    Quand le service crée le bot
    Alors la création en est à l'étape « Channel »

  Scénario: la création attend la fin du choix d'un dossier
    Étant donné un service sans aucun bot
    Et l'app dont la fenêtre de choix reste ouverte
    Et l'interface ouverte sur la session
    Quand j'accepte l'invitation à créer un premier bot
    Et je propose le nom « Iris » pour ce bot
    Et je choisis un dossier pour ce bot
    Alors le bot ne peut pas encore être créé
    Quand je renonce à choisir un dossier
    Et je valide la création du bot
    Alors la création en est à l'étape « Channel »

  Scénario: taper le chemin du dossier quand la fenêtre de choix ne s'ouvre pas
    Étant donné un service sans aucun bot
    Et l'app dont la fenêtre de choix ne s'ouvre pas
    Et l'interface ouverte sur la session
    Quand j'accepte l'invitation à créer un premier bot
    Et je propose le nom « Iris » pour ce bot
    Et je choisis un dossier pour ce bot
    Alors la création répond « The folder picker requires a graphical display. Enter the path. »
    Quand je tape le dossier « ~/boutique » pour ce bot
    Et je valide la création du bot
    Et je passe l'étape du canal
    Et j'ouvre la vue « Settings » du bot
    Alors le panneau dit « ~/boutique »

  Scénario: revenir en arrière dans le navigateur ne rouvre pas une création terminée
    Étant donné un service sans aucun bot
    Et l'interface ouverte sur la session
    Quand j'accepte l'invitation à créer un premier bot
    Et je crée le bot « Iris »
    Alors la conversation du bot « Iris » est ouverte
    Quand je reviens en arrière dans le navigateur
    Alors le fil de la session est affiché
    Et aucun bot n'est choisi dans la barre latérale

  Scénario: relier une messagerie pendant la création
    Étant donné un service sans aucun bot
    Et l'interface ouverte sur la session
    Quand j'accepte l'invitation à créer un premier bot
    Et je propose le nom « Iris » pour ce bot
    Et je valide la création du bot
    Et je relie « Telegram » au nouveau bot avec le jeton « rien »
    Alors la création répond « This is not a Telegram bot token. BotFather gives one that looks like 123456:ABC-DEF. »
    Quand je corrige le jeton de « Telegram » par « 123456:jeton-essai »
    Alors le canal « Telegram » du nouveau bot dit « ABCDE23456 »
    Quand « @camille » envoie le code de « Iris »
    Alors le canal « Telegram » du nouveau bot dit « Only @camille can write to it. »
    Quand j'ouvre le nouveau bot « Iris »
    Alors la conversation du bot « Iris » est ouverte
    Quand j'ouvre la vue « Channels » du bot
    Alors la messagerie « Telegram » dit « Only @camille can write to it. »

  Scénario: ouvrir le bot avant d'avoir envoyé le code mène au canal qui l'attend
    Étant donné un service sans aucun bot
    Et l'interface ouverte sur la session
    Quand j'accepte l'invitation à créer un premier bot
    Et je propose le nom « Iris » pour ce bot
    Et je valide la création du bot
    Et je relie « Telegram » au nouveau bot avec le jeton « 123456:jeton-essai »
    Alors le canal « Telegram » du nouveau bot dit « ABCDE23456 »
    Quand j'ouvre le nouveau bot « Iris »
    Alors la conversation du bot « Iris » est ouverte
    Et la vue « Channels » du bot est affichée
    Et la messagerie « Telegram » dit « ABCDE23456 »

  Scénario: chaque canal montre son logo pendant la création
    Étant donné un service sans aucun bot
    Et l'interface ouverte sur la session
    Quand j'accepte l'invitation à créer un premier bot
    Et je propose le nom « Iris » pour ce bot
    Et je valide la création du bot
    Alors les canaux proposés au nouveau bot montrent leur logo :
      | canal    |
      | Telegram |
      | Discord  |
      | WhatsApp |
      | Gmail    |

  Scénario: recharger la page à l'étape du canal n'oublie pas le bot déjà créé
    Étant donné un service sans aucun bot
    Et l'interface ouverte sur la session
    Quand j'accepte l'invitation à créer un premier bot
    Et je propose le nom « Iris » pour ce bot
    Et je valide la création du bot
    Alors la création en est à l'étape « Channel »
    Quand je recharge la page pendant la création
    Alors la création en est à l'étape « Channel »
    Quand je passe l'étape du canal
    Alors la conversation du bot « Iris » est ouverte

  Scénario: revenir en arrière ou quitter la création garde ce que j'ai saisi
    Étant donné le bot « Nestor » qui travaille depuis deux semaines
    Et l'interface ouverte sur la session
    Quand je demande un nouveau bot
    Et je choisis l'exemple « Watch a subject » pour décrire le bot
    Et je propose le nom « Iris » pour ce bot
    Et je choisis le modèle « gpt-essai-pro » pour ce bot
    Et je reviens à l'étape précédente de la création
    Alors la création en est à l'étape « Identity »
    Et le nom saisi reste « Iris »
    Quand j'ouvre le bot « Nestor »
    Alors la conversation du bot « Nestor » est ouverte
    Quand je demande un nouveau bot
    Alors le nom saisi reste « Iris »
    Quand je propose le nom « Iris » pour ce bot
    Et je valide la création du bot
    Et je passe l'étape du canal
    Et j'ouvre la vue « Settings » du bot
    Alors le bot tourne sur le modèle « gpt-essai-pro »
    Quand je demande un nouveau bot
    Alors aucun nom n'est saisi

  Scénario: un nom pris par un autre écran pendant la création se corrige sans rien perdre
    Étant donné le bot « Nestor » qui travaille depuis deux semaines
    Et l'interface ouverte sur la session
    Quand je demande un nouveau bot
    Et je propose le nom « Iris » pour ce bot
    Alors la création en est à l'étape « Work »
    Étant donné le bot « Iris » existe aussi
    Quand je valide la création du bot
    Alors la création répond « A bot is already named Iris. »
    Quand je reviens à l'étape précédente de la création
    Alors le nom saisi reste « Iris »
    Quand je crée le bot « Orca »
    Alors la conversation du bot « Orca » est ouverte

  Scénario: sur un téléphone, les trois étapes tiennent dans la fenêtre
    Étant donné le bot « Nestor » qui travaille depuis deux semaines
    Et l'interface ouverte sur la session
    Et la fenêtre passe à 420 pixels de large
    Quand je demande un nouveau bot dans l'en-tête de la session
    Alors la page elle-même ne défile pas : rien ne dépasse de la fenêtre
    Quand je propose le nom « Iris » pour ce bot
    Alors la page elle-même ne défile pas : rien ne dépasse de la fenêtre
    Quand je valide la création du bot
    Et je relie « Telegram » au nouveau bot avec le jeton « 123456:jeton-essai »
    Alors le canal « Telegram » du nouveau bot dit « ABCDE23456 »
    Et la page elle-même ne défile pas : rien ne dépasse de la fenêtre

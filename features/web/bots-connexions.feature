# language: fr
# Canaux de réception d'un bot : les messageries d'où la personne lui écrit, reliées sans quitter l'app.
Fonctionnalité: Canaux de réception d'un bot
  Un bot se relie à une messagerie depuis ses réglages : ce qu'il faut préparer, le jeton à coller, puis le code qui
  réserve le bot à une seule personne. Les champs des messageries viennent du service. Chaque capacité supplémentaire reste facultative.

  Contexte:
    Étant donné le bot « Nestor » qui travaille depuis deux semaines

  Scénario: écrire au bot depuis une messagerie
    Étant donné la vue « Channels » du bot « Nestor » ouverte
    Alors le panneau dit « Messages and events reach Nestor here. »
    Et le panneau du bot ne propose pas de plugins
    Quand je relie « Telegram » avec le jeton « 123456:jeton-essai »
    Alors la messagerie « Telegram » dit « ABCDE23456 »
    Et la messagerie « Telegram » dit « Waiting for your code. »
    Et le jeton n'est affiché nulle part
    Quand « @camille » envoie le code de « Nestor »
    Alors la messagerie « Telegram » dit « Only @camille can write to it. »
    Et la messagerie « Telegram » ne montre plus « ABCDE23456 »
    Quand je déconnecte « Telegram »
    Alors la messagerie « Telegram » dit « Connect »

  Scénario: un jeton refusé garde le formulaire ouvert
    Étant donné la vue « Channels » du bot « Nestor » ouverte
    Quand je relie « Telegram » avec le jeton « rien »
    Alors le panneau refuse avec « This is not a Telegram bot token. BotFather gives one that looks like 123456:ABC-DEF. »

  Scénario: les réglages mènent aux canaux de réception
    Étant donné la vue « Settings » du bot « Nestor » ouverte
    Alors les réglages disent « No messaging app yet. »
    Quand je choisis « Open channels » dans le panneau
    Alors la vue « Channels » du bot est affichée
    Et les canaux n'ont pas d'onglet à eux
    Quand je relie « Telegram » avec le jeton « 123456:jeton-essai »
    Et « @camille » envoie le code de « Nestor »
    Et je choisis « Back to settings » dans le panneau
    Alors la vue « Settings » du bot est affichée
    Alors les réglages disent « Telegram, for @camille. »

  Scénario: chaque canal montre son logo, une messagerie inconnue son initiale
    Étant donné un service qui sait aussi relier « Relais », avec « App token » et « Bot token »
    Et la vue « Channels » du bot « Nestor » ouverte
    Alors les canaux du bot montrent leur logo :
      | canal    |
      | Telegram |
      | Discord  |
      | WhatsApp |
      | Gmail    |
    Et le canal « Relais » du bot montre l'initiale « R » à la place d'un logo

  Scénario: un long filtre sans espace passe à la ligne dans son canal
    Étant donné la vue « Channels » du bot « Nestor » ouverte
    Quand je demande à relier « Gmail »
    Et je renseigne le client OAuth de bureau
    Et je coche « New mail » pour « Gmail »
    Et je filtre les nouveaux mails par « from:facturation_du_service_client_facturation_du_service_client_facturation_du_service_client_facturation_du_service_client_@example.org »
    Et je choisis « Connect » pour la connexion « Gmail »
    Et le fournisseur confirme la connexion de « Nestor »
    Alors la messagerie « Gmail » dit « facturation_du_service_client_ »
    Et rien ne dépasse du canal « Gmail »

  Scénario: l'ancienne adresse des canaux les ouvre toujours
    Étant donné l'interface ouverte sur la session
    Quand j'ouvre l'adresse des canaux du bot « Nestor »
    Alors la conversation du bot « Nestor » est ouverte
    Et la vue « Channels » du bot est affichée

  Scénario: une messagerie de plus se relie sans que la page la connaisse
    Étant donné un service qui sait aussi relier « Relais », avec « App token » et « Bot token »
    Et la vue « Channels » du bot « Nestor » ouverte
    Quand je demande à relier « Relais »
    Alors le formulaire de « Relais » demande « App token » puis « Bot token »

  Scénario: une messagerie coupée se voit et se répare
    Étant donné le bot « Nestor » relié à « Telegram » pour « @camille », dont le jeton est refusé
    Et la vue « Settings » du bot « Nestor » ouverte
    Alors l'onglet « Settings » signale une messagerie coupée
    Et les réglages disent « Telegram is offline. Telegram refused this token. »
    Quand j'ouvre la vue « Activity » du bot
    Et j'ouvre la notification « Telegram is disconnected »
    Alors la vue « Channels » du bot est affichée
    Et la messagerie « Telegram » dit « Telegram refused this token. »
    Et la messagerie « Telegram » dit « Change its access »

  Scénario: recevoir mes mentions Slack et vérifier chaque sens de la connexion
    Étant donné un service qui sait aussi relier « Slack », avec « App token » et « Bot token »
    Et la vue « Channels » du bot « Nestor » ouverte
    Quand je demande à relier « Slack »
    Alors le formulaire de « Slack » demande « App token » puis « Bot token »
    Et la permission « My channel mentions » de « Slack » est décochée
    Quand je coche « My channel mentions » pour « Slack »
    Et je choisis « Connect » pour la connexion « Slack »
    Alors la messagerie « Slack » dit « Waiting for your code. »
    Et la connexion « Slack » ne propose pas « Send test »
    Quand « @camille » envoie le code de « Nestor »
    Alors la messagerie « Slack » dit « !help »
    Et la messagerie « Slack » dit « Replies stay private »
    Quand je choisis « Test access » pour la connexion « Slack »
    Alors la messagerie « Slack » dit « Access verified. »
    Quand je choisis « Send test » pour la connexion « Slack »
    Alors la messagerie « Slack » dit « Test sent to @camille. »
    Quand je choisis « Disable » pour la connexion « Slack »
    Alors la messagerie « Slack » dit « Disabled »
    Et la connexion « Slack » ne propose pas « Send test »
    Quand je choisis « Enable » pour la connexion « Slack »
    Et je choisis « Turn off mentions » pour la connexion « Slack »
    Alors la messagerie « Slack » dit « Turn on mentions »

  Scénario: ne pas écouter les mentions Discord par défaut
    Étant donné la vue « Channels » du bot « Nestor » ouverte
    Quand je relie « Discord » avec le jeton « essai »
    Alors la messagerie « Discord » dit « Turn on mentions »
    Quand je choisis « Turn on mentions » pour la connexion « Discord »
    Alors la messagerie « Discord » dit « Turn off mentions »

  Scénario: accepter le risque WhatsApp avant le QR et réserver le bot à une seule personne
    Étant donné la vue « Channels » du bot « Nestor » ouverte
    Quand je demande à relier « WhatsApp »
    Alors la messagerie « WhatsApp » dit « unofficial »
    Et la messagerie « WhatsApp » dit « suspension »
    Et la connexion « WhatsApp » bloque « Connect »
    Quand je coche « I understand » pour « WhatsApp »
    Et je choisis « Connect » pour la connexion « WhatsApp »
    Alors le QR WhatsApp est affiché
    Quand je choisis « Cancel » pour la connexion « WhatsApp »
    Alors le QR WhatsApp a disparu
    Quand je demande à relier « WhatsApp »
    Et je coche « I understand » pour « WhatsApp »
    Et je choisis « Connect » pour la connexion « WhatsApp »
    Alors le QR WhatsApp est affiché
    Quand le fournisseur confirme la connexion de « Nestor »
    Alors la messagerie « WhatsApp » dit « ABCDE23456 »
    Et le QR WhatsApp a disparu
    Quand « @camille » envoie le code de « Nestor »
    Alors la messagerie « WhatsApp » dit « Only @camille can write to it. »

  Scénario: choisir les droits Gmail, filtrer les réveils et décider de chaque brouillon
    Étant donné la vue « Channels » du bot « Nestor » ouverte
    Quand je demande à relier « Gmail »
    Et je renseigne le client OAuth de bureau
    Alors la connexion « Gmail » bloque « Connect »
    Quand je coche « New mail » pour « Gmail »
    Et je filtre les nouveaux mails par « subject:projet »
    Et je coche « Propose drafts » pour « Gmail »
    Et je choisis « Connect » pour la connexion « Gmail »
    Alors le lien Google est affiché sans le secret du client
    Quand le fournisseur confirme la connexion de « Nestor »
    Alors la messagerie « Gmail » dit « subject:projet »
    Et la messagerie « Gmail » ne montre plus « Search mail »
    Et la messagerie « Gmail » ne montre plus « Read mail »
    Et le brouillon proposé à « camille@example.org » a pour objet « Projet » et pour texte « Salut ! »
    Et l'onglet « Settings » signale un brouillon à relire
    Quand j'ouvre la vue « Settings » du bot
    Alors les réglages disent « 1 Gmail draft waits for you. »
    Quand je choisis « Open channels » dans le panneau
    Et je choisis « Reject » pour la connexion « Gmail »
    Alors la messagerie « Gmail » ne montre plus « camille@example.org »
    Quand le bot « Nestor » propose un autre brouillon
    Et je choisis « Approve draft » pour la connexion « Gmail »
    Alors la messagerie « Gmail » ne montre plus « Approve draft »
    Quand je choisis « Test access » pour la connexion « Gmail »
    Alors la messagerie « Gmail » dit « Access verified. »
    Quand je choisis « Disable » pour la connexion « Gmail »
    Alors la connexion « Gmail » ne propose pas « Test access »
    Quand je choisis « Enable » pour la connexion « Gmail »
    Et je déconnecte « Gmail »
    Alors la messagerie « Gmail » dit « Not connected »

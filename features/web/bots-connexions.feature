# language: fr
# Connexions d'un bot : les messageries d'où la personne lui écrit, reliées sans quitter l'app.
Fonctionnalité: Connexions d'un bot
  Un bot se relie à une messagerie depuis son propre onglet : ce qu'il faut préparer, le jeton à coller, puis le code qui
  réserve le bot à une seule personne. La page ne connaît aucune messagerie d'avance : elle montre celles du service.

  Contexte:
    Étant donné le bot « Nestor » qui travaille depuis deux semaines

  Scénario: écrire au bot depuis une messagerie
    Étant donné la vue « Connections » du bot « Nestor » ouverte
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
    Étant donné la vue « Connections » du bot « Nestor » ouverte
    Quand je relie « Telegram » avec le jeton « rien »
    Alors le panneau refuse avec « This is not a Telegram bot token. BotFather gives one that looks like 123456:ABC-DEF. »

  Scénario: les réglages mènent aux connexions
    Étant donné la vue « Settings » du bot « Nestor » ouverte
    Alors les réglages disent « No messaging app yet. »
    Quand je choisis « Open connections » dans le panneau
    Alors la vue « Connections » du bot est affichée
    Quand je relie « Telegram » avec le jeton « 123456:jeton-essai »
    Et « @camille » envoie le code de « Nestor »
    Et j'ouvre la vue « Settings » du bot
    Alors les réglages disent « Telegram, for @camille. »

  Scénario: une messagerie de plus se relie sans que la page la connaisse
    Étant donné un service qui sait aussi relier « Relais », avec « App token » et « Bot token »
    Et la vue « Connections » du bot « Nestor » ouverte
    Quand je demande à relier « Relais »
    Alors le formulaire de « Relais » demande « App token » puis « Bot token »

  Scénario: une messagerie coupée se voit et se répare
    Étant donné le bot « Nestor » relié à « Telegram » pour « @camille », dont le jeton est refusé
    Et la vue « Settings » du bot « Nestor » ouverte
    Alors l'onglet « Connections » signale une messagerie coupée
    Et les réglages disent « Telegram is offline. Telegram refused this token. »
    Quand j'ouvre la vue « Activity » du bot
    Et j'ouvre la notification « Telegram is disconnected »
    Alors la vue « Connections » du bot est affichée
    Et la messagerie « Telegram » dit « Telegram refused this token. »
    Et la messagerie « Telegram » dit « Change its access »

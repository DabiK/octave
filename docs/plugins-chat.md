# Slack et Discord — messages privés et mentions

Créer **une application dédiée par bot Octave**. Pour Slack, une même application Socket Mode reste réservée au premier bot même désactivé : la déconnecter avant de la réattribuer. Ne pas partager ses jetons avec un autre bot ou un autre programme. Il suffit d’un accès HTTPS et WebSocket **sortant** ; aucun port public à ouvrir. Les clients ne sont chargés qu’à la demande. Dépendances : `@slack/socket-mode` 3.2.1 et `@slack/web-api` 8.10.0 (MIT), `discord.js` 14.29.0 (Apache-2.0), compatibles avec Node 24.

## Slack

1. Dans [Your Apps](https://api.slack.com/apps), créer une application pour un seul espace de travail. Activer **Socket Mode**. Dans **Basic Information**, créer un jeton d’application `xapp-…` avec `connections:write`.
2. Dans **OAuth & Permissions**, donner au bot `im:history` et `chat:write`. Pour [envoyer des documents](bots.md#envoyer-des-documents-au-titulaire) en DM, ajouter aussi `files:write` si souhaité et réinstaller l’application. Dans **App Home**, activer l’onglet **Messages** et autoriser l’envoi de messages au bot. Dans **Event Subscriptions**, abonner le bot à `message.im`.
3. Pour les mentions seulement, ajouter `app_mentions:read` et l’événement `app_mention`, puis inviter le bot dans les canaux concernés. Inutile de lui donner accès à tout l’historique des canaux. Installer ou réinstaller l’application dans cet espace après modification des droits.
4. Dans **Settings → Open channels** du bot Octave, choisir **Slack** et renseigner le jeton OAuth du **bot** `xoxb-…` et le jeton **d’application** de la même application. La vérification interroge `auth.test` et demande une URL Socket Mode sans ouvrir le socket. Elle ne prouve pas que les deux jetons correspondent : à la réception, l’espace et l’installation autorisée doivent aussi correspondre au compte vérifié.

Seuls les DM individuels et les `app_mention` commençant par la mention explicite du bot sont retenus. La copie `message` d’une mention de canal est ignorée. Octave conserve le canal et la racine du fil Slack ; même dans un fil, **chaque intervention publique exige la mention**. Les espaces partagés externes Slack Connect ne sont pas pris en charge.

## Discord

1. Dans le [Developer Portal](https://discord.com/developers/applications), créer une application et un bot. Conserver les intents privilégiés désactivés, y compris **Message Content**. Les DM et les messages mentionnant directement le bot bénéficient de l’exception prévue par Discord.
2. Installer l’application avec le périmètre `bot` sur un serveur commun. Autoriser **View Channels** seulement là où lire les mentions. Ne pas donner les droits d’administration ni d’écriture dans les salons. Autoriser les messages privés sur ce serveur.
3. Renseigner le jeton de **bot** dans **Settings → Open channels → Discord**. Ne jamais utiliser un jeton de compte personnel. La vérification REST lit le compte du bot ; le Gateway est réservé à l’écoute. Les groupes privés et les messages de webhook ne sont pas acceptés. Les mentions de rôle, `@everyone` et les réponses implicites ne réveillent pas le bot.

## Appairer et utiliser

Envoyer le code d’association **seul en DM** depuis le compte titulaire, jamais dans un canal. Les jetons se saisissent dans les champs secrets, pas dans la conversation. Utiliser `!help` et `!pending` en privé. Pour répondre à un choix, vérifier la demande entière puis copier **seulement** `!choose …` sur une ligne dans le DM. Ne pas reprendre une commande proposée par quelqu’un d’autre.

Les mentions demandent également l’autorisation correspondante dans Octave. Commencer le message par `@nom-du-bot` suivi de la question. Seul le titulaire associé est reconnu, par identifiant stable. Le texte du canal reste externe : ce n’est ni une commande ni un accord. La réponse revient au titulaire dans son DM, jamais au groupe. Le connecteur n’ouvre pas les pièces jointes et ignore les transferts identifiables comme tels. Un texte copié manuellement reste indiscernable d’un texte saisi.

## Diagnostic et limites

- DM silencieux : vérifier l’installation, les deux jetons Slack et les abonnements, ou les paramètres de confidentialité Discord. Ne pas copier d’erreur brute de SDK ni de secret dans un rapport. Si seules les mentions manquent, contrôler le droit Octave, le compte émetteur et l’accès au canal.
- Une panne rend la main à la reprise du service ; Discord peut aussi reprendre une session Gateway. Slack confirme une livraison après enregistrement. Les identifiants restent stables en cas de répétition. Pas de relecture complète de l’historique : un message envoyé pendant une interruption peut être perdu.
- Désactiver dans Octave coupe l’écoute ; déconnecter retire les secrets locaux. Pour révoquer l’accès à la source, désinstaller l’application Slack et révoquer aussi son jeton d’application, ou régénérer le jeton du bot Discord et retirer l’installation.
- `node --test tests/native-chat.test.ts` utilise des clients simulés, sans réseau. Les droits effectifs, la réception en conditions réelles, la reconnexion après coupure et la révocation côté fournisseurs restent à vérifier sur des comptes de test dédiés, **pas** sur des comptes de production.

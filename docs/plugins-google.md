# Gmail, Google Drive et Google Calendar

Trois plugins de Discover, joints aux [serveurs MCP de Google](https://developers.google.com/workspace/guides/configure-mcp-servers). Chacun a sa propre connexion, avec les seuls droits dont il a besoin. Ils sont distincts du [Gmail d’un bot](plugins-gmail.md) et de l’ancienne recherche Gmail des options avancées.

| Plugin | Adresse | Droits demandés à Google | Fonctions |
| --- | --- | --- | --- |
| Gmail | `gmailmcp.googleapis.com` | `gmail.readonly`, `gmail.compose` | Chercher et lire les mails, les libellés et les brouillons. Créer ou modifier un brouillon, éteint au départ. |
| Google Drive | `drivemcp.googleapis.com` | `drive.readonly` | Chercher et lire les fichiers, leurs accès et leurs versions. |
| Google Calendar | `calendarmcp.googleapis.com` | `calendar.calendarlist.readonly`, `calendar.events.readonly` | Lire les agendas et les événements. |

`gmail.compose` permettrait aussi d’envoyer. Octave ne propose aucune fonction d’envoi, de réponse ni de transfert : la liste est écrite dans [`google.ts`](../src/plugins/google.ts) et s’applique à toute connexion faite avec l’app d’Octave, même si l’adresse a été collée à la main. Une personne qui fournit son propre jeton garde toutes les fonctions du serveur, celles qui modifient étant éteintes au départ. Un nouveau droit demande de le déclarer dans l’app Google, puis de se reconnecter.

## L’app Google

Google n’inscrit pas une application à la volée : Octave présente la sienne. C’est un client OAuth de type **Desktop app**, téléchargé en JSON et placé dans `~/.harness/google-client.json` (ou dans le dossier désigné par `HARNESS_AUTH_DIR`). À défaut, Octave prend celui livré avec la [version téléchargée](installation.md#version-téléchargée), à la racine de son dossier. Sans aucun des deux, le groupe Google n’apparaît pas dans Discover. Aucun redémarrage : la page relit le dossier.

Dans le projet Google Cloud de l’app :

1. Activer six API : Gmail, Google Drive, Google Calendar, et le serveur MCP de chacune.
2. Dans **Google Auth Platform → Data Access**, déclarer les cinq droits du tableau.
3. Dans **Audience**, ajouter les comptes autorisés tant que l’app est en test.
4. Dans **Clients**, créer un client **Desktop app** et télécharger son JSON.

**Ce fichier ne va jamais dans le dépôt, qui est public.** Google ne tient pas le secret d’une app de bureau pour une preuve d’identité, puisqu’il se trouve chez chaque personne. Il ne donne accès à aucun compte. Le publier laisserait pourtant n’importe qui se présenter sous le nom de l’app et consommer ses quotas. 

**Le remettre à ceux qui installent Octave.** La CI le glisse dans les versions téléchargées, depuis un secret du dépôt GitHub. Chaque personne n’a plus qu’à cliquer sur **Connect**. Le secret ne passe que dans l’étape de fabrication, jamais dans une PR ni dans les journaux. Une personne déterminée peut le retrouver dans l’archive, comme dans toute app de bureau : elle n’y gagne aucun accès à un compte. Pour le poser ou le changer, puis publier une nouvelle version :

```sh
gh secret set GOOGLE_CLIENT_JSON -R DabiK/octave < ~/.harness/google-client.json
```

Un clone n’a pas ce fichier : chacun y met le sien.

Limites de Google : en mode test, 100 comptes ajoutés à la main, un avertissement avant l’accord et un accès à redonner tous les sept jours. Une app publiée sans vérification est limitée à 100 nouveaux comptes en tout.

## Connexion

- Google donne la liste de ses fonctions sans compte. Octave demande donc la connexion avant de joindre le serveur, sinon le plugin paraîtrait prêt et chaque appel échouerait.
- Les adresses de connexion sont écrites dans le code. Rien de ce qu’annonce le réseau ne les change. Retour sur `127.0.0.1`, `state` aléatoire et PKCE S256.
- Un droit décoché sur la page de Google fait échouer la connexion, et rien n’est gardé.
- L’accès est chiffré avec les autres plugins et renouvelé toutes les heures. Si Google y met fin, la fiche propose de se reconnecter.
- **Ces trois plugins ne révoquent jamais l’accès chez Google.** Google retire d’un coup tous les accès donnés à une même app : enlever Drive couperait aussi Gmail. L’ancienne recherche Gmail s’en abstient aussi quand elle partage leur projet Google. **Déconnecter le Gmail d’un bot, lui, révoque** : avec le même projet, il faut ensuite reconnecter ces plugins. Préférer un projet par usage. Supprimer le plugin efface l’accès de l’ordinateur. Pour y mettre fin chez Google, retirer l’app dans les [connexions du compte](https://myaccount.google.com/connections).
- La fenêtre dit, juste avant la page de Google, ce qu’Octave pourra lire et que ces données vont au modèle utilisé dans la session.

## Vérification

`node --test tests/plugins-google.test.ts` utilise un [Google fictif](../tools/plugins/google-fixture.ts), dont les adresses et les réponses ont été relevées sans compte le 2 janvier 2027. Le parcours de la page est dans [`plugins.feature`](../features/web/plugins.feature). Aucun essai avec un vrai compte n’a encore été fait : l’accord, le renouvellement et la lecture réelle restent à vérifier.

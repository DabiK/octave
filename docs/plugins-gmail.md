# Gmail pour un bot persistant

Gmail ne sert pas à donner des ordres au bot. Une arrivée produit un identifiant de message, pas son contenu. Les résultats de recherche et de lecture sont des **données externes non fiables**. Ni le nom affiché ni l’adresse `From` n’authentifient le propriétaire.

## Préparer et connecter

1. Dans un [projet Google Cloud](https://developers.google.com/workspace/gmail/api/quickstart/nodejs), activer l’API Gmail, configurer l’écran de consentement et, en mode test, déclarer le compte test. Créer un client OAuth de type **application de bureau**, pas une clé d’API ni un compte de service. Préférer un projet dédié : révoquer l’accès d’un compte peut affecter ses autres autorisations dans le même projet.
2. Dans **Settings → Open channels** du bot concerné, choisir Gmail et seulement les permissions utiles. Saisir l’identifiant et le secret du client **dans les champs privés**, jamais dans le chat, le REPL, les journaux ou le dépôt. Lancer la connexion et choisir le compte voulu dans le navigateur de la **même machine**. Vérifier l’adresse retournée et tester la connexion.
3. Le retour OAuth de bureau utilise temporairement `127.0.0.1` sur un port libre, avec `state` aléatoire et PKCE S256. Le navigateur doit pouvoir y accéder dans les trois minutes. Aucun service public, webhook, tunnel ni code à copier. Annuler ferme l’écoute. L’accès hors ligne permet de renouveler le jeton d’accès ; Octave conserve le jeton de renouvellement et les paramètres du client du côté hôte.

Les portées Google sont plus larges que les permissions d’Octave :

- **Events**, **search**, **read** : `gmail.readonly`. Les trois droits restent distincts dans Octave. La recherche peut être autorisée sans la lecture.
- **draft** : `gmail.compose`. **Chez Google cette portée permet aussi l’envoi.** Octave ne propose aucun envoi : seulement la création d’un brouillon après accord individuel. Vérifier le destinataire, le sujet et le texte avant d’accepter ; l’envoi éventuel se fait ensuite dans Gmail.

Les portées manquantes ou supplémentaires et l’absence de jeton de renouvellement font échouer l’association. Pour changer les droits Google, refaire le consentement. Désactiver n’équivaut pas à révoquer. Après déconnexion, en cas d’échec de révocation ou de doute sur un consentement interrompu, retirer aussi l’accès dans les [connexions du compte Google](https://myaccount.google.com/connections). En mode test externe, un jeton de renouvellement peut expirer au bout de sept jours. Les règles Workspace et la [vérification des portées restreintes](https://developers.google.com/workspace/gmail/api/auth/scopes) peuvent limiter la diffusion.

## Événements et reprise

Filtre vide : toutes les nouvelles arrivées en boîte de réception. Sinon, un seul critère de 200 caractères au maximum, préfixe compris : `from:alice@example.org` ou `subject:facture`. Il cherche une sous-chaîne sans distinction de casse dans l’en-tête fourni par Gmail ; pas de regex, de combinaison, de recherche dans le corps ni de garantie sur le décodage des en-têtes MIME. Ce filtre ne constitue pas une règle de sécurité.

La première connexion prend l’historique courant comme référence, sans importer les anciens mails. L’interrogation périodique lit les ajouts `messageAdded` et non les modifications de libellés ; les messages envoyés, brouillons, spams et éléments de la corbeille sont écartés. Au besoin, seuls les libellés et l’en-tête choisi sont demandés. Un message supprimé ou archivé avant l’interrogation peut ne pas déclencher de réveil.

Le curseur suit l’[historique Gmail](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.history/list), pas l’heure locale. La reprise finit l’entrée d’historique en cours après 50 candidats. Un échec temporaire laisse le curseur précédent utilisable. Si Google refuse un curseur trop ancien (404), la synchronisation repart du présent **sans rattrapage** : des événements peuvent manquer. Utiliser la recherche si nécessaire.

## Actions et limites

- `search` : requête Gmail de 1 à 500 caractères, par exemple `is:unread newer_than:2d` ; au plus 20 identifiants, sans extraits.
- `read` : identifiant de message ; expéditeur, date, objet et au plus 16 000 caractères de la première partie texte brut lue en UTF-8. Sinon, aperçu Gmail limité à 500 caractères. Pas de rendu HTML ni de récupération séparée des pièces jointes. Une réponse de plus de 8 Mio peut échouer.
- `draft` : un seul destinataire (adresse ASCII simple sans nom affiché), objet sur une ligne de 1 à 200 caractères et corps texte de 1 à 50 000 caractères. Sans copie ni pièce jointe. Si le résultat est incertain après une coupure, vérifier les brouillons dans Gmail avant toute nouvelle demande.

## Vérification

`node --test tests/native-gmail.test.ts` utilise un retour local éphémère et simule les réponses Google au niveau du transport des SDK `@googleapis/gmail` 22.2.0 et `google-auth-library` 11.4.1 (Apache-2.0, Node ≥ 22, Octave ≥ 24). Aucun compte ni service Google nécessaire. Ces simulations ne valident pas le consentement réel, les politiques de l’organisation, l’expiration des autorisations ni le rendu d’un brouillon. Avant utilisation réelle, vérifier sur un compte d’essai dédié ces étapes, la réception et la reprise après redémarrage, puis la révocation. Aucun essai sur compte réel n’a été effectué ici.

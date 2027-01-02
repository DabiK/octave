# Plugins proposés dans Discover

Le [catalogue](../src/plugins/catalog.ts) tient en douze plugins, rangés par besoin (`shelves`), et trois de plus si Octave a [son app Google](plugins-google.md). Ouvrir la page ne télécharge ni logo ni configuration.

| Groupe | Plugins |
| --- | --- |
| Google, seulement avec l’app | Gmail, Google Drive, Google Calendar |
| Projects | Linear, Notion, Jira Cloud |
| Code | GitHub, Context7, Sentry, Supabase |
| Web | Playwright, Chrome DevTools, Exa |
| Research | PubMed, arXiv |

Le choix part de ce que proposent et utilisent le plus les catalogues de Claude, Codex et Cursor, puis ne garde qu’un plugin par besoin, et seulement ceux qu’Octave sait connecter. Slack, Figma, Canva et Vercel, pourtant courants, demandent une app enregistrée ou approuvée chez eux. Tout autre serveur se colle dans le champ.

- **Serveurs courants** (`popular`) : une ligne équivaut à coller ce que publie l’éditeur. Même vérification, même accord, aucun droit de plus. Chaque ligne dit ce qu’il faut avoir : un compte, un jeton, un programme local ou rien. Pour GitHub, la fenêtre mène à la page où créer un jeton personnel.
- **Context7**, avec un adaptateur qui n’expose que les recherches prévues.
- [Jira Cloud](plugins-jira.md), avec un compte Atlassian en lecture seule.

Un plugin retiré de Discover reste chez ceux qui l’ont ajouté, avec son nom : Cloudflare Docs, AWS Knowledge, Brave Search, Hugging Face, Microsoft Learn, OpenAI Docs.

## Recherches documentaires

| Fournisseur | Exemple à essayer dans **Try it** | Source |
| --- | --- | --- |
| Context7 (Upstash) | Trouver l’identifiant de Preact, puis chercher `useEffect cleanup` pour `/preactjs/preact`. Les deux outils s’autorisent séparément. | [Serveur Context7](https://github.com/upstash/context7) |
| Microsoft Learn, déjà ajouté | Chercher `Azure Functions HTTP trigger` pour obtenir des extraits et les adresses des guides. | [Microsoft Learn](https://learn.microsoft.com/en-us/training/support/mcp) |
| OpenAI Docs, déjà ajouté | Chercher `function calling` pour retrouver les pages du guide de développement. Aucun appel à un modèle. | [Documentation OpenAI](https://developers.openai.com/learn/docs-mcp) |

Après [activation et partage](poc-plugins.md), les mêmes recherches sont disponibles depuis une session autorisée, par exemple `await plugins.context7.query_docs(libraryId="/preactjs/preact", query="useEffect cleanup")`. Les termes de recherche et identifiants de bibliothèques vont au fournisseur. N’envoyer que des informations publiques. Les services gratuits peuvent imposer des quotas ou changer de contrat. Aucun basculement automatique vers un service payant ou authentifié.

## Conditions d’ajout

L’essai lit chaque serveur comme `plugins.propose`, puis l’ajoute : il couvre aussi une soixantaine de serveurs hors du catalogue. Avant de proposer un serveur courant, l’ajouter à [`tools/plugins/live.ts`](../tools/plugins/live.ts) et obtenir une réponse réelle, non mutante et sans secret. Pour un serveur à compte, vérifier au moins que l’éditeur annonce sa page de connexion et l’inscription automatique des apps ; la connexion elle-même revient à une personne. Google fait exception : il n’inscrit pas les apps et donne sa liste de fonctions sans compte, voir [ses plugins](plugins-google.md). L’exemple `ask` doit marcher avec les fonctions allumées par défaut, sinon `asks` nomme celles à cocher.

Pour les seules recherches documentaires, [l’adaptateur documentaire](../src/plugins/documentation.ts) reconnaît les signatures attendues et expose uniquement les recherches prévues. Il n’exécute ni schéma ni valeur par défaut reçus du réseau. Les options hors périmètre ne sont pas transmises. La pagination des outils, les alias ambigus, les signatures inconnues des outils demandés ou l’absence d’indication de lecture seule font échouer la vérification. Les résultats sont des données non fiables : une réponse texte bornée à 65 536 caractères est contrôlée avant extraction puis l’extrait est contrôlé à nouveau (2 000 caractères maximum). Les imports manuels, même de nom identique, gardent le validateur général.

Les profils plus anciens stockaient parfois seulement un identifiant. Les [données de compatibilité](../src/plugins/previous.ts) servent à restaurer ces marqueurs dans **Installed**, jamais à créer de nouveaux ajouts. Les imports privés gardent leur propre destination. Voir aussi [les réglages avancés et la démonstration hors ligne](poc-plugins.md).

## Visuels

Le [symbole Context7](../gui/src/assets/context7.svg) provient tel quel du [dépôt Upstash](https://github.com/upstash/context7/blob/master/public/context7-icon-green.svg) (objet Git `bc73680be4c9e7a08c135c76d79a75fdc814d11f`, [licence MIT et attribution](../gui/src/assets/context7-LICENSE.txt)). Les logos de Google Drive, Google Calendar, Linear, Notion, Jira, GitHub, Sentry, Supabase, Chrome, PubMed et arXiv sont des [tracés](../src/plugins/logos.ts) de [Simple Icons](https://simpleicons.org) 13.21.0 (CC0 1.0), repris sans changement. Playwright et Exa ont un pictogramme original. Un serveur inconnu montre son initiale. Dans **Installed**, le logo vient de l’adresse ou du programme, jamais du nom écrit dans un fichier importé. Les marques appartiennent à leurs propriétaires ; ces services sont identifiés à titre informatif, sans affiliation.

# Plugins proposés dans Discover

Le [catalogue](../src/plugins/catalog.ts) propose trois sortes de cartes. Les liens des éditeurs indiquent la provenance. Ouvrir la page ne télécharge ni logo ni configuration.

- **Serveurs courants** (`popular`) : Linear, Notion, Sentry, Chrome DevTools, Playwright, Cloudflare Docs, AWS Knowledge, Exa, Brave Search, PubMed, arXiv, Hugging Face. Une carte équivaut à coller ce que publie l’éditeur : même vérification, même accord, aucun droit de plus. Chaque carte dit ce qu’il faut avoir (compte, clé, programme local, rien).
- **Recherches documentaires** ci-dessous, avec un adaptateur qui n’expose que les recherches prévues.
- [Jira Cloud](plugins-jira.md), avec un compte Atlassian en lecture seule.

| Fournisseur | Exemple à essayer dans Explore tools | Source |
| --- | --- | --- |
| Context7 (Upstash) | Trouver l’identifiant de Preact, puis chercher `useEffect cleanup` pour `/preactjs/preact`. Les deux outils s’autorisent séparément. | [Serveur Context7](https://github.com/upstash/context7) |
| Microsoft Learn | Chercher `Azure Functions HTTP trigger` pour obtenir des extraits et les adresses des guides. | [Microsoft Learn](https://learn.microsoft.com/en-us/training/support/mcp) |
| OpenAI Docs | Chercher `function calling` pour retrouver les pages du guide de développement. Aucun appel à un modèle. | [Documentation OpenAI](https://developers.openai.com/learn/docs-mcp) |

Après [activation et partage](poc-plugins.md), les mêmes recherches sont disponibles depuis une session autorisée, par exemple `await plugins.microsoft_learn.microsoft_docs_search(query="Azure Functions HTTP trigger")`. Les termes de recherche et identifiants de bibliothèques vont au fournisseur. N’envoyer que des informations publiques. Les services gratuits peuvent imposer des quotas ou changer de contrat. Aucun basculement automatique vers un service payant ou authentifié.

## Conditions d’ajout

Avant de proposer un serveur courant, l’ajouter à [`tools/plugins/live.ts`](../tools/plugins/live.ts) et obtenir une réponse réelle, non mutante et sans secret. Pour un serveur à compte, vérifier au moins que l’éditeur annonce sa page de connexion et l’inscription automatique des apps ; la connexion elle-même revient à une personne. L’exemple `ask` doit marcher avec les fonctions allumées par défaut, sinon `asks` nomme celles à cocher.

Pour les seules recherches documentaires, [l’adaptateur documentaire](../src/plugins/documentation.ts) reconnaît les signatures attendues et expose uniquement les recherches prévues. Il n’exécute ni schéma ni valeur par défaut reçus du réseau. Les options hors périmètre ne sont pas transmises. La pagination des outils, les alias ambigus, les signatures inconnues des outils demandés ou l’absence d’indication de lecture seule font échouer la vérification. Les résultats sont des données non fiables : une réponse texte bornée à 65 536 caractères est contrôlée avant extraction puis l’extrait est contrôlé à nouveau (2 000 caractères maximum). Les imports manuels, même de nom identique, gardent le validateur général.

Les profils plus anciens stockaient parfois seulement un identifiant. Les [données de compatibilité](../src/plugins/previous.ts) servent à restaurer ces marqueurs dans **Installed**, jamais à créer de nouveaux ajouts. Les imports privés gardent leur propre destination. Voir aussi [les réglages avancés et la démonstration hors ligne](poc-plugins.md).

## Visuels

Le [symbole Context7](../gui/src/assets/context7.svg) provient tel quel du [dépôt Upstash](https://github.com/upstash/context7/blob/master/public/context7-icon-green.svg) (objet Git `bc73680be4c9e7a08c135c76d79a75fdc814d11f`, [licence MIT et attribution](../gui/src/assets/context7-LICENSE.txt)). Pour [Microsoft](https://www.microsoft.com/en-us/legal/intellectualproperty/trademarks) et [OpenAI](https://openai.com/brand/), des pictogrammes originaux de lecture et de code remplacent les logos de marque. Ces services sont identifiés à titre informatif, sans affiliation.

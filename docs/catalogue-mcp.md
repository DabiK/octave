# Plugins proposés dans Discover

Le [catalogue](../src/plugins/catalog.ts) regroupe les recherches sans compte ni clé dans **Development**. Dans **Productivity**, [Jira Cloud](plugins-jira.md) utilise un compte Atlassian en lecture seule. Les liens des éditeurs indiquent la provenance. Ouvrir la page ne télécharge ni logo ni configuration.

| Fournisseur | Exemple à essayer dans Explore tools | Source |
| --- | --- | --- |
| Context7 (Upstash) | Trouver l’identifiant de Preact, puis chercher `useEffect cleanup` pour `/preactjs/preact`. Les deux outils s’autorisent séparément. | [Serveur Context7](https://github.com/upstash/context7) |
| Microsoft Learn | Chercher `Azure Functions HTTP trigger` pour obtenir des extraits et les adresses des guides. | [Microsoft Learn](https://learn.microsoft.com/en-us/training/support/mcp) |
| OpenAI Docs | Chercher `function calling` pour retrouver les pages du guide de développement. Aucun appel à un modèle. | [Documentation OpenAI](https://developers.openai.com/learn/docs-mcp) |

Après [activation et partage](poc-plugins.md), les mêmes recherches sont disponibles depuis une session autorisée, par exemple `await plugins.microsoft_learn.microsoft_docs_search(query="Azure Functions HTTP trigger")`. Les termes de recherche et identifiants de bibliothèques vont au fournisseur. N’envoyer que des informations publiques. Les services gratuits peuvent imposer des quotas ou changer de contrat. Aucun basculement automatique vers un service payant ou authentifié.

## Conditions d’ajout

Avant de proposer une destination, vérifier sur le serveur de l’éditeur une recherche réelle, non mutante et sans secret depuis le profil Octave, pas seulement une connexion ou la liste des outils. Reproduire le contrat et les refus hors ligne dans les tests. Une adresse préremplie, un formulaire de clé ou une connexion à configurer chez le développeur ne suffisent pas.

Pour ces seules destinations, [l’adaptateur documentaire](../src/plugins/documentation.ts) reconnaît les signatures attendues et expose uniquement les recherches prévues. Il n’exécute ni schéma ni valeur par défaut reçus du réseau. Les options hors périmètre ne sont pas transmises. La pagination des outils, les alias ambigus, les signatures inconnues des outils demandés ou l’absence d’indication de lecture seule font échouer la vérification. Les résultats sont des données non fiables : une réponse texte bornée à 65 536 caractères est contrôlée avant extraction puis l’extrait est contrôlé à nouveau (2 000 caractères maximum). Les imports manuels, même de nom identique, gardent le validateur général.

Les profils plus anciens stockaient parfois seulement un identifiant. Les [données de compatibilité](../src/plugins/previous.ts) servent à restaurer ces marqueurs dans **Installed**, jamais à créer de nouveaux ajouts. Les imports privés gardent leur propre destination. Voir aussi [les réglages avancés et la démonstration hors ligne](poc-plugins.md).

## Visuels

Le [symbole Context7](../gui/src/assets/context7.svg) provient tel quel du [dépôt Upstash](https://github.com/upstash/context7/blob/master/public/context7-icon-green.svg) (objet Git `bc73680be4c9e7a08c135c76d79a75fdc814d11f`, [licence MIT et attribution](../gui/src/assets/context7-LICENSE.txt)). Pour [Microsoft](https://www.microsoft.com/en-us/legal/intellectualproperty/trademarks) et [OpenAI](https://openai.com/brand/), des pictogrammes originaux de lecture et de code remplacent les logos de marque. Ces services sont identifiés à titre informatif, sans affiliation.

# Catalogue MCP — vérification documentaire du 31 décembre 2026

[`src/plugins/publishers.json`](../src/plugins/publishers.json) est un tableau de 78 serveurs, ordonné par catégorie puis nom, sans classement de popularité. Les champs destinés à l’application sont en anglais. Un seul profil a été retenu par serveur : les variantes locales, régionales, en lecture seule, avec ou sans clé ne sont pas comptées deux fois. Des serveurs distincts du même éditeur peuvent figurer séparément (par exemple Amplitude Docs et Amplitude).

## Ce que la configuration permet

`auth` indique **le parcours retenu pour ce profil**, pas toutes les méthodes acceptées. `requirements` précise les alternatives et conditions. Une URL préremplie ne garantit ni l’accès ni la compatibilité d’un client. Ne pas activer automatiquement les services à l’import.

| `auth` | Nombre | Traitement conseillé |
|---|---:|---|
| `none` | 11 | Distant, URL seule pour le périmètre public décrit. Quotas et restrictions possibles. |
| `keyless-ipv4` | 1 | Exa exige une connexion IPv4 directe pour ce mode. À distinguer d’un accès universel. |
| `oauth` | 28 | Lancer le consentement de l’utilisateur si le client le permet. Respecter les conditions de l’espace et les éventuels contrôles admin. |
| `account-login` | 2 | Connexion au compte de l’éditeur ; le guide ne spécifie pas le mécanisme exact à implémenter. Ne pas supposer une prise en charge OAuth générique. |
| `api-key` | 3 | Clé à fournir séparément. Le type d’en-tête et les paramètres dépendent du produit. |
| `oauth-client` | 5 | Intégration du client à prévoir : inscription, métadonnées, approbation ou identifiants applicatifs. Voir les alternatives par fiche. |
| `approved-client` | 1 | Figma : client référencé uniquement, puis connexion au compte. Pas de prise en charge d’Octave présumée. |
| `oauth-region` | 3 | **Confirmer le site avant toute connexion.** Seul le profil US indiqué est prérempli. Ne jamais router un espace européen vers ce profil par défaut. Les autres adresses sont dans les guides. |
| `oauth-project` | 9 | Google Workspace : projet, services, client OAuth, autorisations. Classroom est en préversion à accès restreint. |
| `google-cloud` | 7 | Google Cloud : projet, identité, API, droits IAM, quotas et éventuelle facturation. La configuration HTTP dépend des identifiants. |
| `local` / `local-api-key` / `local-reference` | 3 / 1 / 4 | `stdio`, `url` vide. Fiches informatives sans commande. Installation séparée. Les quatre serveurs de référence sont pédagogiques et ne sont pas proposés comme prêts pour la production. |

Profils distants sans authentification dans le périmètre indiqué : `amplitude-docs`, `aws-knowledge`, `cloudflare-docs`, `coingecko`, `deepwiki`, `firecrawl`, `google-developer-knowledge`, `hugging-face`, `microsoft-learn`, `openai-docs`, `parallel`.

## Vérification et choix de sources

Point de départ : [registre officiel MCP](https://registry.modelcontextprotocol.io/), requêtes ciblées sur l’API publique `v0.1` et lecture des guides, configurations ou dépôts des éditeurs. Le registre sert à découvrir et recouper, pas à certifier un produit. Chaque entrée contient son justificatif principal dans `source`. Les 70 connexions distantes utilisent `streamable-http` (« HTTP » dans les configurations de plusieurs clients), et non l’ancien transport SSE. La barre finale, la version et le chemin propres à chaque exemple ont été conservés. Pas d’essai de connexion ou d’authentification, de requête MCP, d’installation ni d’exécution de serveur. La disponibilité et le fonctionnement avec Octave ne sont donc pas testés.

Précisions utiles lorsque plusieurs documents sont nécessaires :

- **GitLab.com** : le guide officiel demande explicitement de remplacer l’hôte par `gitlab.com` pour le SaaS. L’adresse complète et le transport figurent dans [l’enregistrement `com.gitlab/mcp`](https://registry.modelcontextprotocol.io/v0.1/servers?version=latest&search=com.gitlab). Une instance privée a une autre URL.
- **Figma** : [clients admis](https://developers.figma.com/docs/figma-mcp-server/mcp-clients-issues/) et [quotas par siège](https://developers.figma.com/docs/figma-mcp-server/rate-limits-access/). **Miro** : [transport HTTP](https://developers.miro.com/docs/connecting-miro-mcp-to-ai-coding-tools) et [limites par offre](https://developers.miro.com/docs/mcp-usage-and-daily-limits.md). Le connecteur Canva de création graphique n’est pas le serveur local Canva Dev.
- **ClickUp** : [configuration HTTP](https://developer.clickup.com/docs/connect-an-ai-assistant-to-clickups-mcp-server-1). **Box** : [transport et prérequis](https://developer.box.com/guides/box-mcp/integrations/claude-code) et [intégration personnalisée](https://developer.box.com/guides/box-mcp). **Asana** : [transport et autorisation de l’application](https://developers.asana.com/docs/using-asanas-mcp-server). **Notion** : [enregistrement du client](https://developers.notion.com/guides/mcp/build-mcp-client).
- **Make** : l’[aide actuelle de l’éditeur](https://developers.make.com/mcp-server) et le guide OAuth donnent l’URL racine, et non la variante `/v2` du registre. **Postman** : profil minimal OAuth choisi, pas l’ensemble complet des outils. **Parallel** : URL unifiée de la documentation actuelle plutôt que les deux anciens serveurs spécialisés.
- **Tavily** : [l’accès sans clé](https://docs.tavily.com/documentation/keyless) exige un en-tête supplémentaire. Le profil par URL seule demande donc OAuth. **Firecrawl** : [confirmation du mode sans clé](https://raw.githubusercontent.com/firecrawl/firecrawl-mcp-server/main/README.md). **Cloudflare** : [liste des serveurs et transport](https://developers.cloudflare.com/agents/model-context-protocol/cloudflare/servers-for-cloudflare/). **Supabase** : [autorisation, restrictions de projet et sécurité](https://supabase.com/docs/guides/ai-tools/mcp). **PostHog** : [région et facturation](https://posthog.com/docs/model-context-protocol).
- **Google** : [table des produits et URL](https://docs.cloud.google.com/mcp/supported-products) et [configuration des clients](https://docs.cloud.google.com/mcp/configure-mcp-ai-application). Avec des identifiants utilisateur Cloud, prévoir `Authorization` et `x-goog-user-project` selon le client. Les fiches Workspace renvoient au guide spécifique du service. Les droits d’écriture sont à limiter au besoin réel.
- **Chrome DevTools** : [exemple stdio](https://raw.githubusercontent.com/ChromeDevTools/chrome-devtools-mcp/main/docs/troubleshooting.md). **Serveurs de référence** : [avertissement de l’équipe MCP](https://raw.githubusercontent.com/modelcontextprotocol/servers/main/README.md).

## Écartés du JSON : vérifications incomplètes

- **Canva (design)** : fiche `com.canva.mcp/mcp` trouvée, mais [aide sur la connexion](https://www.canva.com/help/mcp-agent-setup/) inaccessible (HTTP 403). Impossible de confirmer les conditions de compte et de client depuis cette aide.
- **PayPal** : le [guide de l’éditeur](https://developer.paypal.com/ai-tools/mcp-server) et la fiche `com.paypal.mcp/mcp` ne donnent pas le même chemin pour HTTP. Pas de choix arbitraire entre environnements de paiement.
- **Square** : [guide de la bêta](https://developer.squareup.com/docs/mcp) avec OAuth et opérations en production. Transport non confirmé explicitement dans les sources consultées.
- **Netlify** : [guide de configuration](https://docs.netlify.com/build/build-with-ai/agent-setup-guides/agent-setup-overview/#mcp-server-support) et dépôt consultés, mais parcours d’authentification et transport insuffisamment précisés pour le nouveau serveur hébergé.

## Contrôles hors ligne

Relecture JSON stricte, ensemble et type des onze champs, unicité des identifiants, noms et URL distantes normalisées, concordance transport/URL, HTTPS et absence de credentials ou de paramètres secrets. Rapprochement des liens avec les pages publiques réellement lues et des adresses avec les exemples éditeur ou le cas GitLab documenté ci-dessus. Aucune vérification réseau des URL de connexion elles-mêmes.

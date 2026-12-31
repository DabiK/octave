# Plugins — preuve de concept locale

Le bot possède un registre, pas un exécutable par outil. L’onglet **Plugins**, le REPL principal et `octave plugins` parlent au même service. Une recherche Gmail passe par `operations` et `invoke` comme aujourd’hui. Pour MCP, le service utilise le SDK TypeScript officiel : initialisation, `tools/list`, conversion en fiche, puis `tools/call` sous le nom original. Il ne génère ni code Python ni ligne de shell à partir d’un schéma.

## Essayer sans compte, dans ce worktree seulement

Prérequis : macOS ou Linux, Node 24 récent, `uv`. Depuis ce dossier, s’il n’est pas déjà préparé : `npm ci`, `npm run setup:python` et, pour les contrôles web, `npm run setup:browser`. Aucun lancement d’Electron, aucune commande `octave service` et aucun fichier `.env.local` nécessaires.

1. `npm run gui:build` puis `node tools/plugins/demo.ts`. Ce processus crée un profil privé temporaire, un bot arrêté **Iris**, un service isolé sur boucle locale et une page avec moteur de conversation simulé. Ne pas démarrer le bot. Le fournisseur Gmail est remplacé **dans ce processus** avant l’import du client ; le stockage privé, les permissions, la validation et le code de recherche d’Octave restent réels. Le script indique le chemin de `plugins.html` et celui de `mcp.json`.
2. Ouvrir `plugins.html` depuis le gestionnaire de fichiers dans un navigateur et suivre son lien local à usage unique (valable dix minutes). Dans **Plugins**, activer **Notes** → **Explore tools** → **Test search**. Paris donne deux notes fictives. Même manipulation pour **Gmail** avec `is:unread` : deux identifiants de test. Désactiver n’efface pas la connexion et ne retire pas les droits de l’ancienne façade `integrations` ; pour cela, employer **Connections** hors démo.
3. **Import mcp.json** → choisir le fichier indiqué (ou en coller le contenu) → **Import**. Deux fiches éteintes apparaissent. Ne tester que les deux fixtures générées. **Add server** et **Edit** offrent aussi la saisie sans JSON. Lors d’une édition, ressaisir les valeurs des variables et en-têtes ; le remplacement complet révoque l’ancien accord. Ne pas utiliser de données réelles.
4. `city-local` : contrôler le programme Node, les trois arguments, le répertoire et la variable. Saisir `demo-local` (valeur fictive), cocher l’autorisation puis **Run and inspect**. C’est seulement ici que le processus démarre. Cocher `find_city` (`find-city`) et **Enable selected tools**. Essayer Paris avec `limit` à 3 et `include_archived` à True. `city-http` : vérifier l’URL 127.0.0.1, `Authorization` et `X-Collection`, saisir la même valeur fictive, consentir, **Connect and inspect**, sélectionner `look_up` (`look.up`), activer puis tester. Le suffixe du résultat indique le transport. **Stop** ferme aussi une inspection sans activation ; **Turn off and stop** révoque et ferme l’accès.
5. Dans un **autre terminal** dans le même worktree, copier la ligne `export HARNESS_AUTH_DIR=… OCTAVE_PLUGIN_BOT=…` imprimée par le script et utiliser le lanceur de ce checkout, pas l’installation habituelle :

   ```sh
   octave() { node ./bin/octave.ts "$@"; }
   octave plugins list
   octave plugins city_local tools
   octave plugins city_local find_city --help
   octave plugins city_local find_city --query Paris --limit 3 --include_archived true
   octave plugins city_http look_up --query Paris
   octave plugins gmail search --query is:unread
   ```

   Le terminal est celui de la personne, avec choix explicite du profil et du bot et sans démarrage automatique. Après désactivation, le même appel est refusé. Fermer ce terminal. `Ctrl+C` dans le premier ferme les serveurs et supprime le profil. En cas d’arrêt brutal, supprimer **seulement** ce profil de démo identifié par le chemin affiché.
6. Pour reproduire le vrai REPL sans appeler de modèle, `node --test tests/plugins.test.ts` lance un autre profil jetable. Il exécute des cellules et la CLI réelle en sous-processus et compare leurs résultats. Dans une conversation directe de bot, le parcours Python est :

   ```py
   plugins.list()
   plugins.city_http.tools()
   help(plugins.city_http.look_up)
   discover('rechercher mes notes')  # si Discover est activé
   await plugins.city_http.look_up(query='Paris', limit=3, include_archived=True)
   ```

   `plugins.list()` ne charge pas les schémas. La recherche lexicale interroge les fiches autorisées du tour, sans enrichir durablement l’index ni le prompt. L’ancien `integrations.discover` fonctionne encore. La couche MCP n'ajoute aucun outil au modèle. Le panneau de démo n’est pas une conversation avec un modèle réel.

## Périmètre d’import

| Cas | Comportement du POC |
| --- | --- |
| Racine | JSON UTF-8, 64 Kio, **soit** `mcpServers` **soit** `servers`, 1 à 12 entrées, noms publics ASCII. Clés dupliquées refusées. Le document d’origine reste en mémoire du service, pas d’export ni de persistance en clair. Le conserver chez soi pour un nouvel import. |
| Transport | `type` ou `transport`, sinon inféré de `command` ou `url`. `stdio` : exécutable absolu, `args` tableau (pas de découpage), `cwd` absolu (`/` par défaut), `env`. Une valeur `env` doit être une référence unique ; un littéral exige une nouvelle saisie à l’inspection et ne sera jamais utilisé en cachette. Les clés de chargement de code telles que `NODE_OPTIONS`, `LD_PRELOAD`, `PYTHONPATH` ou `PATH` sont bloquées. Le SDK hérite uniquement de sa liste restreinte sur Unix (`HOME`, `LOGNAME`, `PATH`, `SHELL`, `TERM`, `USER`) et des variables spécifiées. Pas de shell ajouté, de téléchargement ou d’installation automatique. |
| HTTP | `http`, `streamable-http`, `streamableHttp`, `streamableHTTP`. `url` HTTPS ou HTTP strictement `127.0.0.1` ou `[::1]`, sans identifiants, paramètres ni fragment ; `headers` ASCII imprimable, sans espace de bord, dont `Authorization`. Réponse HTTP limitée à 512 Kio décompressés par flux. Pas de redirection. Pas de repli SSE historique, OAuth ou changement de transport automatique. |
| Variables | Dans `headers` et `env` : `${env:KEY}`, `${KEY}`, `${input:id}` avec déclaration `inputs` de type `promptString` (`id`, `description`, `password`). Toutes les valeurs sont demandées masquées à la personne, rien n’est lu du système par interpolation. Ne jamais mettre de secret dans un nom, un chemin, une URL, une commande, un argument, une recherche ou la CLI. |
| Options | `timeoutMs` ou `timeout` en millisecondes (500 à 30 000, défaut 10 000), `allowedTools` liste fermée de noms originaux. `disabled:true` ou `enabled:false` bloque ; l’inverse n’active jamais. Une option inconnue, des entrées exécutables, une politique d’approbation non supportée ou des valeurs ambiguës bloquent au lieu d’être ignorées. |
| Outils | Jusqu’à 32 outils sur une page, 16 paramètres plats par outil. `string`, `integer`, `number`, `boolean`, énumérations de chaînes simples, paramètres requis et facultatifs. Pas de `$ref`, structures imbriquées, compilation de schémas, `outputSchema`, pagination ni médias. Texte borné, non fiable ; descriptions et instructions du serveur écartées. Points et tirets deviennent `_`, noms réservés préfixés, collisions refusées. Une notification de changement ou un écart de conversion à l’appel invalide l’accord. Réinspecter puis réautoriser. Chaque fonction résolue porte la révision de son accord ; même après réactivation, il faut la redemander. Le flux HTTP de notifications peut expirer : la comparaison avant appel reste nécessaire. |

## Limites de confiance et suite

Seule la page locale authentifiée gère les accès. Pas de gestion par l’agent, par la CLI ou par le pont distant. Les autorisations MCP disparaissent à l’arrêt du service ; le moteur n’a ni commande de lancement ni identifiants. Les travailleurs, les événements et les tours terminés ne reçoivent pas les droits de la conversation directe. Les résultats marquent la provenance externe. Les données du navigateur et du service ne sont pas une frontière entre programmes lancés sous le même compte système.

**Un programme local a les droits du compte.** Un exécutable choisi peut lui-même télécharger, lire des fichiers, créer des processus ou joindre le réseau. Une annotation `readOnlyHint` ne prouve rien : il faut aussi autoriser les outils un par un et faire confiance au serveur. Un serveur qui reçoit un secret peut l’utiliser ou le transformer ; le filtrage des échos connus n’est pas une garantie contre un serveur malveillant. Pas d’isolation des descendants ni de garantie anti-déni de service d’un SDK face à un flux hostile. Ne pas déployer ce POC tel quel.

Pour migrer progressivement, garder les clients et leurs accords dans leurs connecteurs, exposer d’abord les lectures natives par le registre et vérifier la parité avant de simplifier les anciennes façades. Ne déplacer ni Messaging ni Events. Avant d’élargir : isolation du programme et du réseau, coffre par profil, révocation bornée de tout l’arbre des processus, puis accords individuels pour les écritures. Ne jamais en déduire un droit d’écriture à partir du seul schéma MCP.

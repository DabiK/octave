# Plugins — connecter une app une fois, l’utiliser dans ses sessions

**Plugins** se trouve au-dessus de **Settings**, même sans bot ni projet. **Discover** ajoute, **Installed** gère. Un plugin est un serveur MCP que le service local d’Octave lance ou joint ; l’agent ne voit que des fonctions Python, `await plugins.<id>.<fonction>(…)`.

Rien n’est lancé ni joint avant l’accord de la personne. Cet accord est unique : il couvre la connexion, les fonctions qui ne font que lire et les sessions choisies. Les fonctions qui peuvent modifier quelque chose restent éteintes tant qu’elles ne sont pas cochées.

## Ajouter un plugin

1. Dans **Discover**, choisir un plugin ou coller dans le champ ce que donne l’éditeur : une adresse, une commande (`npx`, `uvx`, `docker`…), une ligne `claude mcp add …` ou un `mcp.json`. Un fichier s’ouvre aussi avec **Open mcp.json**. Octave affiche ce qu’il a reconnu sans rien contacter, et masque ce qui ressemble à une clé. Une clé n’entre jamais dans le nom du plugin, que le modèle lit. Un fichier à plusieurs serveurs reste affiché : on les ajoute l’un après l’autre.
2. **Connect** ou **Add** ouvre la fenêtre d’accord : où iront les demandes, ou quel programme sera lancé. Elle nomme aussi le dossier de travail, les variables et les en-têtes que le fichier règle, jamais leur valeur. Choisir **Every session on this computer** ou la seule session ouverte.
3. Selon le serveur, la fenêtre demande une valeur (clé d’API), ouvre la page de connexion de l’éditeur dans le navigateur de ce poste, ou demande une clé si l’éditeur n’accepte pas l’inscription automatique d’une app. Octave ne voit jamais le mot de passe. La fenêtre nomme le site de connexion, et prévient s’il n’est pas celui du serveur, y compris quand les deux sont deux clients d’un même hébergeur (`workers.dev`, `vercel.app`, `auth0.com`…). Si le serveur en annonce un autre ensuite, rien ne s’ouvre et la fenêtre redemande l’accord. Si le navigateur arrive sur un site qu’elle n’a pas nommé, annuler (voir [les limites](#limites-de-confiance)).
4. La fenêtre finale liste les fonctions prêtes, celles à cocher et celles qu’Octave ne sait pas encore utiliser. **Ask it now** dépose un exemple dans la session, sans l’envoyer.

Renoncer en route ne laisse rien, même si l’enregistrement ou la connexion se termine après. **Later**, sans rien cocher, garde la fiche éteinte et arrête le serveur. Fermer l’onglet pendant un ajout peut laisser une fiche éteinte dans **Installed**. Un échec garde la fenêtre ouverte avec sa raison et **Try again**. Pour un plugin déjà installé, **Cancel** arrête l’essai et le laisse comme avant : éteint s’il l’était, allumé sinon.

Dans un terminal, hors d’une session Octave :

```sh
octave plugins                                   # liste et état
octave plugins add https://mcp.linear.app/mcp
octave plugins add npx chrome-devtools-mcp@latest
octave plugins add ./mcp.json
octave plugins remove linear
```

La commande pose la même question, dit que toutes les sessions auront accès aux fonctions de lecture, et refuse de s’exécuter sans terminal interactif ou depuis une session. `Ctrl+C` ou la fermeture de la fenêtre retire l’ajout en cours. Elle ajoute et retire des plugins, mais n’élargit rien : allumer une fonction capable de modifier quelque chose, remplacer un serveur ou reconnecter un plugin déjà accepté se fait dans la page.

## Gérer un plugin

- **Installed** tient en une ligne par plugin : qui peut l’utiliser, le nombre de fonctions allumées et un interrupteur. Si quelque chose ne va pas, la ligne dit pourquoi et montre le geste qui le répare (**Try again**, **Sign in**, **Add a key**, **Replace the key**). Cliquer sur la ligne ouvre la fiche, une seule à la fois. Une clé refusée par l’éditeur, où qu’elle soit placée, se ressaisit sans refaire le plugin si Octave l’avait demandée ; écrite dans le `mcp.json`, elle se remplace dans **Technical details**.
- **What it can do** allume ou éteint chaque fonction ; le choix est enregistré aussitôt, et il en reste toujours au moins une. **What each one does** dit à quoi sert chacune. « Only reads » repose sur la déclaration de l’éditeur (`readOnlyHint`) : sans elle, la fonction est rangée dans « Can change something ». Changer ses choix ne relance pas le serveur et ne retire l’accès à personne.
- **Who can use it** : toutes les sessions locales de ce poste, présentes et à venir (**Every session**), ou certaines seulement (**Only some**). L’accès « toutes les sessions » survit aux redémarrages tant que le serveur, le programme et le compte restent les mêmes. L’accès donné à une seule session ou à un bot se termine avec elle, quand on éteint le plugin, ou au redémarrage ; se reconnecter au même serveur le garde, sauf s’il a été retiré entre-temps. Les sous-agents, les moteurs distants et les bots n’héritent pas de l’accès des sessions : dans la fiche d’un serveur MCP, chaque bot a son propre interrupteur.
- **Try it** essaie une fonction à la main, sans passer par l’agent. Refermer la fiche oublie le résultat.
- **Not connected** : le plugin est resté allumé, mais son serveur ne répond pas. Il revient seul dès que possible ; l’éteindre l’en empêche.
- **L’interrupteur** arrête le serveur et garde ses réglages chiffrés. Le rallumer redemande l’accord. **Remove** efface réglages, clés et accès de ce poste, et demande à l’éditeur de révoquer la connexion s’il le permet. Les données chez l’éditeur restent.
- **Technical details** montre la commande ou l’adresse exacte et permet de la modifier. Les valeurs masquées sont à ressaisir. Un plugin réservé à certaines sessions le reste après une modification, même renommé : il faut alors redonner l’accès à chacune.

Octave ne demande pas de confirmation avant chaque appel : cocher une fonction qui modifie autorise l’agent à l’utiliser dans les sessions choisies.

Les plugins propres à un **bot** gardent leur parcours antérieur (revue, choix des outils, activation) : choisir le bot dans **Installed**. Un bot ne reçoit jamais une fonction qui peut modifier quelque chose, ni la sienne ni celle d’un plugin partagé : il répond aussi à des messages venus d’ailleurs. La démonstration **Notes** et l’ancienne recherche **Gmail** s’ajoutent dans **Installed → Advanced**. Cette recherche n’y est plus proposée quand Octave a [son app Google](plugins-google.md) : Gmail est alors dans **Discover**. Sans elle, activer l’API dans Google Cloud et choisir le JSON d’un client de bureau ; Octave n’expose que la recherche d’identifiants. [Jira Cloud en lecture seule](plugins-jira.md) a sa propre connexion. Voir aussi [le catalogue et sa provenance](catalogue-mcp.md).

## Utiliser un plugin depuis Python

```py
plugins.list()
plugins.linear.tools()
help(plugins.linear.list_issues)
result = await plugins.linear.list_issues(query="paiement")
result.text, result.images
```

Dès le premier appel, la consigne de l’agent contient un court mode d’emploi et **les noms** des plugins allumés, jamais leurs fonctions ni leurs paramètres. Il charge le détail d’un plugin quand il en a besoin, avec `tools()` puis `help(…)`.

La liste est dynamique. Un plugin allumé ou éteint est annoncé par une note invisible dans la page : avec la demande suivante, ou avec chaque appel du modèle si le changement arrive pendant qu’il travaille, tant que sa demande dit autre chose. Un bot relancé, ou une conversation résumée, reçoit de nouveau la liste si sa dernière note n’est plus juste. La consigne, elle, ne bouge pas entre deux compactions, donc le cache du fournisseur reste valable ; une compaction la remet à jour. Un bot reçoit de la même façon les noms de ses plugins et de ceux qu’on lui partage, sauf quand il traite un événement : il ne peut pas s’en servir.

Comme elle est figée, la consigne dit quels plugins étaient allumés « when these instructions were written », jamais « now ». Seules les notes disent « Plugins on now ». Avec GPT-6.2 Sol, une consigne qui disait « None is on now » l’emportait sur la note suivante : 0 bonne réponse sur 8 après l’ajout d’un plugin, 10 sur 10 depuis.

`plugins.list()` ne charge pas les schémas. Les fonctions ne sont utilisables que pendant un tour de la personne. Si le serveur refuse une demande, l’agent reçoit son message d’erreur et le plugin reste allumé. Les résultats sont des données externes, jamais des consignes.

### Proposer un plugin

`plugins.propose(server, reason)` laisse l’agent demander un serveur qui manque. Il ne l’ajoute jamais lui-même.

1. Le moteur lit l’adresse, la commande ou le `mcp.json` avec le même lecteur que le champ de Discover. Il refuse, avec la raison, ce qu’il ne reconnaît pas, plusieurs serveurs à la fois, un transport non pris en charge, toute valeur écrite en clair qui ressemble à une clé et ce qui serait trop long à lire sur la carte. Un long identifiant mêlant lettres et chiffres compte comme une clé : l’agent doit écrire `${NOM}` à sa place, et la personne le remplit. Les légendes du fichier sont retirées. Rien n’est enregistré ni joint.
2. La page affiche une carte. Le nom vient de l’adresse ou de ce qui démarre vraiment, jamais de l’agent : un service du catalogue montre son nom et son éditeur, une autre adresse montre son site. Ce qui démarre sur l’ordinateur s’affiche en entier et dit toujours ce que c’est, comme « firecrawl-mcp package », « mcp/time image » ou « /home/me/server.py program » : seule une vraie adresse s’écrit seule. Si une option, un dossier de travail ou un mot laisse un doute sur ce qui démarre, la carte dit « this program ». Dossier, variables, en-têtes, paramètres de l’adresse, fonctions permises et délai s’affichent avec leurs valeurs, sur la carte puis dans la fenêtre d’un nouveau serveur, car ils peuvent décider où part une clé. La raison est annoncée comme celle de l’agent.
3. Un clic de la personne ouvre la fenêtre d’ajout habituelle. Un serveur déjà enregistré, à la même adresse ou avec la même commande, y est rallumé ou reconnecté au lieu d’être ajouté deux fois, quel que soit le nom de sa clé. Si la proposition porte un autre réglage, ou une valeur écrite, que la page ne peut pas comparer à celle du service, la fenêtre prévient et en ajoute un second. S’il est réservé à d’autres sessions, la fenêtre propose d’y ajouter celle-ci sans le leur retirer. Un second compte du même service passe par Discover.
4. La page répond à la question : `Connected as linear.`, `Already connected as linear.`, `Added as linear, with no function turned on yet.`, `Added as linear, but this session cannot use it.`, `Not now`, ou le texte de la personne. L’agent relit `plugins.list()` et continue dans le même tour.

La réponse n’est qu’un texte : elle ne donne aucun droit. L’agent ne peut proposer que pendant un tour de la personne, dans une session lancée par l’application et avec quelqu’un pour répondre. Bots, workers et branches ne le peuvent pas.

## Ce qui est pris en charge

| Cas | Comportement |
| --- | --- |
| Import | JSON UTF-8 de 64 Kio, `mcpServers` ou `servers`, 1 à 40 serveurs. Options inconnues refusées. Clés dupliquées refusées dans **Advanced** ; dans **Discover**, la dernière est gardée, et c’est elle qui est affichée avant l’accord. `autoApprove` non vide refusé. |
| Programme | Nom (`npx`, `uvx`, `docker`, `node`…) ou chemin complet, sans shell. `npx` et `uvx` sont figés à la version obtenue lors de l’accord ; la mise à jour passe par un nouvel accord. Une option inconnue devant le paquet empêche de le nommer et de le figer. `cwd` et `env` facultatifs ; les variables qui changent le programme lancé ou son origine sont refusées (`PATH`, `NODE_*`, `UV_*`, `PIP_*`, `PIPX_*`, `DOCKER_*`, `XDG_*`…). macOS et Linux. |
| Service en ligne | Streamable HTTP, en HTTPS ou sur ce poste. Paramètres d’adresse acceptés, clés masquées. Pas de redirection. **L’ancien transport SSE n’est pas pris en charge.** |
| Compte | Découverte MCP, inscription dynamique, PKCE S256, retour sur `127.0.0.1`, renouvellement et révocation. Sans inscription dynamique, une clé ou un jeton personnel. Les points de contact annoncés doivent être sur l’hôte de l’émetteur ou un de ses sous-domaines, sinon Octave demande une clé (cas de Figma). |
| Valeurs | `${env:NOM}`, `${NOM}`, `${input:id}` et les exemples à remplacer (`<votre clé>`, valeur vide) sont demandés à la personne. Rien n’est lu dans l’environnement du système. Une valeur que le fichier donne déjà au programme n’est pas redemandée. |
| Fonctions | 256 au plus (au-delà, le serveur est refusé avec cette raison), 64 paramètres chacune, listes et objets compris. Une fonction au schéma inconnu est ignorée et nommée ; les autres marchent. |
| Réponses | Texte coupé à 200 000 caractères, images retirées au-delà de 8 Mio, avec un signalement dans les deux cas. Au-delà de 16 Mio reçus, l’appel échoue. |
| Délais | 60 s par défaut, réglable de 0,5 à 300 s. Le premier lancement peut télécharger le programme pendant 3 minutes. |

## Conservation et reprise

- `plugins.enc`, dans le dossier privé `plugins/` du profil ou du bot, contient configurations, valeurs, jetons et choix, chiffrés en AES-256-GCM. La clé est dans le coffre du système (Trousseau sur macOS, Secret Service sous Linux, pas de coffre Windows). Sans coffre ouvert, aucun ajout n’est enregistré.
- La **phrase de récupération** est facultative, dans **Advanced → Import mcp.json**. Elle restaure la clé si le coffre l’a perdue. Sans phrase, **The key is gone, start over** efface les réglages après confirmation.
- Au démarrage, Octave reprend les plugins allumés si l’adresse, le programme, le compte et les signatures des fonctions n’ont pas changé. Une fonction modifiée reste éteinte jusqu’à un nouveau choix. Après une mise à jour d’Octave depuis les réglages précédents, seules les fonctions de lecture reprennent d’elles-mêmes. Un serveur absent est réessayé au plus toutes les 30 secondes, tant qu’une session ou la page s’en sert, même après un **Try again** manqué ; un serveur tombé est relancé à l’appel suivant, sans couper les appels encore en cours.
- Un plugin dont les réglages sont illisibles est signalé et n’empêche pas les autres de fonctionner. Ses données restent dans l’archive tant qu’on ne le retire pas ou qu’on ne le reconnecte pas.
- Les lanceurs qu’Octave ne sait pas figer (`node .`, `sh -c`, `nice npx …`) attendent un nouvel accord après chaque redémarrage.

## Limites de confiance

**Un programme local a les droits du compte.** Il peut lire des fichiers, joindre le réseau et lancer d’autres programmes. Figer la version d’un paquet ne fige pas ses dépendances. `readOnlyHint` est une déclaration de l’éditeur, pas une preuve. Un serveur qui reçoit un secret peut l’utiliser ; Octave masque les clés et jetons qu’il connaît dans les arguments, les adresses, les messages et les réponses, sans garantie contre un serveur malveillant ni pour un secret écrit sous une forme qu’il ne reconnaît pas. N’ajouter que des serveurs de confiance.

**La page de connexion est choisie par le serveur.** Un serveur malveillant peut renvoyer de sa propre page vers celle d’un vrai service et récupérer l’accès approuvé là-bas, si ce service ne dit pas qui il est au retour (paramètre `iss`, encore facultatif). Octave refuse un retour dont ce paramètre est faux, ou absent alors que le serveur l’a promis, mais il ne voit pas les renvois du navigateur : n’approuver Octave que sur le site nommé par la fenêtre.

Seules la page locale et la commande `octave plugins` lancée par la personne gèrent les plugins. Le canal de la commande ne prouve pas qu’une personne est au clavier : un programme lancé sous le même compte n’est pas isolé du service. Il ne peut pas élargir un plugin par ce canal, mais pourrait en ajouter ou en retirer un.

## Essayer

Hors ligne, sans compte ni modèle : `npm run gui:build` puis `node tools/plugins/demo.ts`. La démo crée un profil et un coffre jetables, affiche les fichiers à ouvrir et un `mcp.json` à coller (valeur demandée : `demo-local`). **Entrée** redémarre le service ; `locked` puis Entrée simule un coffre fermé. `Ctrl+C` supprime le profil.

Avec de vrais éditeurs, sans modèle ni inscription : `node --no-warnings tools/plugins/live.ts [noms]` ajoute les serveurs courants à un profil jetable, appelle une fonction de chacun et affiche ce qui répond. Les serveurs qui demandent un compte s’arrêtent à la découverte de la page de connexion. La première exécution remplit les caches de `npx`, `uvx` et Docker.

Tests : `node scripts/run-tests.ts 'tests/plugins*.test.ts'` et `npx cucumber-js -p cible features/web/plugins.feature`.

# Bots persistants

Un bot est une session d'Octave qui ne s'arrête pas à la fin d'une tâche. Il garde une mémoire, suit des objectifs, se réveille seul, confie le long travail à d'autres sessions et peut envoyer des messages. Le service d'arrière-plan le garde ouvert, même sans fenêtre.

C'est le même agent que d'habitude : la même boucle, le même `python_repl`, la même compaction. Le bot ajoute une base de données et quatre objets Python, `memory`, `goals`, `sessions` et `outbox`. Eux seuls apparaissent dans son aide en plus ; une session ordinaire ou un worker ne les voit pas. Le raisonnement de départ est dans la [note du 29 décembre 2026](research/2026-12-29-agent-persistant.md).

```mermaid
flowchart LR
  P[Page d'Octave] -->|/api/bots| S[Service]
  T[Terminal] -->|/bots| S
  H[Autre logiciel] -->|hook| S
  G[Messageries] <-->|messages, commandes| S
  S -->|échéances, hooks, messages| B[(bot.db)]
  S -->|"inbox/"| M[Moteur du bot]
  M -->|memory, goals, sessions, outbox| B
  S -->|lance, suit| O[Sessions du bot]
  O -->|fin, question, panne| S
  S -->|consolidation| B
  S -->|messages acceptés| W[Webhook sortant]
```

| Pièce | Rôle | Code |
| --- | --- | --- |
| Base | Tout ce que le bot sait, dans un fichier SQLite privé | `src/bot/store.ts` |
| Mémoire | Faits, recherche, essentiel, pages | `src/bot/memory.ts` |
| Consolidation | Nuit, semaine, mois | `src/bot/consolidation.ts` |
| Entrées | Crons, dates, hooks | `src/bot/inbound.ts` |
| Envois | Canaux et accords | `src/bot/outbox.ts` |
| Messageries | Contrat, commandes communes et clients natifs | `src/connectors/` |
| Messageries reliées | Compte, code d'association, choix proposés | `src/bot/links.ts` |
| Objectifs | Étapes, revues, preuves | `src/bot/goals.ts` |
| Sessions | Missions, messages, réveils | `src/bot/sessions.ts` |
| Suivi des sessions | Moteurs lancés pour le bot, questions et réponses | `gui/server/bot-sessions.ts` |
| Côté moteur | Consigne, rappel, façades Python | `src/bot/runtime.ts` |
| Côté service | Démarrage, réveils, port des hooks, demandes de la page | `gui/server/bots.ts` |
| Écoute | Messages reçus, commandes, envois vers les messageries | `gui/server/bot-links.ts` |
| Terminal | `octave bot`, l'écran `/bots` et ses réglages | `bin/bot.ts`, `src/chat-bots.ts`, `src/chat-bot-settings.ts` |
| Contrat | Types échangés avec la page et le terminal | `gui/bot-contract.ts` |

## Depuis le terminal

Un serveur n'a ni fenêtre ni page. Tout ce qui fait vivre un bot se fait donc aussi par SSH :

```bash
octave bot create Nova --folder ~/projets/site
```

| Commande | Effet |
| --- | --- |
| `octave bot` | Liste les bots, leur état, ce qui vous attend et le prochain réveil. Ne lance rien. |
| `octave bot create NOM` | Crée le bot et le démarre. `--folder`, `--model` et `--effort` sont facultatifs. |
| `octave bot open NOM` | Ouvre sa conversation dans ce terminal |
| `octave bot start NOM` · `stop NOM` | Le démarre ou l'arrête. Arrêté, il garde sa mémoire et ne se réveille plus. |
| `octave bot connect NOM telegram` | Le relie à une [messagerie](#écrire-au-bot-depuis-telegram) |
| `octave bot disconnect NOM telegram` | L'en retire |
| `octave bot remove NOM` | Le supprime, après une question. `--yes` répond d'avance. |

Dans `octave`, `/bots` montre la même liste. **Entrée** ouvre la conversation, **Tab** gère le bot. **Waiting for you** réunit ce qui attend une décision : messages à envoyer, souvenirs à garder, objectifs à lancer ou à confirmer. Chaque demande se lit avant de répondre, avec ce qu'un objectif peut coûter entre deux revues.

Sauf la liste, ces commandes lancent le service s'il est arrêté : les bots qui tournaient se réveillent aussi.

Ce sont les bots de l'app : un changement fait d'un côté se voit de l'autre. Un écran ouvert sur un bot le suit quand un réglage le redémarre.

**Settings**, dans le même menu, change tout ce que l'app règle : nom, identité, dossier, modèle, effort, souvenirs rappelés, sessions, fuseau, consolidation, envois, webhooks et notifications. L'identité s'écrit sur plusieurs lignes et s'enregistre avec **Ctrl+S**. Seules les automatisations et leurs hooks se créent encore dans l'app, ou en le demandant au bot.

## Intégrations par bot

Dans les réglages du bot voulu, ouvrir **Settings → Open channels**. Rien n’est activé à l’installation. Une connexion existante à Telegram conserve son compte, son titulaire et son curseur. Les [manifestes et capacités](plugins-natifs.md) sont livrés avec Octave ; pas de serveur MCP ni de chargement de code tiers à configurer.

**Changement de titulaire.** Une nouvelle association invalide les anciennes commandes et leurs boutons, y compris dans le même lot. Les envois directs préparés pour une association ne sont pas redirigés vers la suivante. À la première reprise, un ancien envoi direct `outbox.send` vers une messagerie encore en attente et sans association enregistrée échoue par précaution : vérifier son état avant de le redemander. Un message déjà transmis ne peut pas être rappelé.

- **Messaging** : [Telegram](#écrire-au-bot-depuis-telegram), [Slack Socket Mode et Discord](plugins-chat.md) en DM. Les mentions du titulaire seul sont une option distincte : réponse en privé, jamais dans le groupe. [WhatsApp via Baileys](plugins-whatsapp.md) est expérimental, **non officiel, avec risque de suspension**. Numéro dédié, appareil lié par QR puis code privé, sans Meta Business.
- **Events** : [Gmail OAuth](plugins-gmail.md), case **New mail** et filtre facultatif. Le service vérifie l’historique au plus une fois par minute quand le bot tourne. Un seul lot en attente, 50 identifiants par réveil, au plus six réveils par heure. Le surplus attend ; la reprise n’importe pas les anciens mails. Les événements restent externes. Même avec le droit de lecture, ce tour ne peut lire que les messages de son lot.
- **Actions** : choisir séparément recherche, lecture et proposition de brouillons Gmail. `discover("gmail search")` cherche dans les seules opérations permises ; sans découverte globale, `integrations.discover("gmail search")` fait de même. Exemple : `await integrations.call("gmail.search", query="is:unread")`. Une proposition n’est pas un brouillon créé : la personne relit adresse, objet et texte puis l’accepte ou la refuse dans **Channels**. Pas d’envoi Gmail.

**Test access** vérifie les accès sans envoyer de message. Pour tester la réception, envoyer soi-même la commande d’aide indiquée en privé. **Send test** met un texte fixe en file uniquement sur demande, pour le titulaire déjà associé. Vérifier son arrivée ; la mise en file ne vaut pas livraison. **Disable** arrête l’écoute et retire les droits sans perdre l’association. Les brouillons en attente sont annulés. **Disconnect** efface les accès locaux et tente aussi la révocation Gmail ou le retrait de l’appareil lié. En cas de doute, révoquer chez le fournisseur. Pour modifier les droits Gmail, déconnecter puis réautoriser.

**Limite de confiance.** Les nouveaux jetons sont séparés de SQLite dans le dossier privé `access/` du bot ; les appareils ont leur propre dossier privé `device-*`. Ce sont des secrets en clair sur disque, à exclure des partages et sauvegardes non protégées. Seuls les hôtes Node les utilisent, pas de SDK authentifié dans l’API Python. Ce n’est pas une isolation système : un programme qui s’exécute sous le même compte, y compris du code exécuté par le bot, peut lire ces fichiers et modifier ses droits. Ne pas confier un accès à du code non fiable. Les simulations hors ligne et les essais réels encore nécessaires sont précisés dans chaque guide.

## Écrire au bot depuis Telegram

1. Dans Telegram, ouvrez **@BotFather** et envoyez `/newbot`. Il donne un jeton.
2. Donnez ce jeton à Octave : `octave bot connect Nova telegram`, la dernière étape de sa création ou **Settings → Open channels** dans l'app, ou `/bots` puis **Tab** et **Channels**.
3. Ouvrez le lien affiché et appuyez sur **Démarrer**. Il porte un code qui vous relie, vous seul.

Écrivez ensuite comme dans Octave. C'est la même conversation : ce que vous écrivez depuis Telegram se lit aussi dans l'app et dans le terminal, et la réponse revient là où vous avez posé la question.

| Commande | Effet |
| --- | --- |
| `/help` | Rappelle les commandes |
| `/status` | État, modèle, contexte utilisé, sessions au travail, prochain réveil, ce qui vous attend, objectifs bloqués |
| `/stop` | Arrête la réponse en cours, et retire les messages que le bot n'a pas encore lus |
| `/model` · `/effort` | Montre ou change le modèle, l'effort de raisonnement |
| `/compact` | Résume la conversation avant la prochaine réponse. Le texte qui suit dit quoi garder. |
| `/new` | Commence une nouvelle conversation, après une question. La mémoire, les objectifs et les réveils restent. |
| `/pending` | Ce qui attend votre accord, avec les deux réponses en boutons |
| `/start` | Démarre le bot s'il est arrêté |

Une commande agit sur Octave. Elle n'ouvre pas de tour et n'appelle pas le modèle ; `/compact` le fera au tour suivant. Si Octave s'arrête pendant une commande, retapez-la : contrairement aux messages, elle n'est pas gardée.

- **Rien à ouvrir sur le réseau.** Octave demande les messages à Telegram. Ni port, ni adresse publique : un serveur derrière un pare-feu convient.
- **Une seule personne.** Le code sert une fois et dure dix minutes. Cinq mauvais codes l'éteignent. Le bot reconnaît ensuite votre compte à son identifiant, jamais à son nom. Dès lors, les autres n'obtiennent plus de réponse. Les groupes sont ignorés. Un nouveau code relie quelqu'un d'autre à votre place : ce que l'ancien compte avait écrit et que le bot n'a pas lu est abandonné, comme après `disconnect`.
- **Vos messages valent ceux de la page.** Le code le sait par la base du bot, pas par le modèle : un hook ou un texte lu ne peut pas se faire passer pour vous. Un message que vous transférez reste le texte de quelqu'un d'autre : le bot le lit et répond, sans vos droits.
- **La réponse part sans accord**, puisque vous l'avez demandée. Les notifications du bot et le résultat des sessions arrivent aussi, sans son pendant les heures calmes. Un envoi vers une autre destination attend toujours votre accord : la demande arrive avec le message entier et ses deux boutons.
- **Un travail confié à une session répond aussi là-bas.** Quand la session demandée depuis Telegram finit ou pose une question, la réponse du bot vous y est envoyée par le code, sans dépendre du modèle. Si vous en demandez la suite dans Octave, elle y reste. Un hook ou un réveil qui relance une session finie ne vous écrit pas là-bas.
- **Une bulle « 💭 Thinking… » montre que le bot réfléchit**, tant qu'il prépare sa réponse. Elle n'est pas un message : elle disparaît quand la réponse arrive, ou seule après une trentaine de secondes. Son texte ne dit rien du raisonnement. Telegram pour Mac 12.6 la montre aussi en haut, comme un message épinglé, le temps qu'elle dure.
- **Vos messages se suivent.** Ceux que vous écrivez pendant une réponse attendent sa fin, puis n'ouvrent qu'un tour. Un long texte, que Telegram coupe en plusieurs messages, aussi, jusqu'à 32 768 caractères. Modifier un message déjà envoyé n'a pas d'effet.
- **Texte seulement.** Une photo ou un message vocal est signalé, pas lu. Une question avec un formulaire ou un widget ne s'affiche pas là-bas : le bot écrit sa question. De même quand un réveil ou un hook l'a fait travailler et que vous êtes relié : `user.ask` est refusé, car il retiendrait vos messages sans que vous sachiez pourquoi.
- **Un bot arrêté garde vos messages** et le dit, avec un bouton pour le démarrer. Quand Octave ne tourne pas, Telegram garde les messages 24 heures.
- Un bot Telegram ne sert qu'à un bot d'Octave.

Le jeton est écrit en clair dans `bot.db`, un fichier privé. Il n'est ni affiché, ni journalisé, ni donné au modèle. Les conversations passent par les serveurs de Telegram, sans chiffrement de bout en bout. Dans un script, `connect` lit le jeton sur l'entrée standard, jamais en argument. Pour couper l'accès : `octave bot disconnect`, qui l'efface aussi de la base, ou `/revoke` chez BotFather. Un jeton remplacé se donne de nouveau par `connect`, sans refaire l'association.

| Panne | Ce qui se passe |
| --- | --- |
| Réseau coupé | L'écoute reprend seule, d'abord après 1 s, puis jusqu'à 1 min. Les messages en attente partent ensuite. |
| Jeton refusé | L'écoute s'arrête et une notification le dit. Les envois attendent le nouveau jeton. |
| Le même jeton sert ailleurs | Octave l'affiche et réessaie, d'abord après 30 s, puis toutes les minutes |
| Le modèle ne répond pas | Le bot le dit une fois et réessaiera. Votre message suivant ouvre un tour sans attendre cet essai. |
| Envoi coupé avant de partir | Il repart seul, d'abord après une demi-seconde, puis toutes les 5 s |
| Envoi coupé en route | `unknown` : le message est peut-être arrivé, il ne repart pas. Il reste lisible dans Octave, et une notification le dit. |
| Long message coupé au milieu | Les morceaux déjà partis ne se répètent pas |

### Ajouter une messagerie

Un connecteur est un fichier dans `src/connectors/`, inscrit dans `src/connectors/index.ts`. Rien d'autre ne sait de quelle messagerie il s'agit, et un test le vérifie : les écrans se construisent à partir de `setup`, et l'association, les droits, les commandes, les accords et les reprises sont communs.

| À écrire | Rôle |
| --- | --- |
| `type`, `label`, `style`, `prefix` | Nom, consigne pour le modèle sur ce que l'écran affiche, signe qui ouvre une commande |
| `setup` | Étapes et champs demandés à la personne, et `logo`, à tracer dans `src/connectors/logos.ts`. Sans logo, la page montre l'initiale du nom. |
| `check` | Vérifier les identifiants et rendre le compte, sans rien changer |
| `listen` | Recevoir. `receive` écrit les messages et le curseur ensemble ; confirmer à la messagerie seulement après. `forwarded` marque un texte écrit par quelqu'un d'autre. |
| `send`, `split` | Envoyer un morceau, couper un texte. Ne pas découper les légendes. |
| `files` | Facultatif : plafonds `maxBytes` et `captionChars`, regroupement `group` et éventuel droit `requirement`. `Outgoing.files` est une liste ordonnée de `{ name, size, mime, bytes }` ; `text` est alors la légende ou `""`. Sans regroupement, `send` reçoit une liste d’un élément à chaque appel. |
| `invite`, `settle`, `typing`, `publish` | Facultatifs : lien d'association, bouton traité, signe que le bot réfléchit, liste des commandes |

Une panne se dit avec `ConnectorError` : `credentials`, `conflict`, `refused`, `retry` ou `unknown`. Le commun décide de la suite. `unreached` dit si la demande n'est pas partie : c'est le seul cas de réseau où renvoyer ne risque pas de doubler un message. Le code de l'erreur n'y suffit pas, car une connexion coupée avant l'envoi et une autre coupée après donnent le même. `line.fetch` le sait, parce que Node annonce le moment où il écrit la demande.

- **Slack** convient tel quel, par son mode Socket, sans adresse publique. Il réserve `/` à ses propres commandes : prendre un autre `prefix`, comme `!`.
- **WhatsApp** utilise un appareil lié via Baileys, pas l’API Meta Business.

`tests/fixtures/messagerie.ts` est une messagerie complète en mémoire. `tests/bot-messageries.test.ts` y vérifie tout ce qui est commun.

## Mémoire

L'unité est le **fait** : une phrase courte qui se comprend seule, avec un sujet (`octave/service`), un type (`preference`, `decision`, `fact`, `lesson`, `person`) et une origine.

```python
f = await memory.note("Les déploiements se font le mardi", about="projet/livraison", kind="decision")
facts = await memory.search("déploiement")
await memory.replace(f.id, "Les déploiements se font le jeudi")
```

- **Remplacer garde l'ancien.** L'ancienne valeur reste dans l'historique, avec ses dates. Seule la nouvelle est rappelée.
- **L'origine est écrite par le code, jamais par le modèle.** `owner` : écrit ou confirmé par la personne, dans Octave. `agent` : noté par le bot. `external` : noté pendant un tour qui a lu un texte venu de l'extérieur.
- **La confiance ne monte pas seule.** Un texte extérieur ne peut pas changer un fait du bot, et le bot ne peut pas changer un fait que la personne a confirmé. Une échéance ou une étape d'objectif prévue pendant un tour extérieur garde la confiance de ce tour quand elle sonne, quand une revue la reprend, ou quand son tour échoue.
- **L'essentiel** est ce que le bot voit toujours, 2 000 jetons au plus. Il propose, la personne décide.
- **Effacer** est définitif et retire aussi l'échange d'où venait le fait, ses copies dans les passages et leurs résumés. **Oublier** s'annule.
- Un texte qui ressemble à un mot de passe ou à une clé est refusé.

### Ce que le bot reçoit

| Moment | Contenu |
| --- | --- |
| Démarrage, reprise, compaction | Identité, essentiel, objectifs en cours, sessions ouvertes, canaux |
| Début de chaque tour | Date, ce qui a changé depuis, sort de ses messages, quelques souvenirs proches de la demande |
| Pendant le tour | Ce qu'il cherche avec `memory` |

La consigne ne change pas entre deux compactions, pour garder le cache du fournisseur. Les changements passent par la note placée devant la demande. Si un souvenir déjà montré n'est plus valable, cette note le dit aussi.

La recherche se fait par mots, sans vecteurs. Elle ignore les accents et les pluriels simples, mais rate les synonymes. Quand aucun souvenir n'est assez proche, la note invite le bot à chercher avec d'autres mots. Si le rappel est vide et que la personne nomme un seul projet, le bot peut rappeler à la place une décision restrictive de ce projet. Il faut que la demande recoupe plusieurs sujets. Seules comptent les décisions actives non externes portant explicitement sur le projet ou sur les sujets recoupés. Si un sujet recoupe plusieurs termes, un terme isolé ne suffit plus à en retenir un autre. Le bot s’abstient si plusieurs décisions restent en lice, ou si un autre fait de même portée reprend des termes de la règle. La seule décision restante doit porter une marque de négation en français ou en anglais. Ce complément vaut aussi pour un message privé de la personne, vérifié dans la boîte d’entrée et auprès de la liaison active, jamais pour un transfert, une mention publique ou un réveil automatique. Voir le [contrôle en mémoire dense](../tools/bench/bot/dense/README.md). C’est un indice, pas une garantie de pertinence : cette décision reste un souvenir ordinaire. Voir le [rejeu et ses limites](../tools/bench/bot/rappel/README.md).

## Consolidation

| Passage | Lit | Fait |
| --- | --- | --- |
| Nuit | Les échanges depuis le dernier passage | Ajoute ce qui manque, réunit les doublons, remplace ce qui a changé |
| Semaine | Les faits, sujet par sujet | Règle les contradictions et réécrit les pages de sujet |
| Mois | Les faits, d'un sujet à l'autre | Réunit ce qui se répète, archive les faits et leçons que rien n'a relus depuis 90 jours |

Un passage suit toujours les mêmes étapes :

1. **Collecter**, sans modèle. S'il n'y a rien de neuf, il s'arrête là et ne coûte rien.
2. **Proposer.** Un modèle sans outil rend une liste d'opérations.
3. **Vérifier par du code.** Une opération est écartée si sa source n'existe pas, si elle contient un nombre, une unité, une date, une version ou une adresse absents des sources, ou si elle touche un fait de la personne. « Lundi prochain » se compte depuis le jour de l'échange, « dix-sept » vaut 17.
4. **Appliquer** en une seule transaction.
5. **Rendre compte.** La page montre chaque opération, celles qui ont été écartées et le coût. Un bouton annule tout le passage.

Ce qui protège la mémoire dans la durée :

- La semaine et le mois repartent des **faits**, jamais d'un résumé précédent.
- Un texte venu de l'extérieur est relu dans un **appel à part**, qui ne voit pas le reste de la mémoire. Il avance de son côté : mille alertes ne retardent pas ce que la personne a dit.
- Un échange que le modèle ne sait pas lire est isolé, puis réessayé seul. Après trois nuits, il est laissé et la personne est prévenue. Un fait illisible est isolé de la même façon. Les passages suivants s'en passent, jusqu'à ce qu'il soit corrigé ou que le modèle change.
- La nuit ne refait pas un passage annulé. Si la personne le relance avant qu'un autre passage ait gardé quelque chose, tout ce qu'il avait lu redevient à lire, même si cette relance s'arrête en route.
- Un souvenir oublié dans la journée ne revient pas la nuit, sauf si la personne le redemande ensuite.
- Une question témoin distingue ce texte refusé d'un modèle en panne. En cas de panne, rien n'est laissé : la nuit garde ce qui est déjà lu et la suivante reprend juste après.
- Le bot note avant de répondre quand on lui demande de retenir quelque chose, et le passage de nuit rattrape ce qu'il a manqué. Un mot de passe, une clé ou un code d'accès n'est jamais gardé : le bot le dit.
- Un passage ne retire jamais plus d'un cinquième des faits (ou dix, si la mémoire est petite).
- Un fait modifié pendant l'appel du modèle n'est pas écrasé.
- Un passage coupé est annulé au démarrage suivant.
- Une page dont un fait a changé perd la ligne qui le citait, sans attendre la semaine suivante.

L'heure se règle, 3 h par défaut. Si l'ordinateur dormait, le passage a lieu au retour. Il attend la fin du tour en cours.

## Entrées

| Type | Exemple | Effet |
| --- | --- | --- |
| Cron | `0 9 * * 1-5` | Un tour à chaque occurrence |
| Date | Le 5 janvier à 14 h | Un tour, une fois |
| Hook | Un autre logiciel envoie un texte | Un tour, avec la consigne écrite d’avance et le texte reçu |

Les échéances que le bot se donne avec `schedule` apparaissent dans la même liste. La personne peut les supprimer. Le bot ne peut pas supprimer celles de la personne.

Les occurrences manquées arrivent en un seul réveil. Un bot arrêté ne se réveille pas : ce qui attend lui est remis quand on le relance.

### Appeler un hook

La page donne une adresse et un secret, montré une seule fois.

```bash
curl -X POST http://127.0.0.1:PORT/hooks/ID -H "Authorization: Bearer SECRET" -H "Idempotency-Key: build-42" -d "Le build 42 a échoué"
```

- Le port n'écoute que sur cet ordinateur, et seulement tant qu'un hook existe. Il reste le même d'un démarrage à l'autre. S'il est pris par un autre logiciel, ou perdu, l'adresse change et une notification le dit.
- Une réponse `202` veut dire que le texte est enregistré. Le même `Idempotency-Key` n'ouvre pas un second tour.
- Limites : 256 Kio par appel, dont le bot reçoit les 8 000 premiers caractères environ, 60 appels acceptés par minute et par hook, 50 textes en attente par bot.
- `503` : rien n'est enregistré, l'appelant peut réessayer.
- Une page web ne peut pas appeler un hook. Seule une empreinte du secret est gardée.
- Un service en ligne, comme GitHub, ne peut pas joindre cette adresse sans un tunnel.

## Envois

```python
await outbox.send("Le rapport est prêt")
m = await outbox.send("Version 2 publiée", to="Équipe")
```

Sans destination, le message arrive dans les notifications d'Octave. Avec une messagerie reliée, le message va directement au titulaire. Avec un webhook, Octave envoie un `POST` JSON à l'adresse réglée. Le texte y est deux fois, sous `text` et `content`, les noms attendus par les webhooks courants. `id` et `bot` l'accompagnent. Le bot connaît le nom du canal, pas son adresse.

Par défaut, **chaque envoi vers un webhook attend un accord**. Un réglage permet de les laisser partir seuls. Un envoi coupé en route devient `unknown` : Octave ne sait pas s'il est arrivé et ne le renvoie pas. Un envoi que l'arrêt d'Octave coupe avant son départ repart au démarrage suivant. Le bot apprend le sort de ses messages au tour suivant.

### Envoyer des documents au titulaire

```python
print(await outbox.capabilities())  # noms configurés, plafonds, droits éventuels
m = await outbox.send("Voici les documents", to="Telegram", files=["rapport.pdf", "donnees.csv"])
print(await outbox.status(m.id))
# Autre exemple : un fichier, sans légende
m = await outbox.send(to="Discord", files=["export/résumé.zip"])
```

`files` est toujours une liste, dans l’ordre voulu. Donner le nom exact d’une messagerie reliée (`await outbox.channels()`). Aucun envoi de fichier vers `gui`, un webhook ou Gmail : les webhooks ne reçoivent que du texte et l’intégration Gmail ne permet pas d’envoyer. Aucun droit n’est ajouté automatiquement. Comme un texte destiné au titulaire, le lot n’attend pas d’accord supplémentaire. Un événement externe, notamment une mention publique, un transfert identifié ou un hook, ne peut pas le déclencher. Un changement d’association invalide la destination. Dans le même DM, le fil de la demande est conservé. La réponse finale du bot reste automatique et distincte : ne pas y répéter la légende.

| Messagerie | Transport sortant |
| --- | --- |
| Telegram | [`sendDocument`](https://core.telegram.org/bots/api#senddocument) ou [`sendMediaGroup`](https://core.telegram.org/bots/api#sendmediagroup) de documents, légende en texte brut sur le premier. |
| Discord | [Un message multipart](https://docs.discord.com/developers/reference#uploading-files) dans le DM vérifié, pièces jointes indexées, mentions désactivées. Les règles Discord peuvent bloquer les pièces ou modifier leur nom. |
| Slack | Droit bot **`files:write`** facultatif, réinstallation après accord. [Dépôt privé](https://docs.slack.dev/reference/methods/files.getUploadURLExternal/) de chaque fichier puis [un partage](https://docs.slack.dev/reference/methods/files.completeUploadExternal/) dans le DM ou son fil. Hôte de dépôt pris en charge : `files.slack.com` uniquement. |
| WhatsApp (experimental) | Baileys : un document par message, dans l’ordre, légende sur le premier. Client non officiel, sans garantie contre la suspension du compte. |

**Limites d’Octave**, même si le fournisseur accepte plus : 1 à 5 fichiers ordinaires non vides, 5 Mio par fichier **et par lot**, nom de 180 octets UTF-8 maximum, légende facultative de 1 024 unités UTF-16 maximum. Le lot entier est vérifié avant la mise en file. Pas de conversion : tout format binaire, type déduit de l’extension ou `application/octet-stream`. Les politiques de taille, de format et de partage du fournisseur restent applicables. Pas de lecture des pièces entrantes.

Utiliser des chemins relatifs au dossier de lancement du bot, sans `..`, liens, fichiers cachés ni identifiants. Seul le noyau Python les ouvre, avec ses droits existants. Ne jamais joindre de secrets : le filtre reconnaît des formes usuelles mais n’analyse pas les archives ni tous les encodages. Le service ne reçoit pas de chemin. La file SQLite privée du bot conserve les octets lus au moment de la demande (50 pièces et 20 Mio en attente au maximum), puis les supprime à l’issue de l’envoi ou à la révocation. Les métadonnées et la légende restent dans l’activité, pas le contenu. Ce nettoyage logique n’efface pas les sauvegardes, le journal SQLite en cours ni les copies du fournisseur. Baileys peut utiliser un temporaire chiffré pendant le transfert.

`waiting` ou `sending` n’est pas une confirmation. `sent` signifie que le transport a accepté l’envoi, pas que la personne l’a lu. `files` donne les noms, tailles et types ; `sent_files` compte les pièces confirmées. Une reprise certaine saute les pièces déjà confirmées. Devant `failed` après un envoi partiel, vérifier cette liste ; devant `unknown` (réponse perdue, interruption), vérifier la conversation avant toute nouvelle demande. Ne pas renvoyer tout le lot. Les essais hors ligne inspectent les requêtes de Telegram, Discord et Slack et les appels à une doublure Baileys ; ils ne prouvent pas la réception sur un compte réel.

## Objectifs

Un objectif a un critère de réussite, un rythme de revue et un nombre de tours permis entre deux revues.

1. Le bot propose un objectif, ou la personne le définit. Rien ne démarre sans son accord. Dès qu'il est donné, le bot se met au travail.
2. À la date d'une étape, il se réveille, avance, note une preuve et fixe la suite.
3. À chaque revue, il fait le point. **Après trois revues sans preuve nouvelle**, il s'arrête et demande quoi faire. Seule la personne le relance.
4. Il annonce la fin avec une preuve. La personne confirme.

Il ne peut modifier ni le but, ni le critère, ni les limites.

Un objectif proposé ou annoncé fini, un souvenir proposé comme essentiel et un message à envoyer le disent quand le tour a lu un texte extérieur : dans la notification comme dans la page. L'accord de la personne les fait siens. La prochaine étape et le journal d'un objectif le disent aussi ; tant que la personne n'a pas modifié ou repris l'objectif, les étapes qui en découlent gardent cette origine.

## Sessions

Un bot coordonne. Il fait lui-même ce qui est court. Pour un travail long, ou qui change un projet, il ouvre une session d'Octave et termine son tour : la personne peut continuer à lui parler. Un worker, lui, garde le tour du bot ouvert jusqu'à sa fin. Le bot ne s'en sert que pour une vérification courte.

```python
s = await sessions.start("Mission complète", folder="~/projets/boutique", title="Corriger le test")
await sessions.send(s.id, "SQLite")   # répond, corrige ou continue
r = await sessions.get(s.id)          # r.status, r.questions, r.reply, r.problem
await sessions.stop(s.id)
```

La session ne voit ni la conversation du bot, ni sa mémoire. Tout doit être dans la mission. C'est une session ordinaire du projet : elle apparaît dans la barre latérale avec « Started by » et le nom du bot. La personne peut l'ouvrir, y écrire et l'arrêter.

| Ce qui arrive | Ce que fait le service |
| --- | --- |
| Elle finit son tour | Réveille le bot avec le début de la réponse. `sessions.get` donne la suite. |
| Elle pose une question | Réveille le bot avec la question. Il y répond, ou la pose à la personne. |
| Le travail venait d'une messagerie | La réponse du bot à ces réveils y repart |
| Son moteur tombe ou le modèle refuse | Réveille le bot avec la raison, et lui dit si son dernier message n'est peut-être pas arrivé. Rien ne repart seul. |
| La personne l'arrête, l'interrompt ou la ferme | Réveille le bot, avec la consigne de ne pas la relancer sans demande. |
| Le bot l'arrête | Aucun réveil : il le sait déjà. |

`sessions.send` sur une session finie ou arrêtée rouvre sa conversation, même des jours plus tard. Le service choisit d'après ce qui est enregistré sur le disque : la suite la plus récente, y compris celle de la personne, sinon la conversation d'avant. Un tour manqué garde sa conversation, donc rien n'y est redit. Un moteur qui n'a rien enregistré n'a rien fait : ce que le bot y avait écrit, mission comprise, précède alors le nouveau message.

Une réponse qui arrive après la question part comme un message. Si la connexion au moteur est coupée à l'instant d'un envoi, la demande repart avec le même identifiant, et le moteur reconnaît celle qu'il a déjà reçue.

- **Dossier.** Celui du projet du bot, sinon le bot doit le donner. Son dossier privé disparaît avec lui : il ne sert que s'il écrit `folder="."`.
- **Nombre.** Trois sessions ouvertes à la fois par bot. La personne règle de 0 à 8. À 0, le bot n'a plus la fonction ni la consigne. S'il reste une session au travail, il garde de quoi lui répondre et l'arrêter, sans pouvoir en ouvrir. Passer à 0 ou en revenir relance son moteur, à la fin de son tour. Chaque moteur ouvert compte aussi dans la limite du service, partagée avec les sessions de la personne.
- **Fermeture.** Le moteur se ferme à la fin du tour, pour rendre la mémoire. Si la personne a ouvert la session dans une fenêtre, il reste.
- **Origine.** Une session demandée ou corrigée pendant un tour venu de l'extérieur le dit dans la page. Le bot reçoit alors sa réponse comme un texte extérieur.
- **Modèle.** Celui des réglages d'Octave, sauf si le bot en choisit un.
- **Secrets.** Un texte ou un titre qui contient un secret connu d'Octave est refusé avant d'être enregistré.
- **Longueur.** 32 000 caractères pour une mission ou un message, environ 4 000 pour une réponse à une question.

La consigne de coordinateur est dans `src/agent-instructions.ts` (`COORDINATOR_INSTRUCTIONS`). Elle remplace la consigne générale tant que le réglage n'est pas à 0.

## Où sont les données

```text
<réglages d'Octave>/bots/
  gateway.json    port des hooks
  <id>/bot.db     mémoire, objectifs, échanges, sessions lancées, envois
  <id>/sessions/  conversations du bot
  <id>/home/      dossier de travail, si aucun autre n'est choisi
```

Les conversations d'un bot n'apparaissent pas dans les sessions du projet où il travaille. Un simple `octave --resume` reprend donc celle de la personne. `octave --resume ID` rejoint le bot.

Les sessions qu'un bot lance ne sont pas ses conversations : elles sont rangées avec celles de la personne, dans leur projet.

Supprimer un bot efface son dossier, conversations comprises. Le projet dans lequel il travaillait n'est pas touché, et les sessions qu'il a lancées restent. `bot.db` contient le début des échanges, les missions et les réponses des sessions, les adresses des canaux et les jetons des messageries : c'est un fichier privé.

Si `bot.db` ne se lit plus, le bot reste dans la liste, sans gêner les autres. La page propose de réessayer, par exemple après une restauration, ou de le supprimer.

Effacer un souvenir retire aussi les souvenirs qu'il réunissait, les échanges dont ils viennent et leur trace dans les passages.

Une page parle au service par `POST /api/bots`, avec le même droit que pour ouvrir une session. Un terminal envoie les mêmes demandes à `POST /bots`, avec le jeton du service. Aucun des deux n'ouvre la base.

## Pannes

| Panne | Ce qui se passe |
| --- | --- |
| Le moteur ou son Python meurt | Le service relance le bot après 5 s, 30 s, puis 2 min, avec sa conversation. Ensuite, il demande à la personne. |
| Un tour réveillé par un événement est coupé | L'événement est marqué en échec et signalé. Il ne repart pas seul : une partie du travail est peut-être faite. |
| Le service meurt | Les bots reviennent à son prochain départ. Les textes de hook acceptés sont sur le disque. Une session lancée par un bot et coupée en plein tour ne repart pas seule : le bot l'apprend et décide. |
| La conversation ne se relit plus | Une nouvelle commence. La mémoire, les objectifs et les échéances restent. |

## Modèle et clés

Le bot tourne dans le service, qui ne reçoit pas les variables du terminal. Il utilise les connexions faites dans Octave et le fichier `.env.local` d'Octave. La consolidation prend le modèle du bot, sauf si un autre est choisi. Un texte illisible coûte quelques appels de plus, le temps de l'isoler.

**Chaque réveil, chaque passage et chaque session est payant.** Un cron toutes les cinq minutes fait 288 tours par jour.

## Limites

- **L'ordinateur doit être allumé et le service lancé.** Après un redémarrage du Mac, les bots reviennent quand Octave s'ouvre, ou à l'ouverture de session si [cette option](app-bureau.md#démarrer-à-louverture-de-session) est active. Sur un serveur Linux, [`octave service enable`](serveur.md#démarrer-avec-le-serveur) les fait revenir avec la machine.
- **Un bot a les droits de la personne.** Les règles de confiance évitent les erreurs. Elles n'arrêtent pas un agent détourné, qui peut lire les fichiers du compte, `bot.db` compris.
- **La provenance s'arrête au tour.** Le code sait qui a ouvert le tour, pas ce que le bot y a lu. Une page web lue pendant un tour ordinaire donne un fait `agent`.
- **La qualité des souvenirs est à peine mesurée.** Une seule histoire simulée d'un mois a été relue par de vrais modèles ([résultat](research/2026-12-29-agent-persistant.md#essai-dun-mois-simulé)). Les tests automatiques prouvent les règles, pas le jugement du modèle.
- Une revue relit 7 200 faits au plus.
- Un bot ouvert occupe environ 250 Mo de mémoire vive, Python compris.
- Les messageries ne relisent pas toutes l’historique après une interruption. Voir les [limites de chaque fournisseur](#intégrations-par-bot).
- Rien n'efface l'historique ancien : échanges, événements, notifications et passages. Un bot très sollicité ajoute environ 1 Mo par jour.
- Huit bots au plus, chacun avec son nom.

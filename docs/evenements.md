# Échéances et événements

Un agent peut programmer son propre réveil. À la date prévue, le moteur ouvre un tour sans message de la personne. Un autre programme peut aussi déposer un événement sur le disque. Échéances et événements en attente survivent à la fin du tour, à l’arrêt du moteur et à la reprise de la session.

## Programmer un réveil

Le principal d’une session enregistrée dispose de `schedule` dans son Python.

```python
id = await schedule.at("2026-12-24T09:00", tz="Europe/Paris", message="Vérifier que la livraison est arrivée")
await schedule.cron("0 9 * * 1-5", tz="Europe/Paris", message="Lire les nouvelles issues et préparer un résumé")
for row in await schedule.list():
    print(row.id, row.next, row.message)
await schedule.cancel(id)
```

`cron` prend cinq champs : minute, heure, jour, mois, jour de la semaine. Le fuseau est obligatoire, sauf pour une date qui porte déjà son décalage. Un message a au plus 4 096 caractères et une lignée au plus 64 échéances. Évitez les secrets dans les messages : le code des cellules peut apparaître dans les journaux.

Deux options règlent ce qui se passe quand l’heure arrive.

| Option | Valeur | Effet |
| --- | --- | --- |
| `if_active`, pendant un tour | `hold` (défaut) | attend la fin du tour, puis suit `if_idle` |
| | `deliver` | remis à ce tour, à l’appel suivant du modèle |
| | `discard` | abandonné |
| `if_idle`, entre deux tours | `wake` (défaut) | ouvre un tour |
| | `hold` | attend le prochain tour, qui le reçoit à son premier appel |

Une exception : si le fournisseur refuse une demande à laquelle un événement était joint, par exemple parce que le contexte déborde, cet événement n’est plus joint à aucun tour jusqu’à la relance du moteur. Il ouvre ensuite le sien, même avec `if_idle="hold"`. Une panne reconnue (réseau, serveur, débit, quota, accès) ne compte pas comme un refus. Une erreur que le moteur ne sait pas classer compte comme un refus. L’événement ouvre alors ses propres tours, au plus un par heure après les premiers essais, tant que l’erreur dure.

Les workers, les branches et les sessions sans enregistrement n’ont pas `schedule`. Dans l’interface du terminal lancée avec `--chat`, qui n’a pas de moteur, une échéance existante attend et une création est refusée.

## Ce qui est garanti

- **Une seule réponse par événement qui ouvre un tour.** Dès que le modèle commence à répondre, l’événement a eu son tour et n’en ouvre plus d’autre, même si la suite échoue. Un événement remis à un tour en cours compte comme lu quand l’appel qui le portait aboutit. Si cette réponse est coupée, il est remis de nouveau. Chaque essai porte un identifiant tiré de celui de l’événement et de son rang. Le registre des demandes ne l’admet qu’une fois, même après une coupure ou une reprise.
- **Pas de réveil perdu sur une panne.** Si le tour échoue avant toute réponse (aucun texte, aucun appel d’outil), l’événement revient en attente et ouvre un autre tour après un délai. Une réflexion interrompue ne compte pas comme une réponse. Une réponse achevée compte toujours, même coupée par la limite de taille avant son premier mot : la relancer coûterait autant pour le même résultat. L’essai suivant n’est admis que si le registre prouve sur disque que le précédent n’a rien donné. Il en va de même si le moteur est fermé normalement pendant cet appel : l’événement repart à sa prochaine ouverture.
- **Pas de reprise à l’aveugle.** Un tour coupé par l’arrêt brutal du moteur n’est pas relancé, même avant la première réponse : la reprise signale une issue inconnue, à vérifier avant de recommencer, et rappelle les événements déjà remis à ce tour. Un tour arrêté par la personne n’est pas relancé non plus.
- **Un seul événement pour les occurrences manquées.** Après une veille, un arrêt ou un saut d’horloge, le texte donne leur nombre et leurs dates. Le compte s’arrête à 1 000.
- **Heure d’été.** Pour un cron, une heure qui n’existe pas passe à la fin du saut : 2 h 30 devient 3 h. Pour une date unique, elle avance de la durée du saut : 2 h 30 devient 3 h 30. Une heure qui existe deux fois compte une fois. Un cron à intervalle, comme `*/30 * * * *`, suit le temps réel.
- **Pas d’essai en boucle.** Sans accès au modèle, rien n’est consommé. Si un tour est refusé ou échoue, tous les réveils attendent une minute, puis le double à chaque nouvel échec, jusqu’à une heure. Un tour réussi remet ce délai commun à zéro. Un événement resté sans réponse a aussi son propre délai, qui suit la même progression. S’il échoue encore, seul ce délai s’allonge : les autres n’attendent qu’une minute et passent avant lui. Jusqu’à la relance du moteur, il n’est plus remis à un autre tour, même avec `if_active="deliver"`. Un événement que le fournisseur refuse toujours ne bloque donc pas la file, et fait échouer au plus un message de la personne par ouverture du moteur. Le nombre d’essais n’est pas limité. Pour y mettre fin, annulez l’échéance. L’événement d’un autre programme n’a pas encore de commande d’annulation.
- **Une pause après une interruption.** Quand la personne arrête un tour, aucun événement n’ouvre de tour pendant une minute. Elle a le temps d’écrire, et la réponse à son message ne raccourcit pas la pause. Les événements en attente le restent. Ceux que ce tour avait déjà reçus sont rappelés au modèle au tour suivant. Un message que la personne envoie depuis une [messagerie](bots.md#écrire-au-bot-depuis-telegram) reliée à son bot n’attend pas.

Chaque essai est un vrai tour : le journal et les pages en montrent un par essai, avec son échec. Dans la conversation envoyée au modèle, la demande d’un essai sans réponse est retirée, elle n’y figure donc qu’une fois. Un moteur arrêté ne se réveille pas seul : il traite ce qui l’attend à sa prochaine ouverture.

## Contrat de fichiers

Les fichiers sont dans le dossier de la **première session de la lignée**, à côté de `requests/`. Pour le trouver, suivez `resumedFrom` de `session.json` en `session.json` (`lineageRoot` dans `src/execution-store.ts`).

```text
<première session>/
  requests/          registre des demandes, avec owner.json (moteur propriétaire)
  schedules.json     échéances
  inbox/
    <sha256(id)>.json   événement en attente, ou dont le tour n’a encore aucune réponse
    done/               événements traités, gardés pour reconnaître un second dépôt
    rejected/           fichiers hors contrat, écartés sans être lus de nouveau
```

Les dossiers sont en `0700`, les fichiers en `0600`. Ils appartiennent au compte courant, sans lien symbolique. Un fichier trop ouvert est refusé.

**`inbox/<sha256(id)>.json`**

```json
{"schemaVersion":1,"id":"slack:C042/1766563200.1","source":"slack","at":"2026-12-24T08:00:00.000Z","text":"…","ifActive":"hold","ifIdle":"wake"}
```

| Champ | Règle |
| --- | --- |
| `id` | 1 à 512 caractères, stable, choisi par la source. Il décide de l’unicité |
| `source` | lettres, chiffres, `.`, `_`, `-`, 64 au plus. `schedule` est réservé au moteur. `channel.` précède les [messageries d’un bot](bots.md#écrire-au-bot-depuis-telegram) : sans ligne correspondante dans la base du bot, un tel événement reste un texte extérieur |
| `at` | date du fait, en ISO 8601. Elle classe les événements, elle ne les retarde pas |
| `text` | 1 à 8 192 caractères, 32 768 pour une source `channel.` |
| `ifActive`, `ifIdle` | `deliver`, `hold` ou `discard` ; `wake` ou `hold` |

Tout programme du même compte peut déposer. Il écrit un fichier temporaire `*.tmp` dans `inbox/`, puis crée le nom définitif sans jamais remplacer un fichier existant (un lien dur, comme `depositEvent` dans `src/event-inbox.ts`). Déposer deux fois le même `id` est sans effet. **Seul le moteur propriétaire de la lignée lit, déplace ou supprime ces fichiers.** Le modèle est prévenu que le texte d’une autre source que `schedule` est une donnée externe.

**`schedules.json`**

```json
{"schemaVersion":1,"schedules":[{"id":"<uuid>","text":"…","cron":"0 9 * * 1-5","tz":"Europe/Paris","next":"2026-12-24T08:00:00.000Z","ifActive":"hold","ifIdle":"wake","createdAt":"…"}]}
```

Une échéance unique porte `at` à la place de `cron` et `tz`. `next` est la prochaine occurrence, en UTC. Une fois passée, elle attend d’être traitée. Son événement a pour identifiant `<id>:<next>`. Seul le moteur propriétaire écrit ce fichier. S’il est illisible, il n’est jamais remplacé et `schedule` l’indique.

Sur un serveur, `octave service enable` [rouvre au démarrage](serveur.md#démarrer-avec-le-serveur) les sessions qui étaient ouvertes, donc leurs échéances. Une session fermée ne se réveille pas.

Un service qui veut savoir quand relancer un moteur lit donc le plus petit `next` des échéances en `ifIdle: "wake"` et cherche un fichier `inbox/*.json` avec la même règle.

## Voir et annuler

Le protocole du moteur offre [`schedules` et `schedule_cancel`](protocole-moteur.md#échéances-et-événements-extension-additive). Les textes sont masqués, puis coupés à 1 000 caractères, avant de sortir. Le [journal](session-logs.md) garde l’identifiant et la source de l’événement qui a ouvert un tour, jamais son texte. L’identifiant y est masqué et coupé à 64 caractères : il ne sert pas à retrouver un événement. Le journal ne note pas encore les événements remis ou abandonnés pendant un tour, les échéances créées ou annulées, ni une boîte illisible ou un fichier rejeté.

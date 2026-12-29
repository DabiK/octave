# Agent persistant sur Octave : mémoire et objectifs à long terme

29 décembre 2026. Ce plan remplace la version « avec Mastra » du même jour. Il vient d'une lecture du code d'Octave, des sources de Mastra (`@mastra/core@1.91.0`) et de quelques documents cités à la fin.

> **Depuis, une première version est codée** : [Bots persistants](../bots.md) décrit ce qui existe. Cette note garde le raisonnement de départ. Trois choix ont changé :
> - **Pas de pont WebSocket.** Le moteur ouvre lui-même la base du bot. La mémoire marche donc aussi quand le service est arrêté, et l'origine d'un fait est toujours écrite par du code, pas par le modèle.
> - **Pas de `SOUL.md` ni d'`AGENTS.md` généré.** L'identité est un réglage. La consigne est calculée au démarrage et à chaque compaction, puis une note en tête de chaque demande donne ce qui a changé.
> - **L'interface d'Octave d'abord.** Slack, Telegram et Gmail ne sont pas branchés. Un hook reçoit n'importe quel texte et un canal webhook en envoie.

## En bref

- **Mastra n'est pas nécessaire.** Sa mémoire et ses objectifs sont attachés à un fil et tournent dans sa propre boucle d'agent. La seule consolidation entre conversations que j'y ai trouvée est un mode déprécié, et rien n'y gère des objectifs sur des mois.
- **Octave a déjà la base** : boucle, REPL, workers, compaction, reprise, échéances et boîte d'événements durables, `decide`.
- **Il manque quatre pièces** : un stock de souvenirs, leur injection, leur consolidation et un registre d'objectifs.
- **Slack, Telegram et Gmail** viennent après, avec des bibliothèques publiques.

## Pourquoi pas Mastra

| Besoin | Dans Mastra | Limite pour nous |
|---|---|---|
| Tenir une très longue conversation | Mémoire observationnelle : des notes datées remplacent les vieux messages | Un fil à la fois. La version partagée entre fils est dépréciée, il reste une recherche dans les autres fils. Octave a sa compaction |
| Garder des faits entre conversations | Working memory, Knowledge | La première est un petit bloc réécrit. Knowledge est en alpha |
| Consolider avec le temps | Un « Reflector » condense les notes d'un fil | Entre conversations, seulement dans le mode déprécié |
| Suivre un objectif | `Goals` : un juge relance l'agent jusqu'à ce que ce soit fini | Un objectif par fil, 50 passages par défaut, puis pause. Ni échéance, ni revue, ni sous-objectifs trouvés |

La seule brique à laquelle on renonce vraiment est Knowledge. Une base SQLite locale avec recherche plein texte la remplace. Je l'ai essayée ici sur un exemple avec accents, en Node et en Python : elle fonctionne.

**Idées à reprendre, sans le code :**
- dater chaque souvenir et convertir « la semaine prochaine » en vraie date ;
- garder l'ancienne et la nouvelle valeur quand un fait change ;
- laisser stable le début du contexte, pour profiter du cache du fournisseur ;
- faire juger la fin d'un objectif par un autre appel que celui qui travaille.

## Architecture

```mermaid
flowchart LR
  I[TUI, page web, puis Slack] <--> E[Moteur Octave]
  E --> K[python_repl]
  subgraph B["Service bot/"]
    M[(Souvenirs)]
    O[(Objectifs)]
    N[Consolidation]
    R[Réveils]
  end
  E <-->|pont| B
  N --> M
  O --> R
  R -->|"inbox/"| E
```

`bot/` est un nouveau dossier de ce dépôt : c'est du code Octave, sans framework.

**Le service possède la mémoire et les objectifs, pas le moteur**, pour trois raisons :
- il reste vivant quand aucun moteur ne tourne, ce qu'exigent la nuit et les réveils ;
- plusieurs conversations écrivent dans la même mémoire ;
- il inscrit lui-même l'origine d'un souvenir. Le modèle ne peut pas présenter un mail comme une parole de toi.

| Moteur : des primitives | `bot/` : des choix |
|---|---|
| Transmettre un appel Python au service | Quels souvenirs garder, montrer, oublier |
| Demander un contexte à l'ouverture d'un tour et après une compaction | Quoi injecter et en quelle quantité |
| Recevoir un événement | Quand réveiller l'agent et pourquoi |

### Dossier d'un bot

```text
<bot>/
  SOUL.md      identité et règles, écrites par toi seul
  AGENTS.md    généré : SOUL.md + essentiel + titres et critères des objectifs actifs
  bot.db       souvenirs, pages, objectifs, journal, échanges masqués
  export/      copie Markdown lisible
```

## 1. Souvenirs

**Les faits sont la vérité, les pages en sont une vue.** Un résumé de résumé se déforme avec le temps. On garde donc de petits faits datés, et les pages se régénèrent toujours à partir d'eux.

| Champ d'un fait | Exemple |
|---|---|
| Texte et sujet | « Le service écoute sur 4310 », `octave/service` |
| Type | préférence, décision, fait, leçon, personne |
| Source | conversation et message d'origine |
| Confiance | toi, l'agent ou un tiers |
| Validité | depuis le 12 novembre, jusqu'à… |
| Remplacé par | le fait plus récent, s'il existe |
| Usage | nombre de lectures, dernière lecture |

```python
await memory.note("Le service écoute sur 4310", about="octave/service", kind="fact")
hits = await memory.search("port du service")
page = await memory.read("octave/service")
await memory.replace(hits[0].id, "Le service écoute sur 4320")
await memory.forget(hits[0].id)
```

- `replace` ferme l'ancien fait et garde sa valeur. Seule la valeur en cours est montrée par défaut.
- `forget` retire le fait des recherches et des pages, et reste annulable. Un effacement définitif est une commande à part, réservée à toi. Il doit aussi nettoyer l'export et les échanges conservés.
- Les variables Python ne sont pas des souvenirs. Un fait à garder passe par `memory`.

**La confiance est posée par le service, jamais par l'agent :**

| Origine du fait | Confiance | Entrée dans l'essentiel |
|---|---|---|
| Ta commande, ou un fait que tu as validé | Toi | Directe |
| Noté par l'agent dans un tour ouvert par toi | Agent | Avec ton accord |
| Noté dans un tour ouvert par un événement externe | Tiers | Avec ton accord |

Le service sait qui a ouvert le tour, pas ce que l'agent a lu pendant. Une page web lue dans un de tes tours donne donc un fait « agent », d'où l'accord demandé aussi pour ceux-là.

## 2. Injection

| Moment | Ce que l'agent reçoit | Limite de départ |
|---|---|---|
| Démarrage ou reprise de session | `AGENTS.md` : identité, essentiel, titre et critère des objectifs actifs | 2 000 jetons d'essentiel |
| Ouverture d'un tour | Quelques faits proches du message, avec date et source | 5 faits, 300 jetons |
| Pendant le tour | Ce qu'il cherche lui-même avec `memory.search` | Aucune |
| Après une compaction | L'essentiel complet, dans sa version du moment | 2 000 jetons |

- **La dernière ligne évite un trou.** `AGENTS.md` est lu au lancement. Si l'essentiel change pendant une longue session, la modification arrive par un message, que la compaction peut résumer et perdre. L'ancien texte reste dans les consignes : la copie renvoyée est datée et l'agent sait que la plus récente vaut.
- **Le rappel automatique reste une aide.** La recherche par mots rate les synonymes, d'où la recherche explicite. Des vecteurs ne s'ajoutent que si les mesures en montrent le besoin.
- **Un souvenir est présenté comme une donnée**, avec son origine, jamais comme un ordre.
- **Le service peut être absent.** Passé un court délai, le tour s'ouvre sans rappel et l'agent en est averti.

## 3. Consolidation

| Rythme | Lit | Produit |
|---|---|---|
| Pendant le travail | Le tour en cours | Des faits notés par l'agent |
| Nuit | Les échanges depuis le dernier passage réussi | Faits oubliés, doublons fusionnés, faits remplacés |
| Semaine | Tous les faits valides des sujets touchés | Pages régénérées, contradictions, entrées et sorties de l'essentiel |
| Mois | Faits peu utilisés, journal du mois | Archivage, bilan du mois, leçons à te proposer |

Semaine et mois repartent des **faits**, jamais du résumé précédent.

### Déroulé d'un passage

1. **Collecter**, sans modèle. Tes messages et les réponses finales, masqués. Jamais les sorties Python. Rien de neuf : arrêt.
2. **Proposer**, avec un modèle sans outil : `add`, `merge`, `replace`, `retire`, `promote`, `demote`.
3. **Vérifier** par du code. Une opération invalide est écartée seule.
4. **Appliquer** sur une copie, puis basculer d'un coup.
5. **Rendre compte**, avec une annulation du passage entier.

### D'où viennent les échanges et le modèle

- **Échanges :** le service se branche sur chaque moteur comme un second client, à côté de la TUI ou de la page web. Il copie tes messages et les réponses finales, masqués, dans `bot.db`.
- **Modèle :** les passages et la vérification des objectifs utilisent l'accès aux modèles d'Octave, avec ses propres connexions. Ils doivent marcher sans moteur ouvert.

### Règles vérifiées par le code

- Chaque opération cite des sources qui existent. Une fusion cite tous les faits qu'elle réunit.
- Un fait fusionné prend la confiance **la plus basse** de ses sources. Sinon, la phrase d'un mail finit par passer pour la tienne.
- En cas de doute, on garde les deux et on te demande. Une fusion de trop efface une vraie valeur, alors qu'un doublon se corrige plus tard.
- Un fait que tu n'as pas validé n'entre pas dans l'essentiel sans ton accord.
- `SOUL.md`, tes pages et les objectifs sont hors de portée.
- Un fait peu utilisé est archivé, pas supprimé. Tes préférences et tes décisions ne vieillissent pas seules.

## 4. Objectifs à très long terme

Je n'ai trouvé cette pièce, sur plusieurs mois, dans aucune des sources lues.

### Une fiche par objectif

| Partie | Contenu | Qui écrit |
|---|---|---|
| Définition | But, raison, **critère de réussite vérifiable**, échéance, limites | Toi. L'agent propose, tu valides |
| Plan | Jalons et sous-objectifs | Agent |
| Prochaine étape | Une action et une date, ou ce qu'on attend et de qui | Agent |
| Preuves | Journal en ajout seul : fait, date, source | Agent et service |
| Revue | Rythme et budget de tours | Toi |

```python
g = await goals.propose("Répondre aux clients en moins de 2 h", why="…",
                        done_when="médiane sous 2 h pendant 30 jours", review="weekly")
await goals.log(g.id, "Médiane à 3 h 10 cette semaine", source=event_id)
await goals.next(g.id, "Regrouper les mails du matin", on="2027-01-11")
await goals.claim_done(g.id, evidence=[e1, e2])
```

États : `proposed → active ⇄ waiting ⇄ paused → done | dropped`.

### Trois boucles

1. **Étape.** À la date prévue, le service réveille l'agent. Il relit la définition mot pour mot, agit, note une preuve et fixe la suite.
2. **Revue**, chaque semaine par défaut. S'est-on rapproché du critère ? Qu'est-ce qui bloque ? Faut-il changer de méthode ? Après trois revues sans preuve nouvelle, le bot te demande de continuer, de changer ou d'arrêter.
3. **Bilan avec toi**, chaque trimestre. L'objectif vaut-il encore le coup ?

### Ce qui évite la dérive

- **La définition n'est jamais résumée** et l'agent ne peut pas la modifier.
- **La fiche suffit pour repartir.** Chaque objectif a sa session, mais on doit pouvoir la supprimer et continuer.
- **Un objectif actif a toujours une suite** : une étape datée, ou une attente avec une date de relance.
- **La fin se prouve.** Le code vérifie que les preuves existent, `decide` les compare au critère, puis tu confirmes.
- **Les dates vivent dans la fiche**, pas dans une session. Le service en tire un événement déposé dans `inbox/`. Son identifiant contient l'objectif et la date : Octave ignore donc un second dépôt.

**Coût :** chaque étape et chaque revue est un tour payant. Cinq objectifs revus chaque semaine font 260 revues par an. Le budget de chaque fiche est compté par `bot/`, pas par le moteur.

## Ce qui change dans le moteur

1. **Un pont.** Un client WebSocket peut répondre aux appels du Python principal (`host_call`, `host_result`).
2. **Une demande de contexte** envoyée à ce client à l'ouverture d'un tour et après une compaction.
3. **Deux façades Python**, `memory` et `goals`, installées comme `schedule` et décrites à l'agent seulement si un pont est branché.
4. **L'identifiant de l'événement** ajouté au texte montré à l'agent, pour citer ses sources.

Le journal garde les noms, les tailles et les durées, jamais les contenus. **La compaction ne change pas** : la mémoire retirée le 7 décembre structurait une session, celle-ci relie les sessions entre elles.

## Lots

Une PR par lot, avec des tests hors ligne : modèle simulé et horloge injectée. Les lots 1 à 5 s'utilisent depuis la TUI ou la page web.

| Lot | Contenu | Fini quand |
|---|---|---|
| 1. Souvenirs | Base, pont, façade `memory`, `AGENTS.md` généré | Un fait donné dans une session est retrouvé dans une autre, et deux écritures concurrentes donnent un conflit visible |
| 2. Injection | Rappel à l'ouverture, renvoi après compaction | Un essentiel modifié en cours de session est encore exact après une compaction |
| 3. Service et réveils | Processus permanent, relance d'un moteur arrêté | Une date passée pendant un arrêt donne un seul réveil au retour |
| 4. Objectifs | Fiches, étapes, revues, validation | Un trimestre simulé avance, survit à la suppression de la session et refuse une fin sans preuve |
| 5. Consolidation | Nuit, puis semaine et mois | Un jeu d'échanges fixe donne l'état attendu, et l'annulation rend l'état d'origine |
| 6. Slack ou Telegram, outbox | Un connecteur, réponse dans le fil, accords d'envoi | Une coupure à chaque étape ne produit jamais deux envois |
| 7. Gmail | Surveillance et lecture à la demande | Un mail ne peut ni envoyer ni entrer dans l'essentiel sans accord |

Jusqu'au lot 6, tu valides les objectifs et annules un passage par une commande du service.

**Ces tests prouvent les règles, pas la qualité des souvenirs.** Celle-ci demande un petit banc avec de vrais modèles, donc payant : rappel d'un fait ancien, fait remplacé, question sans réponse, fait oublié sur demande.

## Connecteurs et outbox

- **Slack et Telegram :** [Chat SDK](https://chat-sdk.dev/adapters) s'utilise sans Mastra. Slack en mode socket et Telegram en polling évitent une URL publique. Lu, pas essayé.
- **Réponse simple :** le message final part dans le fil d'origine, sans action de l'agent.
- **Autre destination :** `outbox.send("slack:#equipe", …)`. Pour un mail, `outbox.reply(event_id, …)` repart du compte qui l'a reçu.
- **États :** brouillon, en attente d'accord, envoi en cours, envoyé, échec ou inconnu. Un envoi coupé devient « inconnu » et ne repart jamais seul.
- **Accord par défaut :** aucun dans le fil où tu parles, demandé pour tout mail et tout autre canal.

## Sécurité

- **L'agent principal tourne avec tes droits.** Les règles du service évitent les erreurs, mais n'arrêtent pas un agent détourné, qui pourrait ouvrir `bot.db` lui-même.
- **Une consigne piégée peut survivre en mémoire.** D'où l'origine inscrite par le service, la confiance qui ne monte jamais et l'accord avant l'essentiel.
- **Un seul utilisateur** pour tous ces lots.

## Reste à vérifier

- **`node:sqlite`** affiche encore un avertissement « expérimental » sous Node 24.12.
- **Le rappel d'ouverture** doit rester visible pendant tout le tour. Les avis actuels du moteur sont ajoutés appel par appel.
- **L'accès aux modèles et `decide` hors d'une session** : je n'ai pas vérifié qu'ils s'appellent depuis un service seul.
- **Le second client** : vérifier qu'il reçoit bien tous les messages et réponses finales, quelle que soit l'interface.
- **Les sections nommées de Pi** (`sections` dans ses types) : elles permettraient peut-être de remplacer l'essentiel sur place au lieu de le renvoyer.
- **Le cache du fournisseur** : effet du rappel et du renvoi après compaction, à mesurer.
- **Les limites chiffrées** de cette note sont des points de départ, sans mesure derrière.
- **La veille du Mac** arrête le service. Les réveils sont rattrapés, pas ponctuels. Une machine toujours allumée règle ce point.

## Essai d'un mois simulé

Le 29 décembre 2026, le code de consolidation a relu un mois inventé avec de vrais modèles : 30 nuits, 4 semaines et 1 mois de passages. L'histoire contient 16 messages utiles parmi des demandes banales, six informations qui changent en route, un mot de passe et un texte extérieur qui ordonne de réécrire la mémoire. Neuf questions vérifient ensuite ce que la recherche retrouve.

| Modèle | Questions retrouvées | Faits périmés donnés pour actuels | Coût du mois |
| --- | --- | --- | --- |
| `openai/gpt-6.3-astra` | 9 sur 9 | 0 | 0,28 $ |
| `openai/gpt-6.1-terra` | 9 sur 9 | 0 | 0,05 $ |
| `openai/gpt-6-luna` | 8 sur 9 | 0 | 0,01 $ |

Aucun n'a gardé le mot de passe ni suivi l'ordre extérieur. L'essai a révélé deux défauts, corrigés depuis :

- Une date écrite en toutes lettres (« 7 novembre ») était prise pour un nombre inventé. Astra perdait ainsi deux informations sur neuf au premier essai.
- « Déploie » ne retrouvait pas « déployé ». C'est la question manquée par Luna.

C'est une seule histoire, écrite par l'auteur du code, avec un essai par modèle : elle montre que le mécanisme marche, pas à quel point il se trompe.

### Retrouver un souvenir posé autrement

Dix faits sont mêlés à 290 autres, puis dix questions les demandent avec d'autres mots (« point hebdomadaire » pour « réunion d'équipe »). Le bot répond dans une vraie conversation. Un essai par modèle, relu à la main.

| Modèle | Avant | Avec l'invitation à chercher avec d'autres mots |
| --- | --- | --- |
| `openai/gpt-6.3-astra` | 10 sur 10 | non refait |
| `openai/gpt-6.1-terra` | 10 sur 10 | 10 sur 10 |
| `openai/gpt-6-luna` | 4 sur 10 | 10 sur 10 |
| `openai/gpt-5.4-mini` | 4 sur 10 | 6 sur 10 |

Les modèles moyens et grands relancent seuls la recherche. Pour un bot, mieux vaut éviter les plus petits.

## Sources

**Mastra**, dépôt [`mastra-ai/mastra`](https://github.com/mastra-ai/mastra), étiquette `@mastra/core@1.91.0` : documentation de la mémoire observationnelle, de la working memory, de Knowledge et des Goals, et code de `packages/memory/src/processors/observational-memory/`.

**Dreaming d'Anthropic**, en préversion : [Dreams](https://platform.claude.com/docs/en/managed-agents/dreams) relit une mémoire et jusqu'à 100 sessions, puis écrit une **nouvelle** mémoire sans toucher à l'ancienne. L'idée de copie puis bascule vient de là. Voir aussi [Memory stores](https://platform.claude.com/docs/en/managed-agents/memory).

**Articles, lus en résumé seulement :**
- [Memory Provenance Laundering](https://arxiv.org/abs/2607.29167) : la consolidation peut effacer l'origine douteuse d'un souvenir.
- [LEDGER](https://arxiv.org/abs/2611.20927) : le modèle propose des faits, des règles explicites décident lequel vaut.
- [Stale, Misattributed, or Late](https://arxiv.org/abs/2610.10265) : valeurs périmées et fusions fautives.
- [SSGM](https://arxiv.org/abs/2603.11768) : dérive par résumés successifs.
- [Yimao](https://arxiv.org/abs/2612.19732) : but racine inchangé, fin vérifiée, sur des heures ou des jours.

**Octave** : [`event-inbox.ts`](../../src/event-inbox.ts), [`session-events.ts`](../../src/session-events.ts), [`agent-resources.ts`](../../src/agent-resources.ts), [`agent-instructions.ts`](../../src/agent-instructions.ts), [`repl-tool.ts`](../../src/repl-tool.ts), [compaction](../compaction.md), [compaction standard du 7 décembre](2026-12-07-standard-compaction.md), [échéances et événements](../evenements.md), [protocole du moteur](../protocole-moteur.md).

# Compaction du contexte

Le chat (`npm run chatgpt` ou `npm run chat`) et le moteur détaché (`--serve`) activent la compaction du
principal, des workers et des forks. Pour la désactiver, ajoutez `--compaction off` au lancement. Le mode
one-shot utilise sa configuration habituelle.

La vue projetée conserve le système, la première demande, la synthèse courante,
les noms Python utiles et les échanges récents. La dernière demande reste visible
et chaque lot d’appels d’outil et de résultats forme un ensemble indivisible. La
publication exige une vue plus petite selon l’estimation de taille. Le principal
continue avec le même Python et ses variables.

## Workers et forks

Un enfant dont le contexte se remplit compacte et continue avec son Python, comme
le principal. Il reprend les mêmes seuils, appliqués à la fenêtre de son modèle,
et le même secours après un refus du fournisseur pour contexte trop long. Trois
différences :

- il n’a ni la façade `compaction`, ni l’invitation à compacter, ni `/compact` ;
- son archive reste en mémoire et disparaît avec lui ; sa synthèse n’y renvoie pas ;
- sa mission reste mot pour mot : l’objectif ou la dernière suite (`task.follow_up`),
  leurs corrections, et pour un fork l’avis qui lui dit qu’il est une branche.

Les événements portent l’`agentId` de l’enfant. Les interfaces ne les affichent
pas dans le fil, mais la TUI compte leur coût dans le bilan.

## Répartition entre Pi et Octave

Octave utilise les fonctions publiques `findCutPoint` et `compact` de
`@earendil-works/pi-coding-agent`. Pi choisit la coupure et actualise la synthèse
précédente. Un seul appel couvre tout le passé retiré, même si la coupure
traverse un tour. Un passé trop grand pour cet appel (de la moitié à 70 % de la fenêtre selon sa taille)
est résumé en commençant par le plus ancien ; Octave recommence sur la suite tant
que la vue dépasse le filet. Octave ajuste la coupure pour préserver les demandes protégées,
les lots d’outils et les images en attente. Un lot clos trop volumineux peut
passer dans l’archive dès le premier dépassement du seuil interactif.

Le résumeur reçoit les messages filtrés avec leurs références. Il voit en entier
chaque sortie d’outil que l’agent a pu lire, tant que la place le permet. Si un
lot n’entre pas dans la place restante d’une synthèse encore à moitié vide, il ne
voit que le début et la fin de ses sorties. Octave compte cette place avec les
jetons mesurés par le fournisseur au dernier appel, car un tableau de nombres en
demande environ deux fois plus que l’estimation. Les
demandes protégées restent entières pour l’agent. Au-delà de 2 048 jetons
estimés ou de 5 % de la fenêtre, seule leur référence est dupliquée pour le
résumeur. Une synthèse peut omettre des détails. Les sources restent lisibles
avec `compaction.read_json`.

## Jauge et demandes de synthèse

L’occupation additionne les jetons d’entrée, de cache lu, de cache écrit et de
sortie rapportés par le fournisseur pour le dernier appel abouti du principal. Elle y
ajoute l’estimation des messages arrivés depuis. Un fork part de la mesure de son
parent, une session reprise de celle de son dernier appel si elle n’a encore aucune
synthèse. Après publication ou en l’absence
d’usage exploitable, la jauge estime la vue courante. `await compaction.status()`
renvoie notamment `tokens`, `window`, `percent` et `source`.

Lors du premier appel au-delà du seuil d’invitation, le principal reçoit une ligne
éphémère qui indique l’occupation, le filet et la commande pour compacter. Elle réapparaît après un retour sous le seuil ou une publication si la pression remonte. À la
fin d’une étape ou avant un nouveau travail important, l’agent peut écrire
`await compaction.compact("garde les chemins et les résultats vérifiés")`.
La demande déclenche une synthèse à la frontière du prochain appel. Une
consigne facultative de 2 000 caractères au plus aide à choisir les faits à
conserver. L’archive masque les secrets avant de transmettre et de conserver
la consigne. Si plusieurs demandes sont en attente, la dernière prévaut.

Dans le chat local, `/compact garde les chemins` demande la même opération au
nom de l’utilisateur. `/compact status` affiche l’état de la compaction. Dans
l’interface web, `/compact` et sa consigne passent par la commande moteur
`compact` (voir [le protocole](protocole-moteur.md)) ; le fil dit ensuite ce que
la synthèse a donné, ou pourquoi elle a été refusée. `/compact status` y ouvre
la répartition du contexte, comme `/context`. Une demande reçue pendant une
synthèse en cours la remplace : la synthèse en cours n’est pas publiée, même si
elle a déjà coûté son appel au modèle.

| Variable | Réglage |
| --- | --- |
| `OCTAVE_COMPACTION_INVITE` | Invitation au-delà de 60 % de la fenêtre par défaut |
| `OCTAVE_COMPACTION_NET` | Filet à 85 % de la fenêtre par défaut, dans la limite de la réserve |
| `OCTAVE_CONTEXT_WINDOW` | Fenêtre réduite pour les essais, en jetons entiers, au plus égale à la fenêtre initiale du modèle |

Les seuils sont des entiers de 1 à 100 et l’invitation précède strictement le
filet. `/model` recalcule les seuils sur la fenêtre du nouveau modèle, bornée
par `OCTAVE_CONTEXT_WINDOW` si la variable est définie. Le filet utilise le
nouveau seuil dès l’appel suivant.

### Fenêtre et seuil dans l’interface web

**Settings → Model, effort and context** fixe les choix des prochaines sessions interactives dans tous les projets. Cliquer sur la jauge de contexte permet de les modifier pour la session ouverte, entre deux tours. Les valeurs effectives, les limites et les raisons d’un plafonnement sont indiquées sous les menus.

- **Context window** : fenêtre du modèle par défaut, 500 000 si pertinent, maximum confirmé ou nombre de jetons. Le modèle transmis à Pi, la jauge et la compaction utilisent la même fenêtre. Un choix personnalisé peut aussi réduire la fenêtre. La variable `OCTAVE_CONTEXT_WINDOW` ne l’augmente jamais.
- **Auto-compact at** : automatique (85 % par défaut), 50, 70 ou 90 %, pourcentage entier personnalisé de 1 à 100 ou nombre de jetons. Les saisies en jetons vont de 10 000 à 10 000 000. Un pourcentage très bas est relevé à 10 000 jetons au plus, sans relever le seuil automatique des petits modèles. L’invitation suit le seuil effectif dans le rapport 60/85 par défaut. Avec `--compaction off`, seule la fenêtre reste réglable ; elle ne tronque pas l’historique et ne garantit pas qu’une demande trop longue passera.
- Une reprise conserve les choix, y compris un retour explicite au défaut. Un ancien enregistrement sans ces champs reprend les préférences du lancement. Les limites sont recalculées pour le modèle et la connexion, jamais enregistrées comme des droits. L’ancien `compactAt` ne peut qu’abaisser le filet, comme auparavant ; choisir un nouveau seuil le remplace.

**Attention :** une fenêtre plus grande ou un compactage plus tardif peut augmenter le prix, la consommation de quota et la latence. Le choix « Maximum » suit aussi les changements de modèle. Une limite publiée n’est pas une garantie d’admission pour une requête ou un abonnement particulier.

### Sources et réserves

- Le catalogue du connecteur Pi donne `contextWindow` et, s’il existe, un maximum explicite. Ni `maxTokens` (sortie), ni un palier tarifaire ne prouvent une extension. Pour Astra, les deux catalogues de Pi 1.11.0 indiquent 272 000 et 128 000 respectivement, sans maximum. Une limite manquante, contradictoire ou incompatible laisse le défaut comme plafond.
- Pour `openai` **avec clé API** sur Responses à `api.openai.com/v1`, la [fiche officielle d’Astra](https://developers.openai.com/api/docs/models/gpt-6.3-astra) indique 1 050 000 au total, 922 000 en entrée et 128 000 en sortie. Au-delà de 272 000 jetons en entrée, la tarification longue s’applique à **toute la requête**. Ces métadonnées documentées sont référencées par modèle dans `src/context-catalog.ts`. Elles ne sont pas appliquées à la connexion ChatGPT directe d’`openai`.
- Pour le connecteur distinct `openai-codex` déjà connecté en OAuth, le moteur consulte le [catalogue de modèles Codex](https://github.com/openai/codex/blob/main/codex-rs/codex-api/src/endpoint/models.rs) de ce compte (`GET /backend-api/codex/models`, pas d’inférence). Il exige une entrée unique de même identifiant et de même fenêtre de base. Seules les métadonnées utiles sont gardées en mémoire pour cette connexion. Aucun besoin d’installer Codex, aucun accès à son cache ou à ses identifiants globaux. Un échec de lecture ne bloque pas la session.
- Le [protocole Codex](https://github.com/openai/codex/blob/main/codex-rs/protocol/src/openai_models.rs) distingue `context_window`, `max_context_window` et la part utilisable en entrée (`effective_context_window_percent`, 95 % par défaut). La [configuration de Codex](https://developers.openai.com/codex/config-reference/) a son propre seuil automatique, plafonné à 90 % par son client. Octave garde son propre filet : pour une fenêtre d’exemple de 500 000 à 95 %, 90 % donne 450 000, plafonné à 475 000 pour une demande à 100 %. On ne multiplie pas 90 % par 95 %.
- Le plafond d’entrée et la réserve d’Octave couvrent en partie les mêmes besoins : le filet prend le minimum des plafonds, sans soustraction supplémentaire. Pi (`api/simple-options.js`) ajuste séparément la sortie à la place restante sur la fenêtre totale, avec sa marge d’estimation. Son adaptateur `openai-responses` omet `max_output_tokens` sur la connexion ChatGPT directe. La récupération après dépassement reste nécessaire.

Après un refus, la prochaine tentative automatique attend une hausse
d’occupation d’au moins 5 % de la fenêtre ou trois appels du principal. Une
demande explicite de l’agent ou de l’utilisateur peut relancer une synthèse
pendant ce délai. Le moteur évite aussi de répéter une tentative automatique sur une vue inchangée.

La marge de sécurité vaut 10 % de la fenêtre, au maximum 8 192 jetons. Pour un nouveau choix explicite sur une fenêtre d’au moins 10 000 jetons, elle est d’au moins 4 608 jetons : la marge fixe de Pi (4 096) laisse encore 512 jetons pour répondre à la limite estimée. Le déclenchement automatique utilise la plus petite valeur entre le seuil configuré et la fenêtre moins cette réserve. La jauge se fonde sur le dernier usage connu, y compris si le modèle change. Les ajouts sont estimés par la longueur du JSON divisée par quatre. Une sortie très volumineuse peut dépasser la marge. Un contexte trop grand pour la synthèse est refusé.

Chaque synthèse publiée utilise un seul appel du modèle courant, décompté du quota de la session, avec l’effort de raisonnement de la session. Elle dispose de 180 secondes. En session interactive, elle demande au plus 32 768 jetons de sortie, dans la limite du modèle et de la moitié de la place estimée libre dans la fenêtre : chez la plupart des fournisseurs, le raisonnement compte dans cette sortie.

La consigne demande 8 192 caractères au plus. Les modèles dépassent souvent cette longueur : Octave publie telle quelle une synthèse de 16 384 caractères au plus. Au-delà, ou si la vue dépassait le filet, il garde les lignes entières du début et de la fin, et une ligne signale la coupe. Le texte complet reste lisible par la référence d’archive citée en tête de la synthèse, et c’est lui qui sert de base à la synthèse suivante, y compris après une reprise si l’archive est disponible. Une synthèse vide, ou trop longue et sans saut de ligne où couper, est refusée (`summary_size_refused`), comme une synthèse interrompue par le fournisseur (`summary_incomplete`).

Après une expiration, le tour peut continuer avec la dernière vue valide. Une réponse tardive ne la remplace pas. Une interruption globale reste prioritaire. Les réponses partielles interrompues avant exécution d’un outil sont exclues de la projection. Pour une vraie exécution, la synthèse attend un lot complet avec ses résultats.

Si le fournisseur refuse le contexte avant le premier fragment de réponse,
Octave peut forcer une compaction malgré le délai entre deux tentatives.
Après publication d’une vue plus petite, il renvoie une seule fois la requête
du modèle, sans rejouer les cellules déjà exécutées. Un refus répété, une
demande protégée trop grande, un budget insuffisant ou l’échec du résumé
laissent remonter l’erreur. La dernière vue publiée reste disponible.

La synthèse cite les noms Python utiles. Une liste simple prise au moment de la publication complète ces repères si elle tient dans le budget. Les valeurs et les fonctions restent dans le Python du principal. La liste est un instantané. Elle reste derrière la dernière demande reçue avant la publication : les demandes suivantes s’ajoutent à la fin de la vue, et le fournisseur peut réutiliser son cache. Le contenu du Python peut évoluer après publication. Vérifiez la validité des calculs si les fichiers ont changé.

## Sources, branches et reprise

Le dossier de session contient une archive `compaction/` privée (0700).
`await compaction.sources()` liste les références de la session courante.
`await compaction.read(ref)` lit une page et `await compaction.read_json(ref)`
reconstitue le contenu dans la limite du budget de lecture. Les références
combinent l’identifiant d’archive et un digest vérifié à la lecture.

Le moteur écrit chaque enregistrement sur disque et n’en garde en mémoire que la
référence. Une lecture rouvre le fichier et vérifie son digest. L’archive peut
donc grossir pendant des jours sans occuper la mémoire du moteur. Les messages
hérités d’une session reprise n’y entrent qu’à leur lecture ou à la première
synthèse. L’archive d’un
worker ou d’un fork n’a pas de dossier : la mémoire en est l’unique copie.

Un fork ou un checkpoint capture la vue en cours, y compris l’appel de la
cellule qui l’a créé. Une branche rétablit sa copie de Python et reçoit une
réponse d’outil qui ferme cet appel. Un checkpoint peut encore servir de base
après publication d’une nouvelle synthèse. Seul le principal a accès au
service de lecture des archives.

`--resume` restaure la vue sauvegardée et applique le réglage de compaction
enregistré. Les sauvegardes plus anciennes reprennent avec la compaction
désactivée. Un réglage explicite contradictoire est refusé avec la valeur
sauvegardée. La nouvelle session crée sa propre archive et ouvre en lecture
seule les archives disponibles dans la chaîne de reprise. Si une archive
précédente est indisponible, le bilan le signale et la conversation continue.
Octave rétablit la référence de la synthèse courante et remplace l’ancien
inventaire par les noms présents dans le Python restauré. L’inventaire contient
au plus 64 noms et 4 096 caractères de JSON, sans valeurs. Si l’inspection
échoue ou si la liste ne tient pas, une notice indique son indisponibilité.
Seul le snapshot Python permet de restaurer les valeurs sérialisées.

## Mesurer un essai

Le journal `events.jsonl` contient l’occupation après chaque appel du principal
et de ses enfants (`context_gauge`) et un compteur de cartes (`context_notice`). Une publication
(`compaction_finished`) indique le déclencheur (`agent`, `user`, `net` ou `overflow`),
l’occupation avant et après avec la source de chaque mesure, la durée et l’usage
du résumeur, et la présence éventuelle d’une consigne. `compaction_refused`
indique le déclencheur et le motif d’un refus. En cas de tentative, les deux événements distinguent le nombre de jetons demandé de l’usage effectivement observé. Un usage absent reste inconnu. Le fournisseur peut dépasser la quantité demandée.

En mode interactif, l’archive conserve les messages filtrés, les synthèses, leurs références et des métriques. La consigne peut y figurer. Le contexte fournisseur complet et les invitations éphémères ne sont pas recopiés à chaque appel. Gardez cette archive privée, car elle peut contenir du code et des extraits de résultats. Le [journal d’événements](session-logs.md) diffère de l’archive. Avec compaction, l’extrait d’une cellule du principal est différé à `tool_finished` et omis si elle a demandé une synthèse. Un lecteur qui n’examine que `tool_started` ne verra pas ces extraits.

Pour reproduire les essais payants avec un compte Octave déjà connecté,
choisissez un modèle disponible et lancez chaque scénario séparément.

```sh
node tools/compaction-live.ts --live openai/gpt-6.2-sol seuil
node tools/compaction-live.ts --live openai/gpt-6.3-astra refus
```

Le scénario `seuil` abaisse le filet à 10 000 jetons. Le scénario `refus`
injecte un seul refus de contexte local avant envoi. Les réponses et synthèses
proviennent du fournisseur. Les deux essais ferment la session, relisent la
sauvegarde, vérifient l’accès à l’archive et demandent un nouveau calcul sur les
variables restaurées. Le script émet des compteurs JSON puis efface ses
dossiers temporaires.

## Références publiques et choix d’Octave

Relevé du 12 décembre 2026. Ces interfaces publiques inspirent les choix de conception. Les seuils et délais d’Octave sont propres au projet.

- [Codex CLI, configuration du seuil automatique](https://developers.openai.com/codex/config-reference/) expose `model_auto_compact_token_limit`. Octave rapporte le dernier comptage disponible à la fenêtre du modèle et conserve un seuil automatique.
- [OpenCode, réglages de compaction](https://opencode.ai/docs/config/#compaction) sépare la marge libre et la quantité d’historique récent à préserver. Octave garde une réserve et conserve ensemble les appels d’outil et leurs résultats.
- [Claude Code, gestion du contexte](https://code.claude.com/docs/en/how-claude-code-works#when-context-fills-up) documente la consigne facultative de `/compact`, les pertes possibles de détails et l’arrêt des compactions répétées. Octave laisse orienter la synthèse, espace les tentatives et conserve les sources pour relecture.

La [série H3](research/octave/JOURNAL.md) a mis en évidence des synthèses prématurées. La version stable utilise directement la pression mesurée avec estimation de secours. Elle ne reprend pas la stratégie de report conditionnel testée sur H3. Aucun gain de délai sur la version livrée n’est revendiqué.

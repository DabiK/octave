# Comparer Octave, Codex et OpenCode : proposition de protocole

Proposition du 28 décembre 2026, deuxième version. Le banc court a été autorisé le 28 décembre, avec un plafond de 40 % du quota ChatGPT de la semaine. Il est terminé : voir [ses résultats](benchmark-rapide-2026-12-28.md). Rien d'autre n'est autorisé par ce document. Elle prolonge le [protocole permanent](research/octave/BENCHMARK.md), qui laissait la référence externe de côté faute de conditions comparables.

Ce qui change depuis la première version : je recommande DeepSWE comme jeu principal à la place de SWE-Bench Pro V2 (décision 1, à confirmer), et GPT-6.2 Sol passe par l'abonnement ChatGPT au lieu d'une clé API.

## À lancer d'abord : un banc court

Demande du 28 décembre : un banc rapide pour se faire une idée d'Octave, sur les deux modèles OpenAI. Il ne prétend pas être représentatif. Le reste du document décrit la version longue, pour plus tard.

| | Codex | OpenCode | Octave |
|---|:---:|:---:|:---:|
| GPT-6.2 Sol | 8 tâches | 8 tâches | 8 tâches |
| GPT-6.3 Astra | 8 tâches | 8 tâches | 8 tâches |

**48 essais, effort `medium` partout, sur l'abonnement ChatGPT.** Dans les [essais publiés de DeepSWE](https://deepswe.datacurve.ai/), GPT-6 Astra réussit autant en `medium` qu'en `max` (73 %), pour 2,4 fois moins cher et 2,5 fois plus vite.

**Tâches.** Parmi les 113 de DeepSWE, 17 passent deux filtres : aucun défaut signalé publiquement, et une réussite publiée de 30 à 80 % avec GPT-6 Astra et GPT-5.6 Sol. Une tâche que tout le monde réussit ou rate n'apprend rien. Les huit retenues viennent d'un tirage au sort (graine 20261228), une par dépôt :

`opa-template-string-reconstruction`, `fastapi-implicit-head-options`, `go-critic-doc-link-checker`, `arktype-json-schema-refs-dependencies`, `kea-atomic-signal-selectors`, `optique-conditional-option-dependencies`, `etree-xml-diff-patch`, `textual-kitty-key-phases`.

**Quota : environ 12 à 40 % d'une semaine**, dont les trois quarts pour Astra. Le bas suppose que chaque outil dépense autant que l'outil minimal des essais publiés. Le haut suppose le double pour Codex et OpenCode, et six fois plus pour Octave.

**Où.** Sur ce Mac, deux essais à la fois, sans machine à louer. Les images sont émulées : les temps ne se comparent pas avec des chiffres publiés, et la part passée hors du modèle peut différer sur une machine native.

**Ce qu'on pourra lire.** Le coût, les jetons et le temps de chaque outil sur les mêmes tâches, et les comportements qui se répètent. Pour la réussite, le hasard seul peut créer un écart d'environ 30 points : seul un écart massif voudra dire quelque chose.

**Déroulement.** Adaptateurs et contrôles sans quota, puis une tâche avec les trois outils sur Sol, puis les 48 essais. Le relais s'arrête au plafond de quota fixé d'avance. Les règles d'équité de la version longue s'appliquent.

### Mise en œuvre

Le code est dans `tools/bench-rapide/` : `prepare.sh` installe, `run.ts` lance, `report.ts` résume.

- **Contrôle des tâches.** Le 28 décembre, sur ce Mac : la solution de référence passe et un correctif vide échoue sur les huit.
- **Réseau.** Le noyau de Docker Desktop n'a pas l'option dont Harbor se sert pour filtrer. Docker isole donc à sa place : l'agent ne joint que le relais, le vérificateur n'a aucun réseau.
- **Codex 0.180.0.** Déclaré avec un fournisseur nommé, donc sans WebSocket et avec sa compaction locale. Le relais ne transporte pas la compaction distante d'OpenAI.
- **OpenCode 2.6.7.** Ses titres de session utilisent le modèle testé, en effort plus bas, au lieu d'un petit modèle que le banc n'offre pas.
- **Octave, commit `1239d1e`.** Lancé sans interface par le cœur que partagent la TUI et la GUI, avec la compaction active. Le lancement en une commande fixe l'effort à `max` et n'a pas de compaction, d'où un petit lanceur. Routage et conseiller sont coupés, la délégation reste active, `decide` n'est pas disponible.
- **Relais.** Il retire à l'identique les champs que la connexion ChatGPT refuse, et relève tout appel qui demande un autre effort que `medium`.
- **Quota.** La connexion ne renvoie pas le pourcentage consommé. Le relais l'estime avec les jetons : 4,70 $ au tarif API par point pour Sol, 1,93 $ pour Astra, une valeur basse choisie pour s'arrêter trop tôt plutôt que trop tard. Le plafond ne compte que le dossier de sortie en cours : les points d'un autre dossier se retirent à la main. Un appel en cours réserve sa part ; le plafond peut être dépassé de peu si un appel coûte plus que tous les précédents.
- **Coupures.** Un appel resté sans réponse n'entre pas dans le coût comparé. Un essai qui se termine sur une telle coupure est rejoué, trois fois au plus, quel que soit l'outil ; s'il reprend seul, il compte. Règle ajoutée après 4 essais sur 48. Le rejeu a été fixé avant tout cas concerné, l'exclusion du coût après avoir vu quatre appels coupés chez Codex.
- **Ordre.** Tous les blocs Sol, puis tous les blocs Astra. Un bloc réunit les trois outils sur une même tâche, dans un ordre tiré au sort.
- **Mémoire.** Le Mac a redémarré faute de mémoire pendant la mise au point. Aucun essai ne démarre sous 30 % de mémoire libre, 45 % pour le second en parallèle.

## Question posée

À modèle, effort et limite de temps égaux, Octave résout-il autant de tâches de code que Codex et OpenCode, et à quel coût ?

L'étude [HarnessTax](https://arxiv.org/abs/2612.05657) (8 modèles, Claude Code, Codex et Pi, 7 092 essais) trouve peu d'écarts de réussite entre harnais pour un même modèle, mais des coûts qui varient jusqu'à 5,1 fois. Le coût et les jetons par tâche résolue sont donc des résultats au même titre que la réussite. Octave peut perdre : sur Ansible, début décembre, il était quatre à cinq fois plus lent et deux à deux fois et demie plus cher que les deux autres, à qualité égale (médianes de trois essais).

## Modèles

| Rôle | Modèle | Effort | Accès |
|---|---|---|---|
| Modèle frontier | GPT-6.2 Sol | `high` | Abonnement ChatGPT |
| Modèle moins cher | DeepSeek V4.1 Flash | maximal, comme la référence publiée | Abonnement OpenCode Go |

## Jeu de tâches

Aucun banc public ne couvre tout. Aucun de ceux examinés ne mesure les longues sessions interactives avec un humain.

| Banc | Tâches | Pour | Contre |
|---|---:|---|---|
| **[DeepSWE v1.1](https://github.com/datacurve-ai/deep-swe)** | 113, 91 dépôts, 5 langages | Tâches écrites pour le banc, vérificateurs écrits à la main, marge avec nos deux modèles, référence publiée par outil | Défauts de notation connus, plus de mise à jour depuis août |
| [SWE-Bench Pro V2](https://github.com/scaleapi/SWE-bench_Pro-os/blob/main/v2/README.md), HARD-51 | 51, tirées de 11 dépôts | Tâches revues par des ingénieurs, protocole verrouillé | Presque saturé pour un modèle frontier, correctifs publics |
| [Terminal-Bench 4.1](https://www.tbench.ai) | 66 | Travail varié en terminal | Jusqu'à 8 h et 16 processeurs par tâche |
| [ExpertCrowd-SWE](https://arxiv.org/abs/2611.13246) | 100, dont 24 publiques | Tâches récentes, crédit partiel | Trop peu de tâches publiques |
| [Harness-Bench](https://arxiv.org/abs/2605.27922) | 300 | Conçu pour comparer des harnais | Travail de bureau plus que code |

**Recommandation : DeepSWE v1.1 en principal, HARD-51 en contre-vérification.** HARD-51 conviendrait sans doute pour DeepSeek seul. Il convient mal dès qu'on veut aussi un modèle frontier.

- **La marge décide.** Sur HARD-51, Codex atteint déjà [82 % avec GPT-5.6 Sol et 90 % avec GPT-6 Astra](https://arxiv.org/abs/2610.24206). GPT-6.2 Sol, plus récent, a toutes les chances d'y être trop près du plafond. Sur DeepSWE, V4.1 Flash va de 65 à 74 % selon l'outil.
- **Octave n'a pas été mis au point dessus.** Aucune trace de DeepSWE dans le dépôt, alors que 13 des 51 tâches de HARD-51 viennent d'Ansible, de qutebrowser et de NodeBB.
- **Une référence directe existe.** DeepSeek publie [ses résultats par outil](https://huggingface.co/deepseek-ai/DeepSeek-V4.1-Flash) avec V4.1 Flash, 8 essais par tâche :

| Codex | OpenCode | Pi | Claude Code | mini-SWE-agent |
|---:|---:|---:|---:|---:|
| 65,6 % | 65,5 % | 66,2 % | 69,8 % | 74,2 % |

Codex, OpenCode et Pi y sont à égalité. Les comparaisons les plus instructives seront donc Octave contre Pi, et le coût. Si nos Codex, OpenCode ou Pi s'écartent de plus de 10 points de ces chiffres, on cherche d'abord une erreur de notre côté. DeepSeek sert depuis une version plus récente du modèle, donc un écart plus petit ne prouve rien.

**L'audit d'OpenAI sur SWE-Bench Pro.** En juillet, OpenAI a estimé qu'[environ 30 % de ses tâches étaient défectueuses](https://openai.com/index/separating-signal-from-noise-coding-evaluations/) et a retiré sa recommandation. Ses effectifs (200 tâches pour 27,4 %, 249 pour 34,1 %) correspondent aux 731 tâches de la V1. La V2, publiée en octobre, cite cet audit, retire 89 tâches et en réécrit 529. Le reproche ne se transpose donc pas tel quel à la V2.

### Défauts connus de DeepSWE

- Les solutions de référence sont publiques sur GitHub, comme celles de SWE-Bench Pro. Elles n'ont jamais été intégrées aux projets d'origine, mais un modèle récent a pu les voir. Cela réduit la marge sans favoriser un outil, puisque tous utilisent le même modèle.
- Un correctif peut modifier l'infrastructure de test et passer sans rien résoudre ([#105](https://github.com/datacurve-ai/deep-swe/issues/105)).
- Un plantage de vitest est noté comme une réussite sur une tâche ([#107](https://github.com/datacurve-ai/deep-swe/issues/107)).
- Quatre tâches refusent une variante correcte de la solution ([#121](https://github.com/datacurve-ai/deep-swe/issues/121)).

Conséquences pour le banc :

- Le score principal porte sur les 113 tâches officielles, au commit `0b9fabbb63b9104d678fe965e1632f2dd9eaa2ea`.
- Un second score exclut les tâches mises en cause. La liste est figée avant la mesure.
- Pour chaque outil, on publie le nombre de correctifs qui touchent à l'infrastructure de test.
- La version « DeepSWE Verified » d'un tiers n'est pas utilisée, faute de l'avoir auditée.

## Bras

| Bras | Version à figer | Sol | DeepSeek |
|---|---|:---:|:---:|
| Codex | CLI 0.180.0 | oui | oui |
| OpenCode | `@opencode/cli` 2.6.7 | oui | oui |
| Octave | commit de `main` choisi au gel, délégation active | oui | oui |
| Octave solo | même commit, `--subagents off` | non | oui |
| Pi | 1.11.0, la version embarquée par Octave | non | oui |

Les deux témoins disent si un écart vient du REPL ou de la délégation. Ils ne tournent que sur DeepSeek pour ménager l'abonnement.

**Écarts avec le produit livré.** Le bras s'appellera « Octave, modèle unique » :

- Routage des workers coupé (`enabled: false` dans `~/.octave/routing.json`). Il peut choisir un autre modèle.
- Advisor coupé (`off` dans les préférences). Par défaut il interroge GPT-6.3 Astra, ce qui fausserait les lots Sol et DeepSeek.
- `decide` reste disponible, car aucun réglage ne le coupe. Ses appels sont comptés à part et leur coût est inclus.

**Compaction : à trancher à l'étape 0.** Lancé par une commande unique, Octave ne compacte pas son contexte, alors qu'il le fait en `--chat` et `--serve`. Sur DeepSWE, un appel lit en moyenne 170 000 jetons chez [un tiers](https://github.com/nonconvex-tech/acn-deepswe-eval) avec V4.1 Flash. Seuls les essais les plus longs devraient donc dépasser les 272 000 jetons qu'Octave déclare pour Sol, et presque aucun le million de DeepSeek. Le banc passera par un mode avec compaction si une demande unique y tourne sans interface. Sinon, les essais arrêtés faute de contexte seront comptés et publiés. La fenêtre de Sol doit être la même pour les trois outils : 272 000 jetons.

## Utiliser l'abonnement ChatGPT

**C'est possible.** OpenAI cite [OpenCode et Pi](https://learn.chatgpt.com/docs/sign-in-with-chatgpt) parmi les outils libres compatibles avec un abonnement. Pour l'automatisation de Codex, sa documentation recommande plutôt [une clé API](https://learn.chatgpt.com/docs/auth). Octave n'est pas dans la liste, et aucune page consultée ne parle de bancs d'essai. La clé API reste la solution de repli.

**Un relais unique.** Les trois outils appellent un relais local qui porte la connexion ChatGPT d'Octave. PM-Bench l'a déjà fait avec Codex et Sol, sur 225 appels.

- Aucun jeton de connexion n'entre dans les conteneurs, et l'authentification globale de Codex n'est jamais lue. Harbor sait la copier dans le conteneur : cette option reste interdite.
- Les jetons sont comptés au même endroit pour les trois outils.
- Contrepartie : les outils ne tournent pas dans leur mode ChatGPT natif. Tout ce que le relais retire ou modifie sera publié.

### Ce que cela consomme

L'abonnement n'a qu'une limite hebdomadaire. J'ai mesuré sa taille dans les compteurs des sessions Codex locales, sans lire leur contenu. Du 20 au 23 décembre, sur 20 points de quota consommés par Sol seul, **un point de quota hebdomadaire vaut environ 4,70 $ au tarif API** (la moitié centrale des relevés va de 4,60 à 5,10 $). Une semaine entière vaut donc environ 470 $. C'est une seule période, vue depuis Codex uniquement : le calibrage la revérifiera.

| Lot Sol | Essais | Équivalent API | Part d'une semaine |
|---|---:|---:|---:|
| Calibrage | 18 | 12 à 39 $ | 3 à 8 % |
| Mesure | 339 | 220 à 730 $ | 47 à 156 % |

Le bas suppose 0,65 $ par essai, un chiffre rapporté par un tiers pour GPT-6.1 Sol en `high`. Le haut suppose le double pour Codex et OpenCode, et trois fois plus encore pour Octave. Le calibrage remplacera ces hypothèses. L'effort `high` est mon choix : Octave demande `max` d'origine, ce qui coûterait davantage.

En réservant la moitié du quota hebdomadaire au banc, la mesure Sol prend une à quatre semaines. Le plafond est choisi d'avance.

- **Par blocs de tâches.** Les trois outils passent à la suite sur la même tâche. Un arrêt laisse toujours des données appariées.
- **Ordre tiré au sort une fois pour toutes.** Si le quota oblige à s'arrêter avant 113, les tâches faites restent un échantillon aléatoire. L'arrêt ne dépend jamais de l'écart entre les outils.
- **Arrêt si le jeu ne départage rien.** Après les 40 premières tâches, on regarde uniquement la réussite moyenne des trois outils réunis. Au-dessus de 90 % ou sous 15 %, on arrête avant de dépenser le reste du quota.
- **Le relais s'arrête seul** au plafond. PM-Bench n'a jamais reçu le pourcentage de quota : à défaut, le relais le calculera à partir des jetons.

### Tenir dans les deux abonnements

OpenCode Go limite DeepSeek V4.1 Flash à [100 $ d'usage par mois, ou 200 $ avec Go Plus](https://opencode.ai/go), dont [20 % au plus par tranche de 5 heures et 50 % par semaine](https://opencode.ai/docs/go/). Ce quota est partagé avec l'usage courant.

| Format | Essais | Sol, abonnement ChatGPT | DeepSeek, abonnement Go |
|---|---:|---:|---:|
| Réduit : 57 tâches, 3 outils | 342 | 24 à 79 % d'une semaine | 44 à 134 $, soit 0,4 à 1,3 mois |
| 113 tâches, 3 outils | 678 | 47 à 156 % d'une semaine | 88 à 266 $, soit 0,9 à 2,7 mois |
| Complet : 113 tâches, 5 bras sur DeepSeek | 904 | 47 à 156 % d'une semaine | 147 à 372 $, soit 1,5 à 3,7 mois |

**Pour ne rien payer de plus en modèles, commencer par le format réduit** : les 57 premières tâches de l'ordre tiré au sort. Les 56 autres forment un second lot, lancé le mois suivant si le coût mesuré le permet. Cette décision dépend du coût, jamais de l'écart entre les outils. Le format réduit ne verra un écart de réussite de 15 points qu'une fois sur deux, et laisse de côté les témoins Pi et Octave solo.

Go demande que chaque conversation envoie un en-tête `x-opencode-session` stable. Le relais doit le conserver.

## Déroulement

Ce tableau décrit le format complet.

| Étape | Contenu | Essais | Coût estimé |
|---|---|---:|---:|
| 0. Qualification | Adaptateur Octave, relais, contrôles hors ligne | 0 payant | 0 $ |
| 1. Calibrage | 6 tâches DeepSWE aux défauts connus. DeepSeek × 5 bras, Sol × 3 bras | 48 | 8 à 20 $, et 3 à 8 % d'une semaine |
| 2. Mesure DeepSeek | 113 tâches, 5 bras, 1 passage | 565 | 150 à 370 $ |
| 3. Mesure Sol | 113 tâches, 3 bras, 1 passage | 339 | 47 à 156 % d'une semaine |
| 4. Contre-vérification | HARD-51, 3 bras, DeepSeek | 153 | À chiffrer après l'étape 2 |

Le coût DeepSeek part des 20,6 millions de jetons d'entrée et 178 000 de sortie par essai relevés dans l'[évaluation d'ACN](https://github.com/nonconvex-tech/acn-deepswe-eval), avec 90 à 97 % de cache et jusqu'à trois fois plus pour Octave, aux tarifs de [models.dev](https://models.dev) hors heures de pointe. Les heures de pointe (1 h à 4 h et 6 h à 10 h UTC en semaine) coûtent le double.

Le calibrage sert à mesurer coût, durée et contexte. Ses scores ne sont pas utilisés, et les six tâches sont rejouées dans la mesure.

**Travail de l'étape 0 :**

- Brancher Octave sur le relais. Sa CLI n'a aucun réglage d'adresse de fournisseur ; notre ancien adaptateur remplaçait cette adresse dans le code.
- Vérifier avec un faux fournisseur ce que chaque outil envoie : modèle, effort, limite de sortie, transport.
- Pousser chaque outil au-delà de sa fenêtre de contexte et relever ce qu'il appelle alors. L'ancienne passerelle n'acceptait que `/responses` pour OpenAI. Vérifier aussi comment fixer 272 000 jetons dans Codex et OpenCode.
- Obtenir 113/113 avec le correctif de référence et 0/113 avec un correctif vide, puis sonder l'isolement réseau.
- Confirmer que Harbor note DeepSWE comme [Pier](https://github.com/datacurve-ai/pier), l'outil des auteurs. L'adaptateur OpenCode de Pier vise l'ancien paquet `opencode-ai`, celui de Harbor vise la V2.

### Ce que le banc pourra voir

Probabilité de détecter un écart réel, d'après ma simulation (test apparié à 5 %, avant correction). La première valeur suppose 55 % de réussite moyenne, la seconde 72 %.

| Plan | 5 points | 10 points | 15 points |
|---|---:|---:|---:|
| 57 tâches × 1 | 9 à 11 % | 24 à 27 % | 48 à 50 % |
| 113 tâches × 1 | 14 à 15 % | 43 à 51 % | 78 à 80 % |
| 113 tâches × 2 | 26 % | 71 à 76 % | 95 à 99 % |

Un passage voit donc le plus souvent un écart de 15 points, une fois sur deux un écart de 10. Un second passage DeepSeek des trois bras principaux est possible, mais il se décide avant l'étape 2 et non au vu des scores.

## Règles d'équité

1. Même modèle, même effort demandé, contrôlés au relais et pas seulement déclarés par l'outil.
2. Aucune consigne personnelle, skill, MCP, plugin ni recherche web. Répertoire personnel neuf à chaque essai. Si le dépôt testé contient un `AGENTS.md`, chaque outil le lit comme il le fait d'ordinaire.
3. Limite officielle de 3 h par tâche, 2 processeurs et 8 Go de mémoire, sans réseau hors du modèle.
4. Seul le travail commité est noté, comme le demandent les 113 énoncés. Le travail laissé non commité est compté et publié par outil.
5. Les bras d'une même tâche tournent dans la même plage horaire, dans un ordre tiré au sort.
6. Le premier essai compte. Une panne avant tout appel au modèle est relancée une fois et consignée. Un refus de quota ou une limite de débit de l'abonnement annule l'essai, qui est rejoué, avec la même règle pour tous. Toute autre panne compte comme un échec.
7. Les jetons de tous les bras, enfants et synthèses compris, sont comptés au relais.
8. Le Node et le Python qu'Octave apporte restent hors du `PATH` des tâches.
9. Versions, images, consignes, tâches, tarifs et code d'analyse sont figés par empreinte avant l'étape 2.

Avec Sol, les trois outils parlent l'API Responses. Avec DeepSeek, Codex est seul à l'imposer. Cette différence sera publiée.

## Lecture des résultats

Quatre comparaisons sont fixées d'avance : Octave contre Codex et Octave contre OpenCode, pour chaque modèle. Elles sont appariées par tâche, avec correction de Holm. Octave contre Pi, sur DeepSeek, est la comparaison secondaire : elle dit ce qu'Octave ajoute à son propre moteur.

- **Réussite.** Écart en points avec intervalle à 95 %, obtenu par rééchantillonnage des tâches.
- **Coût par tâche résolue.** Coût de tous les essais du bras, échecs compris, divisé par le nombre de réussites. Pour Sol, on applique le tarif API aux jetons comptés. Même calcul pour le temps et les jetons.
- **« Meilleur » ou « moins bon »** seulement si l'intervalle exclut zéro après correction.
- **« Équivalent »** seulement si l'intervalle à 90 % tient dans ±10 points. Sinon la conclusion est « non départagé ».
- Les échecs, les dépassements de temps et les essais exclus sont publiés, y compris si Octave perd.

## Ce que l'on garde, ce que l'on change

| Existant | Décision |
|---|---|
| Passerelle qui garde la clé hors du conteneur et impose le modèle (`tools/bench-code/gateway.ts`) | Garder. Y ajouter le comptage et l'accès ChatGPT |
| Connexion ChatGPT de PM-Bench (`tools/pmbench/control.ts`, branche `codex/octave-pmbench`) | Reprendre dans le relais |
| Gel par empreintes, preuves de référence et correctif vide, filtre de confidentialité | Garder |
| Lanceur de campagne `campaign.ts` et registre | Remplacer par [Harbor](https://github.com/harbor-framework/harbor), dont DeepSWE et V2 utilisent le format |
| Adaptateurs Codex et OpenCode écrits par nous | Remplacer par ceux de Harbor. Un tiers peut alors les vérifier et rejouer le banc |
| `local-worker.ts`, qui refuse les modèles de décision | Remplacer par un adaptateur Harbor qui lance la vraie CLI d'Octave |
| Ansible, Black, portefeuille, missions internes | Développement uniquement |

## Où l'exécuter

**Recommandation : une machine Linux x86 louée.** Les images DeepSWE examinées sont en amd64 et tourneraient ici par émulation, ce qui fausse les temps. Avec 16 Go de mémoire pour Docker, ce Mac ne tiendrait qu'une ou deux tâches à la fois. Il suffit pour écrire l'étape 0 et la tester par petits lots.

- **Taille :** pour dix essais en parallèle, 20 processeurs, 80 Go de mémoire et de la marge pour la notation. Les images pèsent 24 Go compressés après partage des couches.
- **Durée de l'étape 2 :** 38 h si un essai prend 40 minutes, au plus 170 h si tous atteignent la limite.
- **Connexion :** le relais peut rester sur ce Mac, joint par un tunnel SSH. Ni la connexion ChatGPT ni la clé OpenCode Go ne quittent alors le Mac, qui doit rester allumé.

Chez Hetzner, 16 processeurs et 64 Go coûtent [0,44 € HT de l'heure](https://docs.hetzner.com/general/infrastructure-and-availability/price-adjustment/) selon la grille de juin. Avec six essais en parallèle de 40 minutes, il faut 38 h pour le format réduit (environ 17 €) et 75 h pour 113 tâches et 3 outils (environ 33 €), si la machine est supprimée pendant les attentes de quota.

## Points non vérifiés

- Le score et le coût de GPT-6.2 Sol sur DeepSWE. Aucun chiffre publié trouvé.
- L'isolement réseau de Harbor avec Docker local, et l'accès des conteneurs au relais à travers cet isolement.
- L'installation d'Octave (Node 24, Python 3.14.2) sur les 113 images.
- Une demande unique sans interface dans un mode d'Octave avec compaction.
- OpenCode et Octave derrière le relais ChatGPT. Seul Codex y a été essayé.
- La version exacte derrière `deepseek-v4.1-flash`, servi sous un nom non daté. Il faudra la relever le jour du gel.

## Bancs écartés pour ce premier lot

- **Terminal-Bench 4.1.** Meilleur candidat pour un second lot, car le REPL persistant et la délégation devraient y compter davantage. 54 des 66 tâches tiennent dans 4 processeurs et 8 Go sans carte graphique.
- **Harness-Bench.** À envisager si l'on veut mesurer Octave hors du code.
- **PM-Bench V2**, sur la branche `codex/octave-pmbench`. Codex y obtient 100 % et Octave 98,8 % : il ne reste plus de marge.
- **SWE-bench Verified.** Saturé, et la contamination de ses tâches est difficile à exclure.

## Décisions attendues

1. Confirmer DeepSWE en jeu principal, ou garder SWE-Bench Pro V2. L'étape 0 en dépend.
2. Lancer le développement de l'étape 0, sans aucun appel payant.
3. Fixer la part de quota hebdomadaire que le banc peut prendre à l'abonnement, et l'effort de Sol (`high` proposé).
4. Choisir le format, réduit ou complet, la part du quota Go à réserver, et la machine.
5. Choisir le sort de [`code-benchmark.md`](code-benchmark.md). Les deux README le présentent encore comme la page « Benchmarks », avec des chiffres périmés et des chemins vers des résultats désormais archivés.

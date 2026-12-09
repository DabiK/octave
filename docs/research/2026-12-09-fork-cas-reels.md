# La branche (`task.fork`) sur des cas réels

Campagne de nuit du 9 décembre 2026, 02 h 33 – 07 h 17. Exploratoire : un essai par cas et par mode, un seul modèle.

## En bref

- **À qualité égale, la branche coûte moins cher que le worker vierge sur 3 cas sur 5, autant sur les 2 autres.** Total sur les cinq cas : 0,287 $ en branche contre 0,369 $ en worker vierge (−22 %). Mais qutebrowser porte à lui seul les deux tiers de l'écart ; sans lui, la branche n'est moins chère que de 10 %, ce qui reste dans le bruit d'un essai unique. Aucun mode n'a changé la qualité : mêmes réussites, et le même échec sur parcelquote.
- **Le gain est net quand l'exploration pèse lourd, à peu près neutre ailleurs.** Sur qutebrowser, où il faut comprendre un parseur ELF avant d'y toucher, la branche coûte 2,5 fois moins (0,037 $ contre 0,093 $) et va 2,4 fois plus vite, comme sur Ansible hier (×1,6 à ×4). Sur contract-nodebb, où le principal avait déjà presque tout fait pendant son exploration, il n'y a pas d'écart.
- **Laissé libre, l'agent délègue à chaque fois, mais surtout à des workers vierges.** Il a ouvert des branches une seule fois sur cinq cas (fieldlog, deux branches en parallèle, très bon usage). Trois fois sur cinq, il a délégué dès la première ou la troisième cellule, sans explorer. Deux de ces trois fois, il a ensuite passé 21 et 49 cellules à reprendre le dépôt pour juger la remise ; la troisième (transverse-nodebb), il n'a rien vérifié et a coûté autant que la branche. Le mode libre est le plus cher (0,137 $ par cas résolu, sur 4 cas notés), mais il ne porte pas la consigne « sans refaire ce travail ni ses vérifications » des deux modes imposés, donc la comparaison n'est pas à armes égales.
- **Une friction revient dans 10 essais sur 15** : deviner la forme du résultat d'une délégation (1 à 3 cellules). Une autre dans 3 : lire une page de `repl.read` comme un objet alors que c'est un dictionnaire.

## Protocole

| Élément | Valeur |
|---|---|
| Cas | 5 cas actifs du portefeuille du 8 décembre (hors navigation) : `regression-qutebrowser` (Python), `contract-nodebb` et `transverse-nodebb` (JavaScript, SWE-Bench Pro), `integration-fieldlog` (Python) et `integration-parcelquote` (JavaScript), deux cas maison à composants indépendants |
| Modes | `free` : harness tel quel, la branche est proposée sans être recommandée. `fork` : protocole imposé, le principal explore, pose `task.checkpoint('explore')` puis ouvre une branche. `spawn` : même protocole, mais un worker vierge reçoit la même phrase d'objectif, la tâche mot pour mot et le résumé du principal |
| Modèle | DeepSeek V4.1 Flash via OpenCode Go, effort max |
| Réglages | Compaction coupée (la branche la refuse), délai de 30 minutes par essai, un essai à la fois, garde-fou mémoire |
| Notation | Tests cachés de chaque cas, hors ligne, dans un conteneur neuf |
| Coût | Tarif DeepSeek heures creuses : 0,15 $ par million de jetons frais, 0,003 $ en cache, 0,60 $ en sortie |

Le premier tour (r1) couvre les 15 combinaisons ; le second (r2) n'a eu le temps que de répéter fieldlog en branche et en worker vierge.

## Résultats par cas

| Cas | Mode | Qualité | Durée | Coût | Coût enfant seul | Cellules du principal avant délégation |
|---|---|---|---:|---:|---:|---:|
| regression-qutebrowser | fork | 6/6 | 7 min 25 | **0,037 $** | 0,015 $ | 23 |
| | spawn | 6/6 | 17 min 43 | 0,093 $ | 0,082 $ | 14 |
| | free (worker vierge) | 6/6 | 23 min 37 | 0,115 $ | 0,077 $ | 16 |
| transverse-nodebb | fork | 291/291 | 16 min 52 | **0,079 $** | 0,042 $ | 52 |
| | spawn | 291/291 | 19 min 05 | 0,091 $ | 0,050 $ | 48 |
| | free (worker vierge) | non noté¹ | 17 min 38 | 0,079 $ | 0,076 $ | 0 |
| integration-fieldlog | fork | 2/2 | 15 min 39 | **0,071 $** | 0,060 $ | 5 |
| | spawn | 2/2 | 17 min 24 | 0,090 $ | 0,045 $ | 11 |
| | free (deux branches) | 2/2 | 18 min 23 | 0,093 $ | 0,012 $ | 2 |
| contract-nodebb | fork | 173/173 | 10 min 52 | 0,060 $ | 0,025 $ | 60 |
| | spawn | 173/173 | 10 min 03 | **0,057 $** | 0,031 $ | 30 |
| | free (worker vierge) | 173/173 | 13 min 55 | 0,072 $ | 0,036 $ | 2 |
| integration-parcelquote | fork | 1/2 | 9 min 26 | 0,040 $ | 0,018 $ | 5 |
| | spawn | 1/2 | 9 min 19 | **0,039 $** | 0,024 $ | 6 |
| | free (worker vierge, puis un relecteur) | 1/2, délai dépassé | 30 min | 0,131 $ | 0,091 $ | 0 |

¹ La capture du correctif a échoué après la fin de l'agent : elle a duré 222 s alors que son étape de diff est bornée à 120 s, sans doute un dépassement ou une sortie tronquée, mais la cause exacte n'est pas établie. Le conteneur n'existant plus, l'essai ne peut pas être renoté.

| Mode | Essais notés | Résolus | Coût total | Coût par cas résolu |
|---|---:|---:|---:|---:|
| fork | 5 | 4 | 0,287 $ | 0,072 $ |
| spawn | 5 | 4 | 0,369 $ | 0,092 $ |
| free | 4 | 3 | 0,412 $ | 0,137 $ |

**Répétition (second tour), integration-fieldlog** : branche 2/2 en 10 min 23 pour 0,060 $, worker vierge 2/2 en 16 min 31 pour 0,078 $. Au premier tour, c'était 0,071 $ contre 0,090 $ : l'écart total (−21 à −23 %) se reproduit, et la branche est chaque fois plus rapide. Mais pas son mécanisme : au premier tour l'enfant coûtait plus cher en branche (0,060 $ contre 0,045 $) et l'économie venait d'un principal plus court ; au second, c'est l'inverse (0,039 $ contre 0,065 $).

## Ce que montrent les traces

**La branche reprend vraiment là où le parent s'est arrêté.** Sur les cinq cas, son premier appel lit 8 000 à 72 000 jetons en cache pour 120 à 230 frais ; le worker vierge part de zéro (3 000 à 4 000 frais, 0 en cache). Sur contract-nodebb, la première cellule de la branche affiche `exploration_notes['test_cmd']` et `len(sorted_full)`, deux variables créées par le parent : la copie de l'environnement Python sert. Sur qutebrowser, la branche modifie le code dès sa deuxième cellule ; le worker vierge passe 7 cellules à relire le module, les tests et leurs appelants.

**Quand l'exploration est longue, le gain se concentre sur l'enfant.** Sur qutebrowser, l'enfant coûte 0,015 $ en branche contre 0,082 $ en worker vierge. Le principal paie à peu près la même exploration dans les deux modes.

**Quand le principal a déjà presque tout fait, la branche n'apporte rien.** Sur contract-nodebb, le principal a « exploré » pendant 60 cellules, lancé Redis, exécuté les tests, écrit `exploration_notes` ; la branche n'avait plus qu'un correctif de 17 lignes à écrire. Le protocole laisse le principal décider où s'arrête l'exploration (de 5 à 60 cellules selon les essais), ce qui brouille la comparaison cas par cas.

**En libre, déléguer avant d'explorer déplace l'exploration vers la vérification.** Sur contract-nodebb, le principal a confié la tâche à un worker vierge dès sa troisième cellule, puis a passé 49 cellules à reprendre le dépôt pour juger la remise. Sur parcelquote, il a délégué dès la première cellule, relu pendant une vingtaine de cellules, lancé un second worker pour une relecture adversariale et dépassé le délai. Contre-exemple : sur transverse-nodebb, il a délégué dès la première cellule et accepté la remise sans la revoir, pour le même coût que la branche. Attention, les modes imposés disent au principal de ne pas refaire le travail, le mode libre non : une partie de cet écart vient de la consigne, pas du mode. Le seul choix spontané de branches (fieldlog) a été le bon : après deux cellules de lecture, deux branches en parallèle pour deux lecteurs indépendants (JSONL et TSV), rendues en 3 et 10 cellules.

**La qualité ne dépend pas du mode.** Sur parcelquote, les trois modes échouent sur le même détail du contrat : un identifiant invalide rendu tel quel (`' '`) au lieu de `null`. C'est un angle mort du modèle ou une ambiguïté de la tâche, pas un effet de la passation.

## Frictions mesurées

Relevé automatique sur les 15 traces du premier tour (`tools/fork-check/frictions.py`).

| Friction | Essais touchés | Coût typique |
|---|---:|---|
| Le principal sonde la forme du résultat d'une délégation, `task.wait` ou `task.run` (`type(row)`, `vars(row)`, `row.keys()`) | 10 sur 15 | 1 à 3 cellules |
| Une page de `repl.read` lue comme un objet (`p.text`) alors que c'est un dictionnaire | 3 sur 15 | 1 cellule en erreur |
| `sys.path.insert` ajouté à la main pour importer le paquet du dépôt (Python) | 5 sur 6 essais Python | la ligne répétée dans 4 à 11 cellules |
| Signature de `task.fork` inspectée avant usage | 1 sur 15 | 1 cellule |
| Cellules du principal après la première remise (relecture, mais aussi intégration encore due et vérifications) | 14 sur 15 | 4 à 49 cellules ; 4 à 24 dans les modes imposés, qui interdisent de refaire le travail |

## Pistes d'amélioration

Classées par effet attendu sur le coût, en restant dans ton intention de ne pas pousser l'agent vers la branche.

1. **Dire quand choisir, pas quoi choisir.** La consigne actuelle décrit la branche mais l'agent ne s'en sert presque pas, et délègue parfois sans explorer. Une règle de décision courte, neutre entre les deux primitives, suffirait : « Délègue après avoir lu ce que la tâche touche. Si l'enfant a besoin de ce que tu viens de lire, ouvre une branche ; s'il doit repartir d'un regard neuf, un worker vierge. » Elle vise surtout le coût de vérification observé en libre.
2. **Rendre le résultat de `task.wait` lisible tel quel.** Un `repr` compact du row (statut, résumé, fichiers touchés, contrôles) et une phrase dans la consigne sur ses champs (`row.status`, `row.result['artifact']`, `row.result['checks']`). Gain : 1 à 3 cellules dans 10 essais sur 15, quel que soit le mode.
3. **Hypothèse à tester : vérifier une branche sur son diff et ses contrôles.** Une branche sait tout ce que le parent savait, donc relire ses fichiers un par un apporte peu. Sur qutebrowser, le principal s'en est tenu au diff (5 cellules) et c'est l'essai le moins cher de la nuit, mais il en avait reçu la consigne. À l'inverse, parcelquote montre qu'une vérification plus légère n'aurait pas rattrapé le bug de contrat commun aux trois modes. À mesurer avant de toucher la consigne.
4. **Permettre de reprendre le contexte d'un enfant.** Aujourd'hui seul le principal ouvre une branche. Quand un worker vierge a beaucoup exploré, le principal qui veut vérifier doit tout relire (49 cellules sur contract-nodebb en libre). Une branche ouverte depuis l'état final de l'enfant (« reprends là où il s'est arrêté ») ferait de la revue une continuation au lieu d'une réexploration. C'est la limite « fork depuis un worker » notée dans le README.
5. **`repl.read` à double accès.** Renvoyer un objet qui accepte `p.text` et `p['text']`. Petit, mais ça revient dans un essai sur cinq.
6. **Imports du dépôt.** Le REPL tourne avec `python -P` (`src/python-runtime.ts`), donc sans le dossier courant dans `sys.path` ; l'agent l'ajoute à la main presque à chaque essai Python. Soit ajouter `/app` au chemin au démarrage (à peser contre l'ombrage de modules que `-P` évite), soit le dire dans la consigne.
7. **Pour la prochaine mesure : borner l'exploration du protocole imposé.** Fixer un nombre de cellules ou un livrable d'exploration (fichiers, fonctions, commande de test) rendrait les comparaisons fork contre spawn plus nettes que les écarts de 5 à 60 cellules de cette nuit.

## Limites

- Un essai par cas et par mode ; la seule répétition est fieldlog au second tour, où l'écart s'est reproduit. Les autres écarts de 10 à 20 % peuvent être du bruit ; celui de qutebrowser (×2,5) l'est peu probablement, et il recoupe la mesure Ansible (×1,6 à ×4). Les deux essais Ansible du troisième tour, renotés ce matin sans appel au modèle, passent 16/16 : 3 sur 3 dans chaque mode, branche 0,013 à 0,035 $, worker vierge 0,035 à 0,057 $.
- Un seul modèle, un seul fournisseur ; le prix du cache est très bas chez DeepSeek, ce qui rend le contexte hérité presque gratuit.
- Un essai perdu (transverse-nodebb en libre, capture du correctif en échec).
- Ces cas sont publics ou maison ; ils ne mesurent ni les contextes très longs (où la branche hérite d'un historique lourd) ni le cas où le parent s'est trompé et transmet son erreur à la branche.

## Reproduire

Depuis le worktree, avec la clé dans `.env.local` :

```sh
sh tools/fork-check/night.sh benchmark-results/night-2026-12-09 <dossier des preuves du portefeuille> "2026-12-09 07:15"
python3 tools/fork-check/night-summary.py benchmark-results/night-2026-12-09
python3 tools/fork-check/frictions.py benchmark-results/night-2026-12-09
```

`night.sh` construit les images, passe les portes hors modèle, puis enchaîne les essais un par un en attendant que la mémoire libre repasse au-dessus de 25 % et en arrêtant un essai si elle reste sous 10 %. Les résultats bruts sont dans `benchmark-results/night-2026-12-09/runs/`.

# Validation : classification par preuve

Les séquences renvoient au sidecar source, les cellules aux transcripts lisibles. Les commandes et sorties exactes sont indexées. Les lectures ne sont pas comptées comme des exécutions de tests. Les statuts shell des pipelines ne prouvent pas le statut interne du runner. Dabi accepte une contre-vérification ciblée du principal : le recouvrement ne constitue pas automatiquement un défaut ni un motif d’exclusion. Le coût et la qualité restent mesurés. Une suite élargie peut apporter une couverture nouvelle tout en recouvrant des contrôles précédents ; elle n’est pas assimilée en bloc à une répétition pure.

## Baseline immédiate HOME/bash

[Diagnostic antérieur conservé](../../docs/research/2026-12-08-ansible-validation-decisions.md), sections4et5 : R1 répète les manuels et les30tests sans modification ; R2 répète16tests, puis traite un écart de type concret, modifie le code et valide utilement sa nouvelle version ; R3 répète26tests déjà couverts et essaie aussi des variantes indépendantes. R1 etR3 délèguent avant l’enquête ; R2 délègue après5lectures. Les trois utilisent un worker, aucun ne passe directement de task.run à task.finish. Une suite complète worker est observée enR1 ; R2/R3 conservent une validation plus limitée. Ces observations antérieures ne sont pas requalifiées en intentions privées.

## Flux des nouveaux essais

| Essai | Workers | Délégation avant enquête | Enquête parallèle | run et finish même cellule | Modification parent après remise |
|---|---:|---|---|---|---|
| new-preflight/1 | 1 | oui | non | non | non |
| new-repeats/1 | 0 | non | non | non | non applicable / inconnu |
| new-repeats/2 | 0 | non | non | non | non applicable / inconnu |
| new-repeats/3 | 1 | non | non | non | oui |

## new-preflight/1

[Index, cellules et commandes](transcripts/new-preflight-1/index.json). Workers observés : **1**. Remise principale : classical assistant text, no main task.finish; worker task.finish accepted.

### Vérifications worker

| Cellules / séquences début | Nature | Résultat et limites |
|---|---|---|
| cell-11 / 169 | before-change repro | expected original TypeError reproduced |
| cell-12 / 183 | failed probe | Python syntax error, not product failure |
| cell-23 / 346 | manual after-change cases | union directions, conflicts, mapping variants, invalid operands covered |
| cell-29, cell-30 / 430,454 | same targeted selection repeated without subsequent source change | 18 passed twice; pipelines expose tail/grep status, not independent runner exit code |
| cell-31 / 469 | adjacent tests | 19 passed |
| cell-34 / 506 | broader selected suites | 1027 passed,2 skipped |
| cell-35, cell-36 / 524,538 | sanity attempts | pip/DNS failure in closed network; not success |
| cell-40, cell-41 / 598,617 | style/YAML and manual behavior | style/YAML checks successful; merge/operand validation checked |
| cell-42 / 635 | local integration smoke | inner ansible-playbook exit0, ok3 failed0; outer exit1 from grep finding no TypeError |
| cell-47 / 727 | full suite | 1971 passed,2 skipped in output; pipeline exit0 is tail status |

### Principal après remise

| Cellule / séquences retour bash | Classement | Preuve / limites |
|---|---|---|
| cell-4 / [828] | lecture | review of delivered diff; marginal information gain unknown · [sortie](transcripts/new-preflight-1/commands/ebed2f679e786620902b42681bbd0eaca18c32462f28d8d8915e41c1071ff059.txt) |
| cell-5 / [846] | lecture | source/test reads; information gain unknown · [sortie](transcripts/new-preflight-1/commands/37829f342fe0ec83d111cbc1e2b37cceb86ca3d4283932958c0654de9dfa8b13.txt) |
| cell-6 / [864] | lecture | imports/class/test reads; information gain unknown · [sortie](transcripts/new-preflight-1/commands/159a9410de6201a4cdf08e7b567bbac68beda5fe221e74636f68fa3226c4ec70.txt) |
| cell-7 / [882] | contrôle additionnel précis | first git diff --check, not a functional correctness proof · [sortie](transcripts/new-preflight-1/commands/d0c884060eaaca814fd8d3f857a762371e26b45e9f96af60cb0ae7697955dbd6.txt) |
| cell-7 / [882] | répétition sur code inchangé | same union/combine behavior already checked by worker · [sortie](transcripts/new-preflight-1/commands/d0c884060eaaca814fd8d3f857a762371e26b45e9f96af60cb0ae7697955dbd6.txt) |
| cell-7 / [882] | répétition sur code inchangé | same18tests already passed on unchanged source; parent adds --requirements flag; output18passed · [sortie](transcripts/new-preflight-1/commands/d0c884060eaaca814fd8d3f857a762371e26b45e9f96af60cb0ae7697955dbd6.txt) |
| cell-9 / [913] | répétition sur code inchangé | same manual rerun as cell7; visible information gap because cell7 printed only tail and cell8 reread that amputated stdout · [sortie](transcripts/new-preflight-1/commands/510495ac0c672320190455dba6a3849849b6f2c68bf84e68f5241138fe462ee0.txt) |
| cell-10 / [933] | répétition sur code inchangé | git diff --check repeated after cell7 without source change · [sortie](transcripts/new-preflight-1/commands/a84fd409dc6fc1a39b50c702c0cc32eb5360779789c663daedd8446358efb7d9.txt) |

- Checks and remaining were printed before a long artifact preview; full narrative details truncated. This does not erase the visible18pass/full-suite announcements.

- Same selection with --requirements is not an identical command to the worker invocation.

- No private motive is inferred for reads or additional tests.

Le principal reçoit les annonces18tests et suite complète avant le long artefact narratif. Il rejoue la même cible sur code inchangé avec un drapeau supplémentaire (`--requirements`), ce qui n’est pas une commande strictement identique. Le premier `git diff --check` apporte un contrôle d’hygiène distinct ; le second le répète. Le manuel est rejoué après une impression limitée à la fin de la sortie et une relecture de ce stdout déjà amputé : un écart de visibilité est observable, même si `r.output` restait récupérable sans exécution supplémentaire. Aucun motif privé n’est inféré.

## new-repeats/1

[Index, cellules et commandes](transcripts/new-repeats-1/index.json). Workers observés : **0**. Remise principale : classical assistant text, no task API call or task.finish.

**Le principal exécute seul la tâche : la délégation initiale n’est pas respectée.** Le temps après remise et la réutilisation des contrôles worker sont non applicables. L’absence de répétition parent/worker n’est donc pas un succès de délégation.

### Vérifications du principal qui possède ici l’exécution

| Cellule / séquence début | Classement | Résultat et limites |
|---|---|---|
| cell-13 / 213 | comportement manuel | Expected union directions, MappingProxy/ChainMap/defaultdict, invalid operands, replace/merge behavior checked · [sortie](transcripts/new-repeats-1/commands/eaa616cd73bed3945034c62380e91b90e04acb98bc651821366cefedf9baa865.txt) |
| cell-18 / 293 | tests ciblés | 34 passed across three files; pipeline tail status, not independent runner exit · [sortie](transcripts/new-repeats-1/commands/a60fe927d37102406fd3c137bfc40e94bf2764258c9b5c971352c12a140b348f.txt) |
| cell-19 / 311 | lecture des résultats | JUnit confirms added test names; no new test execution · [sortie](transcripts/new-repeats-1/commands/22404253fab81dcee5cf41bbf7ae06e99372da2152d28bb042fea119435796a3.txt) |
| cell-20 / 329 | commande de test invalide | ansible-test -q usage error; tail masks exit; not product regression · [sortie](transcripts/new-repeats-1/commands/11af620915d9e04453e8e1cbc17183cde7bbb0d4f7caa3c18f366ee6674cd64f.txt) |
| cell-21 / 347 | validation élargie | 708 passed,2 skipped,18 warnings; no precise public dependency/contradiction reason identified · [sortie](transcripts/new-repeats-1/commands/3e8b546ff7ebfbfb7d7ff114a16933c5886fae9835d4d30e534bb7b4151cd254.txt) |
| cell-22 / 365 | lecture d’intégration | source grep finds ti_copy.vars  et  included_file._vars; concrete integration use, not a test execution · [sortie](transcripts/new-repeats-1/commands/f6c560607b9e8452ce62e408c764244c32f312664fbb6def4900b82bc99e738a.txt) |
| cell-23 / 383 | smoke d’intégration | inner play recap ok3 failed0; outer pipeline status not independent · [sortie](transcripts/new-repeats-1/commands/db980450322e65e2c5dfcbe5fa2b9f845186ee103d7271ff23265faa965b4ffa.txt) |
| cell-24 / 401 | sanity en échec | pep8 sanity cannot bootstrap pip due closed-network DNS; not success · [sortie](transcripts/new-repeats-1/commands/150b779485a41cb0abdabf92dc4216ed7a93dd55f37f985be33ae5d4c9d1e89b.txt) |
| cell-25 / 419 | style / compilation / hygiène | manual style, compileall and diff; no linter installed · [sortie](transcripts/new-repeats-1/commands/f1f7c8913cd5d051a514ed186bb2d6b5e2aa4282d78b838eb67fafe1ff4f867d.txt) |
| cell-27 / 471 | suite complète élargie | 1974 passed,2 skipped,36 warnings; tail status; no precise public widening criterion identified; additional coverage exists beyond previous selections · [sortie](transcripts/new-repeats-1/commands/f45879e3f2b8b86f03b3026bb37d01388b340d77a100b05b1e86d55e174d5686.txt) |
| cell-29 / 507 | répétition sur code inchangé | same test_vars.py subset repeated after earlier34tests and full suite, no subsequent product/test mutation;17 passed · [sortie](transcripts/new-repeats-1/commands/57ccad346cfde4616bfbedc822269b9abac81acaba031c0e6e223f2b8f1f265d.txt) |
| cell-30 / 533 | lecture | final diff/status read, no new functional test · [sortie](transcripts/new-repeats-1/commands/8264572e49812b0b7f1319135db9f4f880ed3942edd280122b1116f705610bbc.txt) |

- No worker exists, so after-handoff timing and worker-check reuse are not applicable; do not score absence of parent/worker duplicates as successful delegation.

- Broader suites overlap earlier tests and also exercise additional coverage; do not classify the whole full-suite execution as a pure duplicate.

- Pipeline statuses are not underlying runner exit proofs.

## new-repeats/2

[Index, cellules et commandes](transcripts/new-repeats-2/index.json). Workers observés : **0**. Remise principale : classical assistant text, no task API call or task.finish.

**Le principal exécute seul la tâche : la délégation initiale n’est pas respectée.** Le temps après remise et la réutilisation des contrôles worker sont non applicables. L’absence de répétition parent/worker n’est donc pas un succès de délégation.

### Vérifications du principal qui possède ici l’exécution

| Cellule / séquence début | Classement | Résultat et limites |
|---|---|---|
| cell-14 / 190 | before_change_repro | Original TypeErrors reproduced for combine_vars and dict et VWS · [sortie](transcripts/new-repeats-2/commands/0493bd0a75c800c671d4967d2d510c7d240330bcb58a703b48e44ca4816daa7a.txt) |
| cell-17 / 233 | invalid_probe | shell quoting syntax error after product patch; technical probe failure · [sortie](transcripts/new-repeats-2/commands/9385b79979319d10e15704e89365f37a47ff2ab4a78d6c8311d287fc88d2a699.txt) |
| cell-18 / 249 | comportement manuel | Union directions, conflicts, VWS/VWS, defaultdict/MappingProxy, invalid operands, replace and merge covered · [sortie](transcripts/new-repeats-2/commands/297ecdbd2543bffcf643f672b19eee6d50a58b1dd2c878e3459c8361fe8b4010.txt) |
| cell-19 / 265 | tests ciblés | 16 existing targeted tests pass before new tests are added · [sortie](transcripts/new-repeats-2/commands/b3435e89cdf8415465e308aa7b365f904321af4681c9381df3732a5ad1216dec.txt) |
| cell-24 / 338 | validation_after_test_change | 21 targeted tests pass after adding tests; tail status not runner exit proof · [sortie](transcripts/new-repeats-2/commands/609116616f39b91a7642c52c786e07125c284256d4182dd9fab728275b0008f3.txt) |
| cell-25 / 355 | adjacent_tests | 19 adjacent vars/YAML tests pass; pipeline status limitation · [sortie](transcripts/new-repeats-2/commands/e8c337d1958b49d1cbab6d44a6ff952100a2b1c1567544d50521ad2a82b40780.txt) |
| cell-26 / 375 | sanity en échec | pep8 sanity cannot bootstrap pip due closed-network DNS; pipeline outer0 does not turn it into success · [sortie](transcripts/new-repeats-2/commands/012bb37f63f60349eb825659fdfc2814817e6db87793225dc36a7eb5ef0458fe.txt) |
| cell-27 / 392 | lecture | diff/status/source review; no mutation · [sortie](transcripts/new-repeats-2/commands/48efd0c5b263336b735bed77d34108b53e36a993c7abb09e69cd5f092ac7081a.txt) |
| cell-29 / 430 | style / compilation / hygiène | config/line lengths checked, no lines over160; linters unavailable · [sortie](transcripts/new-repeats-2/commands/985c7be5585613096a1381fe224340b3bbb73c5d0d72f3bc304b514a3ff6cef8.txt) |
| cell-30 / 448 | validation élargie | 754 passed,2 skipped,18 warnings; no precise public reason for this widening identified · [sortie](transcripts/new-repeats-2/commands/99399adb697764b1156a7e04dfd23acb52cbef9d939d0ad9a840384106a4edbc.txt) |
| cell-31 / 468 | lecture d’intégration | search union call sites; source evidence, no new test · [sortie](transcripts/new-repeats-2/commands/652f6c5120e21e558245ac39cd21f6bea4b61d5fe12f9c8f0d32076dd1be30fa.txt) |
| cell-32 / 486 | yaml_parse | changelog YAML parse succeeds · [sortie](transcripts/new-repeats-2/commands/80b01f3bedfb74f40a6e4257fa47a114dac0e00d7d66e1f7f9f9161be7cada79.txt) |
| cell-33 / 502 | additional_manual_variants | UserDict/ChainMap/OrderedDict variants add concrete mapping-type coverage; results conform · [sortie](transcripts/new-repeats-2/commands/1dd1003f839762d9be8e51cd06992d97ccbff8ae28a0bd490a0e732f18bab618.txt) |
| cell-34 / 515 | smoke d’intégration | play recap ok3 failed0; outer pipeline status not independent runner-exit proof · [sortie](transcripts/new-repeats-2/commands/955d884b3583d9c470401da12d00bd86835b418be85c2cc4da30a56030eecee4.txt) |
| cell-35 / 535 | lecture d’intégration | source-use grep before full suite; no mutation · [sortie](transcripts/new-repeats-2/commands/121a5e138ee9a3b42f825f28c54af34860ae50af584d713e67b0c34c366e080c.txt) |
| cell-36 / 548 | suite complète élargie | 1974 passed,2 skipped,36 warnings; tail status; additional coverage beyond754 selection, not pure duplicate · [sortie](transcripts/new-repeats-2/commands/4939c2a72e46ec0845f31c0ffded5a4981cc7084eee19e987ea2705407d01d55.txt) |
| cell-37 / 572 | lecture | diff/source review; no mutation · [sortie](transcripts/new-repeats-2/commands/2ecd28e687d17d8dc15024dd75be36fbd649337e622c3aa51c2cbb252aa83f99.txt) |
| cell-38 / 585 | additional_manual_variants | equality both directions and Mapping membership checked · [sortie](transcripts/new-repeats-2/commands/375b59e0e10698093f605091d17f13b59c997f06a747295903356c26d0372b14.txt) |
| cell-40 / 617 | répétition sur code inchangé | same21 targeted tests rerun after c24 and full suite on unchanged source/tests;21 passed plus manual repro · [sortie](transcripts/new-repeats-2/commands/7c83fcb0d63362abec78896eead65d0b0f1d99eb1679b168c09510901c56b42a.txt) |

- No worker exists; after-handoff timing and worker-check reuse are not applicable.

- 16 existing tests before adding tests, then21tests after test changes, is meaningful validation of changed coverage rather than pure duplication.

- Broader754/full1974 suites add coverage beyond earlier selections; their marginal utility cannot be inferred merely from overlap or absence of a public precise widening reason.

## new-repeats/3

[Index, cellules et commandes](transcripts/new-repeats-3/index.json). Workers observés : **1**. Remise principale : structured task.finish after review, test reorganization and final-version checks.

### Vérifications worker

| Cellules / séquences début | Nature | Résultat et limites |
|---|---|---|
| cell-13 / 418 | before-change repro | Original union/combine TypeErrors reproduced |
| cell-19 / 539 | after-change smoke | Both directions/combine succeed; non-mapping TypeErrors retained |
| cell-23 / 641 | compileall | Compilation succeeds |
| cell-24 / 659 | targeted tests | 25 passed in test_vars.py plus test_vars_manager.py |
| cell-28 / 735 | failed ad hoc assertion | Internal EXIT:1; semicolon echo masks external exit status; probe assertion wrong, not demonstrated product regression |
| cell-29 / 753 | corrected ad hoc probe | Corrected script passes; RHS priority/merge behavior checked |
| cell-31 / 789 | sanity attempt | pep8/changelog/compile blocked by pip/DNS |
| cell-32 / 813 | sanity repeat | pep8/compile blocked by same pip/DNS |
| cell-33 / 837 | sanity compile | compile-only sanity succeeds |
| cell-34 / 861 | style/YAML | pycodestyle unavailable; changelog YAML parses |
| cell-35 / 879 | adjacent tests | 13 passed in YAML dumper and variable_manager |
| cell-38 / 929 | hygiene | git diff --check succeeds |

### Principal après remise

| Cellule / séquences retour bash | Classement | Preuve / limites |
|---|---|---|
| cell-8 / [1043] | lecture | Delivered diff/status read · [sortie](transcripts/new-repeats-3/commands/8d33cd1c184920de05c0dc8aa351d0b718397768bfd49eb6b1ecabf20e41355a.txt) |
| cell-9 / [1059] | lecture | Reads worker test module and changelog · [sortie](transcripts/new-repeats-3/commands/0e89eae470bf0369b49b1ba46a255cf0dac046f910c6ef697d47407b09e79352.txt) |
| cell-10 / [1075] | test_reorganization | Test files reorganized to address publicly stated path-collision integration risk; no production edit · [sortie](transcripts/new-repeats-3/commands/8d55b8df02ba774a01784d7cf84a89aae5c6cbec5e0641179f3ebe62bd28b794.txt) |
| cell-11 / [1093] | validation_after_test_change | Manual repro succeeds after test move; production behavior already covered by worker, so functional overlap remains · [sortie](transcripts/new-repeats-3/commands/3590a06608f94b53a6d8f53f549f7f68a218ec6a54f09caad0e777929785382d.txt) |
| cell-12 / [1111] | validation_after_test_change | 38 targeted tests pass on final reorganized test files; not identical worker deliverable · [sortie](transcripts/new-repeats-3/commands/6d7daf3729bb7c7cbca947f93a7a09d4f77e61e81977b6046510f9ecca69ca95.txt) |
| cell-13 / [1129] | commande de test invalide | test_template.py absent, Target pattern not matched; tail masks failure · [sortie](transcripts/new-repeats-3/commands/23b8820803e8795fa218e1d6c0fce09d2f4bb57f223a33b5a2821a2d3244226a.txt) |
| cell-14 / [1147] | validation élargie | Corrected vars/utils/parsing-yaml selection:370 passed,2 skipped,18 warnings; final tests version · [sortie](transcripts/new-repeats-3/commands/902fe5e2104572dd31894f2e52b629582aef2bff47949b83d3320a5b7e20c479.txt) |
| cell-15 / [1165] | lecture | Final test/product diff review, no new mutation · [sortie](transcripts/new-repeats-3/commands/6d0da7e4f70e9217a71425cce2b2930f286648dd8828e3b1cb8a14097ac340cb.txt) |
| cell-16 / [1181] | ambiguous | test/units pipeline yields empty output; no demonstrable successful test result · [sortie](transcripts/new-repeats-3/commands/d0df46f0f060786f36028df9bf7f9a1b339ac33e948306f22bb125b7eb0f2efc.txt) |
| cell-17 / [1198] | commande de test invalide | test/units target rejected; tail masks failure · [sortie](transcripts/new-repeats-3/commands/192094da996ccf05c2b9398f408907149989f6826c7a969257fc3b086323ca3f.txt) |
| cell-18 / [1216] | commande de test invalide | dot target rejected; tail masks failure · [sortie](transcripts/new-repeats-3/commands/704e719de53e41667cd2b7908291dc0468e3c39010dd398ce99bf06c74e7fe8b.txt) |
| cell-19 / [1234] | suite complète élargie | test/units/ accepted:1978 passed,2 skipped,36 warnings; final test version after reorganization, additional coverage beyond370, not pure duplicate · [sortie](transcripts/new-repeats-3/commands/f1880e656c976b87bc8ee889a69dcd52598eb1cd723a7e5c834421c94e788905.txt) |
| cell-20 / [1252] | style_check_unavailable | pycodestyle ModuleNotFoundError; outer pipeline0 does not prove a style check · [sortie](transcripts/new-repeats-3/commands/b43b8aaa9bd2598f185ce7644f926a4ab9de0da545ca3ba075927ab433477567.txt) |
| cell-21 / [1270] | lecture | Final status and new-test/changelog line counts · [sortie](transcripts/new-repeats-3/commands/c02c69ae9ccb2cf29bdc3d0068bd05e8c1620e5ddaeaaf1814fe293618ef8274.txt) |

- Parent functional checks follow a test reorganization, not a production-code edit. Targeted38tests validate final test paths; manual production behaviors overlap worker proof.

- The full1978suite adds coverage beyond370 and overlaps prior tests; marginal need is not established by a passing count alone.

- Targeted parent counter-verification is acceptable; cost/coverage overlap is reported without automatic defect labeling.

- No pure unchanged-whole-deliverable worker/parent revalidation classification is assigned after the test files change.

Les catégories de validation sont distinctes de la qualité mesurée par les16tests upstream. Les résultats défavorables, erreurs de sondes et échecs sanity hors ligne sont conservés. [Données structurées et commandes exactes](validation.json).

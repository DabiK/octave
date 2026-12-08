# Attribution du pilote code

RepoQA release `2024-04-20`, commit `e6728df0ffcd912173dce77de9a2aeaa2687f033` :
[evalplus/repoqa_release](https://github.com/evalplus/repoqa_release/tree/e6728df0ffcd912173dce77de9a2aeaa2687f033),
Apache-2.0. Licence dans `cases/repoqa-black/DATASET-LICENSE`.
Les 28 fichiers Python viennent du champ `content` de `psf/black`, commit
`f03ee113c9f3dfeb477f2d4247bfb7de2e5f465c`, MIT, copyright Łukasz Langa ;
licence dans `cases/repoqa-black/BLACK-LICENSE`. Aucun fichier source n'a été
modifié. L'extraction du premier needle, le prompt fichier et le grader AST sont
des adaptations locales ; aucun code du scorer BLEU officiel n'est repris.
Le champ AST SHA historique a été calculé sous Python 3.14 ; la correction
parse candidat et référence avec le même interpréteur et n'utilise pas ce hash
pour comparer des versions différentes de l'AST Python.

SWE-bench Pro V2 : [Scale AI](https://github.com/scaleapi/SWE-bench_Pro-os/tree/66f92766bba642462d4bbe5479e83f91f9211862/v2),
commit `66f92766bba642462d4bbe5479e83f91f9211862`, MIT (Scale AI 2026),
licence copiée dans `swe-pro-v2/LICENSE`. Instructions, solution et vérificateur
du seul cas Ansible retenu sont inchangés. Ils restent séparés du candidat.
Le dépôt Ansible de l'image conserve sa licence GPL-3.0 (`/app/COPYING`) et
ses notices. L'image n'est pas redistribuée dans ce projet ; elle est épinglée
par digest public GHCR. Le protocole local réduit l'historique candidat et
utilise les quatre outils natifs, avec ses propres budgets ; aucun score
officiel SWE-bench Pro n'est revendiqué.

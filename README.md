# Harness — livraison Ansible du 8 décembre 2026

Point de sauvegarde initial de la livraison « Validation déléguée ».
Les trois répétitions Ansible et le préflight séparé sont résolus, 16/16 chacun.

Les 74 fichiers du gel livré sont repris octet pour octet. Les fichiers de
support nécessaires au build et aux tests proviennent de la copie de mesure
isolée ; les trois tests TUI historiques sont restaurés depuis leurs sauvegardes
concordantes. Le manifeste détaille cette reconstruction. Les modifications
REPL et TUI postérieures ne font pas partie de cette version.

## Utilisation

Node.js 24 ou supérieur et Python sont nécessaires.

```sh
npm ci
npm run setup:python
npm run typecheck
npm run build
npm run check:runtime-source
npm run chat
```

Configurer localement OPENCODE_GO_API_KEY dans .env.local pour les appels réels.
Les journaux et environnements locaux sont ignorés par Git.

## Preuves

- [Récap](benchmark-results/codebench-delegation-prompt-comparison-2026-12-08/recap.md)
- [Rapport](benchmark-results/codebench-delegation-prompt-comparison-2026-12-08/report.md)
- [Provenance du point de sauvegarde](docs/validation/ansible-2026-12-08/snapshot.json)
- [Gel livré](docs/validation/ansible-2026-12-08/freeze.json)

Les rapports et manifestes sélectionnés sont versionnés explicitement. Les
traces volumineuses restent dans l'archive locale evidence.tar.gz à l'emplacement
indiqué par archive.json ; son SHA-256 est conservé. Cette archive n'est pas
embarquée dans le commit. Les liens vers des artefacts non versionnés nécessitent
les archives locales, et les images Docker ne sont pas incluses.

Les corpus et références du comparateur sont conservés avec leurs licences pour
l’évaluation hors candidat. Les règles de construction excluant corrigés et
verifiers des images agents restent celles du gel livré.

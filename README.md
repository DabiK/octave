# Harness

Agent de code avec un environnement Python persistant et un outil python_repl.
Cette version fixe le runtime utilisé par la campagne de code du 8 décembre 2026.
Elle inclut les consignes de composition REPL et un mode sans sous-agents.

## Démarrer

Node.js 24 ou supérieur et Python sont nécessaires.

```sh
npm ci
npm run setup:python
npm run chat
```

Configurer OPENCODE_GO_API_KEY dans .env.local pour les appels réels.

```sh
npm --silent start -- --subagents off "demande"
npm run chat -- --subagents off
```

Le mode normal reste le défaut. Le mode solo retire les consignes et façades
de délégation et refuse les appels internes de sous-agents côté hôte. Python,
bash, la remise et la compaction restent disponibles.

## Versions et preuves

- [Contrat du mode solo](docs/research/2026-12-08-subagents-policy.md)
- [Provenance du runtime utilisé par le benchmark](docs/validation/portfolio-runtime-2026-12-08/README.md)
- [Livraison historique Ansible](benchmark-results/codebench-delegation-prompt-comparison-2026-12-08/recap.md)

Les sources du nouveau comparateur multi-cas, les résultats live et les archives
volumineuses restent dans les dossiers locaux de campagne ; cette sauvegarde
versionne le runtime produit sans intervenir sur les mesures en cours.

# Consignes pour travailler dans ce dépôt

Octave donne à un agent Pi un seul outil, `python_repl`, et le laisse déléguer à des workers. Ces consignes valent pour tout agent qui modifie ce dépôt ; Octave les charge aussi quand il travaille ici.

## Commandes

- `npm run setup:python` une fois : crée `.venv/` (CPython 3.14.2 et `dill`, via `uv`).
- `npm run check` avant chaque commit : typecheck, tests, puis lien scénarios-tests. Les tests lancent de vrais kernels Python mais n'appellent ni réseau ni modèle. Lancez une seule suite à la fois sur la machine : deux suites en parallèle font échouer les tests de délai. Un échec qui se reproduit sur une suite lancée seule est réel.
- Le harnais (moteur, session, lanceur, Python) se teste par des tests unitaires et d'intégration `node:test`, sans Gherkin.
- `features/*.feature` ne décrit que les interfaces (page web, TUI), en Gherkin français. Chaque `Scénario:` a un test `node:test` actif (ni `skip` ni `todo`) dont le titre littéral est exactement le sien ; `node scripts/check-features.ts` le vérifie.
- `npm run chat` (TUI), `npm run gui` (interface web) et `npm start -- "demande"` appellent un vrai modèle : ils coûtent et ne servent pas de test.

## Architecture

- `src/cli.ts` → `AgentSession` (`src/session.ts`) → agent Pi + `python_repl` (`src/repl-tool.ts`) → kernel Python, un par agent.
- Les interfaces observent sans piloter : `onAgent` (événements Pi) et `onTrace` (événements de l'hôte).
- `gui/` est l’interface web : `protocol/` (client sans interface) → `store/` (réducteur des trames) → `views/` (Preact, ne lisent que le store). `gui/server/` la sert en local. Voir `docs/interface-web.md`.
- `SessionLog` (`src/session-log.ts`) écrit `events.jsonl` (`schemaVersion` 1). Un ajout doit rester lisible par les lecteurs existants.

## Règles

- Des primitives, pas des règles : n'imposez aucune politique (validation de plan, bornes de travail) dans le harnais. Exposez une capacité que l'agent ou le dépôt choisit d'utiliser.
- Le journal ne garde jamais de secret, de sortie Python, de valeur d'espace partagé ni de pensée privée. Il garde des noms, des versions, des tailles, des compteurs, et des extraits bornés et masqués (`excerpt`) des messages et du code des cellules.
- Aucune lecture de l'authentification globale de Pi ou de Codex.
- Toute correction ou fonctionnalité arrive avec un test hors réseau qui échouait avant elle.
- Textes visibles, documentation et messages de commit en français ; identifiants de code en anglais.
- Commits : `type: phrase à l'infinitif` (`feat`, `fix`, `docs`, `test`, `bench`, `chore`), un sujet par commit.

## Relecture

- Chaque changement est relu par un relecteur distinct avant fusion. Le relecteur reçoit le diff, le critère de validation et ces consignes, pas le résumé du développeur.
- Une PR par lot. Sa description donne le critère, les vérifications lancées et leur résultat.

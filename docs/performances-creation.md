# Création d’une session locale

Mesures sur macOS 26.3 (arm64, 18 cœurs logiques), Node 24.15.0, Python 3.14.2 et Pi 1.11.0.
Comparaison de `46f961a95` avec le chargement ciblé des ressources dans `src/agent-resources.ts`.
Les temps sont des médianes en millisecondes, pas des seuils de CI.

| Depuis le navigateur | Moteur prêt avant → après | Interface utilisable avant → après |
|---|---:|---:|
| Ouverture avec projet | 434 → 327 | 468 → 364 (chat) |
| Ouverture sans projet | 437 → 324 | 469 → 356 (choix du dossier) |
| Validation après choix du dossier | 448 → 339 | 466 → 363 (chat) |
| Validation depuis un projet ouvert | 449 → 340 | 466 → 364 (chat) |
| Bouton + du dossier dans la barre latérale, projet déjà ouvert au départ | 447 → 337 | 465 → 350 (chat) |

## Protocole

- Alterner l’ordre avant/après et avec/sans projet. Quatre répétitions de chaque parcours par version, en série sans autre suite locale. Charge système moyenne sur une minute comprise entre 3,1 et 3,4. Profils et journaux neufs, petit dossier contenant un `AGENTS.md`, mêmes dépendances et même page construite. Aucun cache de compilation Node forcé ni préchauffage. À froid signifie ici **aucun moteur**, pas un redémarrage de la machine ou une purge du cache disque.
- Chromium piloté par Playwright, `startGuiServer` et `Engines` locaux, vrais processus Node et Python. Bots et serveurs distants simulés. Un lien local ouvre la fenêtre de test via `Engines.open` puis redirige vers `mintLink`. Mesurer de l’origine temporelle de la navigation jusqu’à la première image avec `#message` visible et modifiable ou le choix du dossier actif. Le serveur web et le navigateur tournent déjà ; ces temps excluent le lancement d’Electron.
- À chaud, cliquer sur « New session » puis valider sans texte, ou choisir le dossier avant de valider si aucun projet n’est ouvert. Cliquer ensuite sur le + du dossier. Mesurer du clic de création à la première image sur la **nouvelle** route avec `#message` modifiable. Chronométrer séparément `Engines.start` jusqu’au retour de l’identifiant après `engine.ready`. Le premier clic qui ouvre simplement le formulaire prend environ 16 ms dans les deux versions. Sur les 16 créations à chaud par version, le chat passe de 465 à 357 ms (−23 %).
- Aucun envoi. La sonde d’accès avec clé synthétique est interceptée hors ligne ; l’état « non vérifié » est conservé. Ni latence du fournisseur ni délai du premier jeton mesurés.

## Où le temps est gagné

Deuxième série hors navigateur : six paires par parcours et par version. Avec des repères temporaires dans le moteur, le temps à chaud jusqu’à `main` reste à 151–152 ms. Entre le début de `loadAgentResources` et la disponibilité des fonctions Pi : **170 → 51 ms**. Python annonce sa disponibilité en 72–75 ms après lancement, en parallèle. Attendre les deux prend 194 → 88 ms, pas la somme des deux. La vérification d’accès simulée prend moins de 1 ms. Le moteur complet passe de 431 à 323 ms à chaud et de 429 à 322 ms à froid.

Pi réexporte les mêmes fonctions depuis deux modules. Le test `tests/agent-resources.test.ts` vérifie leur identité et l’absence de chargement de l’index général au démarrage, sans chronométrage. Ces chemins ne sont pas publics : repli sur l’index si les fichiers ou les exports attendus manquent. Les usages ultérieurs de l’index (par exemple la compaction) peuvent payer le reste du chargement à leur premier appel.

Le cache privé Node a été écarté : dans un essai exploratoire (deux paires), le publier avant la fin du premier moteur pour en faire profiter le suivant coûtait environ 185 ms à froid à lui seul. Attendre la sortie du processus ne couvre pas les sessions simultanées. Le moteur sans dossier reste distinct : il sert notamment la connexion et les réglages ; il ne peut pas devenir le moteur d’un projet sans changer son répertoire, son contexte et son journal.

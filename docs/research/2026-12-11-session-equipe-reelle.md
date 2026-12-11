# Une vraie session d'équipe enregistrée (lot D5)

Date : 2026-12-11. Session `e9a22442-8d47-47e1-8675-ff00844ebce8`, journal dans
`tests/fixtures/e9a22442.events.jsonl.gz` (287 événements).

## Protocole

- Code : worktree détaché sur `origin/main` 62140216d (après D4), sans modification.
- Modèle : `openai/gpt-6.2-sol`, effort `max`, par la connexion ChatGPT d'Octave (`~/.harness`). Les clés
  `OPENAI_API_KEY`, `OPENCODE_API_KEY` et `OPENCODE_GO_API_KEY` sont retirées de l'environnement.
- Tâche : la fixture du banc coopératif (`tools/team-cooperation-bench.py`, graine 6149), consigne `octave-0`,
  suivie de consignes d'enregistrement : un espace partagé `suivi` ouvert en écriture aux deux workers, le repère
  `apres-equipe` après leur fin, puis le fork `verif` né de ce repère, qui relit le résultat et l'atteste dans
  `suivi`. Consigne complète : `2026-12-11-session-equipe-reelle.prompt.txt`.
- Lancement : `node src/cli.ts "<consigne>"` depuis le dossier de la fixture, journal dans un dossier temporaire.

## Résultats vérifiés

- Tâche juste sur tous les critères du banc : sept contrôles dans l'ordre, sous-total, message utilisé, total,
  barrière d'envoi.
- Statuts : reader, sender et verif `done`, sans relais par le principal ; session `finished`.
- Durée : 6 min 0 s. 25 réponses du modèle : 39 477 jetons d'entrée, 130 560 lus en cache, 15 228 en sortie
  (dont 9 884 de raisonnement). Coût estimé par Pi à partir de sa grille de prix (`totalFromProvider` à faux sur
  les 25 réponses) : 0,244 $ (principal 0,082, reader 0,104, sender 0,039, verif 0,020). Rien n'est facturé à l'appel :
  l'accès passe par l'abonnement ChatGPT ; c'est l'équivalent au tarif de l'API.
- Le journal contient chaque élément attendu par D4 et la ville : deux spawns et un fork avec base et droits,
  le repère, six dépôts avec cellule et taille, le message à l'envoi et à la livraison, trois avis d'équipe,
  l'usage et le coût de chaque réponse, les variables de chaque worker à sa fin. Aucune compaction : la session
  est restée loin du seuil.
- `npm run city` en tire une ville de 4 agents, 24 cellules et 25 appels.

## Observation

Reader a reçu l'avis d'arrivée du message à 127 s, puis un rappel, mais ne l'a lu qu'à 231 s, après l'avis de
fin : la remise différée de `task.finish` l'a obligé à le lire avant de terminer, et il l'a bien utilisé. Sans
cette barrière, le total aurait été faux.

## Limites

- Une seule exécution : ni la justesse ni le coût ne sont une moyenne.
- Le journal contient des chemins locaux (dossier de la fixture, chemins écrits par le modèle dans ses
  cellules). Le dépôt est privé.
- Aucune compaction ni refus de compaction dans cette session : ces événements restent couverts seulement par
  les tests hors réseau de D4.

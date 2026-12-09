# Fidélité de la demande et effort d'exploration

## Incident observé

La demande « etudie moi la structure de projet linguanomad V3 qui est dans mon folder document » a duré 59 min 53 s dans la session `4612bc4e-3a2a-441e-bc66-fead4562834c` du 9 décembre 2026. Le principal a produit une mission en neuf volets, avec un rapport cible de 300–500 lignes. Un worker a exécuté 403 appels modèle et 403 outils pendant 58 min 07 s.

Le journal local `.harness-state/sessions/4612bc4e-3a2a-441e-bc66-fead4562834c/events.jsonl` (non versionné) permet de mesurer :

| Activité du worker | Temps observé |
| --- | ---: |
| Du début de chaque appel modèle à la fin de sa réponse | 38 min 15 s |
| Mesures récursives de taille, dont les worktrees et les dépendances (ligne 4232) | 7 min 01 s |
| Recherche récursive des CLAUDE.md sans prune (ligne 6240) | 10 min 46 s |
| Autres outils | 2 min 05 s environ |

386 outils durent moins d'une seconde. L'inventaire est ensuite partiellement refait sur `origin/main`, puis le rapport est corrigé par petites étapes. Une première remise échoue ; le message exact de l'erreur est omis du journal. Les temps modèle incluent attente fournisseur, raisonnement et génération : leur répartition n'est pas disponible.

## Codex

Sources officielles consultées le 9 décembre 2026 :

- [Guide de prompting, exploration et lectures en lots](https://developers.openai.com/cookbook/examples/gpt-5/codex_prompting_guide#exploration-and-reading-files) : préparer les lectures connues ensemble, les grouper, garder une séquence lorsqu'une observation détermine vraiment la prochaine lecture.
- [Prompt CLI GPT-5.2, commit 2a2254ef](https://github.com/openai/codex/blob/2a2254ef8be259c1048d78068eac7c7de47f6b3c/codex-rs/core/gpt_5_2_prompt.md#L244-L252) : recherches avec `rg`, appels indépendants en parallèle. Le même fichier recommande des vérifications ciblées et de préserver le périmètre de la tâche.

Ces consignes ne constituent pas une garantie mécanique contre une longue enquête. Les prompts diffèrent selon les modèles et les surfaces ; le fichier cité est une implémentation précise, pas la preuve du prompt de toutes les versions de Codex.

## OpenCode

Context7 a résolu `/anomalyco/opencode`, puis fourni une lecture sur les garde-fous d'exécution. Les éléments suivants ont été vérifiés directement dans les sources au commit `7b3f87e45dc02fd45b796b5176fd42247b6b3e6a` :

| Protection | Source et portée |
| --- | --- |
| Recherche bornée en temps et en résultats | [`tool/search.ts`](https://github.com/anomalyco/opencode/blob/7b3f87e45dc02fd45b796b5176fd42247b6b3e6a/packages/core/src/tool/search.ts#L21-L33) demande un résultat de plus pour signaler la troncature et applique un délai. |
| Valeurs par défaut des recherches | [`filesystem.ts`](https://github.com/anomalyco/opencode/blob/7b3f87e45dc02fd45b796b5176fd42247b6b3e6a/packages/core/src/filesystem.ts#L68-L69) : 100 résultats, 30 secondes. Cela concerne ces outils de recherche, pas tout code arbitraire. |
| Plafond d'étapes configuré | [`runner/llm.ts`](https://github.com/anomalyco/opencode/blob/7b3f87e45dc02fd45b796b5176fd42247b6b3e6a/packages/core/src/session/runner/llm.ts#L307-L327) : si `agent.info.steps` est défini et atteint, la requête finale utilise `toolChoice: "none"` et demande une restitution textuelle. Ce chemin n'impose pas de plafond lorsque `steps` est absent. |
| Éviter la répétition de recherches déjà utiles | [`system-prompt/trinity.txt`](https://github.com/anomalyco/opencode/blob/7b3f87e45dc02fd45b796b5176fd42247b6b3e6a/packages/core/src/plugin/system-prompt/trinity.txt#L83-L87) : consigne de réutilisation et de progression. Ce prompt spécialisé n'est pas nécessairement celui de DeepSeek. |

Les résultats de recherche pointaient aussi vers un ancien `packages/opencode/src/session/processor.ts` et son détecteur `doom_loop`. Ce chemin retourne 404 sur le `dev` actuel ; il ne sert donc pas de preuve du runner actuel. Détecter des appels strictement identiques ne suffirait de toute façon pas à reconnaître les centaines de petites vérifications différentes de cet incident.

## Changements retenus

1. Une politique commune dans `src/agent-instructions.ts` précise le périmètre, la progression de la recherche, les exclusions de descente, le maintien sur le checkout demandé et le regroupement des opérations prévisibles dans le REPL.
2. Le principal privilégie `task.run()` pour une demande entière. Pour une mission reformulée, l'hôte transmet au nouvel enfant le texte utilisateur source exact comme donnée de référence ; les descendants reçoivent la même source du tour. Une demande déjà transmise verbatim n'est pas dupliquée. Les forks conservent leur historique.
3. La façade `bash` accepte `timeout=` en secondes. L'expiration annule l'attente vendor et nettoie le groupe avant de rendre une erreur récupérable. Les consignes demandent ce délai pour les recherches. Aucun vendor, outil modèle supplémentaire ni moteur de délégation n'est introduit.

Le Harness garde un Python généraliste. Les consignes ne bloquent donc pas mécaniquement `os.walk` ou `subprocess.run`, ni tout élargissement de tâche. Le délai optionnel protège les commandes qui l'utilisent. Aucun juge sémantique, retry caché ou plafond arbitraire d'appels par défaut n'est ajouté. Ces limites sont explicites ; aucun gain de latence universel n'est établi.

## Validation

- Tests de régression : source utilisateur exacte malgré une reformulation, deux niveaux de délégation et deux tours ; contrat `task.request()` conservé ; délai de commande avec nettoyage des descendants, état Python récupérable et délais invalides refusés avant exécution.
- Les 39 tests ciblés de délégation, forks, environnement et capture passent.
- Suite finale : 220 tests, 217 réussis, 3 ignorés, aucun échec. `npm run typecheck`, `npm run build`, `npm run check:runtime-source` et `git diff --check` réussissent ; les 10 fichiers vendor contrôlés correspondent au manifeste.
- Le scénario de compaction garde ses trois synthèses et ses assertions de reprise ; son seuil de fixture réserve davantage de place aux consignes et au snapshot Python. Les limites de compaction du produit sont inchangées.
- Essai réel sur la demande LinguaNomad exacte : refus au premier appel pour clé OpenCode Go expirée, 1 appel modèle, 0 outil, 1,4 seconde. Aucun changement de fournisseur ni retry. Résumé local non versionné : `.harness-state/diagnostics/2026-12-09-exploration-scope/summary.json`.
- Cet essai refusé ne prouvait aucun effet comportemental. Les transports contrôlés prouvent le raccord et les mécanismes, pas l'obéissance du modèle aux consignes.

Les résultats finaux des contrôles sont conservés dans `.harness-state/diagnostics/2026-12-09-exploration-scope/`.

## Essai réel après renouvellement de la clé

La demande exacte a été rejouée avec le même modèle, le raisonnement `max` et le mode chat, après le même message d'accueil « yo mec ». Le tour de l'analyse est mesuré séparément : **195 477 ms (3 min 15 s), 42 appels modèle et 41 outils**, contre **3 593 065 ms (59 min 53 s), 420 appels modèle et 419 outils** auparavant. Aucun plafond d'appels ou délai global de test n'a été appliqué. La réponse est complète et aucune erreur Python n'est observée.

Les 16 cellules utilisant `bash` fournissent un délai explicite. Aucun `subprocess`, `find`, `du` récursif ou `origin/main` n'apparaît dans les cellules de ce nouvel essai. Les outils ne représentent plus qu'environ 6 secondes cumulées. Des lectures et comptages restent successifs, et des LOC ont encore été calculées malgré la consigne de commencer par une vue d'ensemble.

La durée observée est divisée par 18,38 et les appels modèle par 10. C'est un seul essai sur un dépôt non figé ; le principal a effectué l'analyse directement, sans respecter la consigne de déléguer d'abord. Le gain ne valide donc pas encore le comportement corrigé d'un worker et n'isole pas causalement l'effet de chaque changement. Voir la [comparaison complète et les preuves](../validation/linguanomad-exploration-2026-12-09/README.md).

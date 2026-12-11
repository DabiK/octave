# Rapprochement de facturation en équipe

Campagne du 11 décembre 2026 dans le worktree `codex/shared-repl-v2`, à partir de `57975249f`. Un essai réel par mode, dans l’ordre Octave sans rappel, Octave avec un rappel tous les cinq appels du destinataire, puis Codex CLI 0.173.0. Modèle demandé GPT‑6.2 Sol, effort `max`. Connexion ChatGPT pour les deux outils. Le stockage OAuth existant d’Octave est fourni par son checkout local, sans apporter ses modifications produit dans ce worktree.

## Scénario

Le principal distribue deux missions. Le reader doit vérifier sept fichiers de transactions. Le sender doit identifier la dernière correction approuvée de la facture dans un ledger distinct, puis en transmettre le montant et un reçu synthétique. Le premier contrôle du reader attend que le sender ait terminé l’envoi. Le reader remet ses sept sous-totaux et son rapprochement dans un fichier JSON. Sans correction reçue, le montant final reste inconnu.

Les trois modes reçoivent les mêmes fichiers et règles de vérification. Les consignes de lancement et de messagerie s’adaptent à chaque outil. Les fichiers sont séparés par rôle dans le protocole. Les workers partagent un espace disque, donc la séparation repose sur les consignes. Le correcteur indépendant vérifie l’ordre des sept contrôles, leur exactitude, la paire reçu et correction, puis le total. La présence du reçu exact dans le fichier de remise prouve que le résultat utilise l’information du sender. Dans Octave, la trace permet aussi de vérifier l’appel de lecture de la boîte.

## Reproduction

```sh
python3 tools/team-cooperation-bench.py \
  --out .harness-state/team-cooperation-nouvel-essai \
  --auth-root '/Users/Dabi/Documents/ChatGPT/Harness'
```

Le minuteur englobe le processus de chaque essai, y compris le démarrage et le nettoyage. Les entrées incluent les tokens déjà en cache et les sorties incluent le raisonnement. Le cache est présenté à part. Les comptes fournisseur sont cumulatifs sur les requêtes. Le nombre de tokens frais indique une partie du travail fournisseur, sans constituer un montant facturé. L’ordre fixe et la réutilisation éventuelle du cache sont des limites du protocole.

## Résultats observés

| Mode | Correction utilisée avant remise | Total exact | Temps mur | Appels | Entrée totale | Dont cache lu | Sortie | Tokens totaux |
|---|---|---|---:|---:|---:|---:|---:|---:|
| Octave sans rappel | Non | Non | 122,325 s | 16 | 66 670 | 43 264 | 5 331 | 72 001 |
| Octave, rappel tous les 5 appels | Oui | Oui | 144,768 s | 16 | 69 309 | 29 696 | 7 689 | 76 998 |
| Codex | Oui | Oui | 144,483 s | 35 | 1 012 576 | 952 064 | 7 001 | 1 019 577 |

Les trois équipes ont réussi les sept contrôles, dans le bon ordre. Les fichiers d’entrée et le script de contrôle ont la même empreinte SHA-256 `b387ce6a60e970fb0617b38a12a30243373a381e0cae6069748ddff55697f5f0` dans les trois essais.

- **Octave sans rappel.** Le sender a appelé `team.send` à 59,291 s. Le reader a remis un sous-total juste à 99,539 s, sans appel `team.messages` ni correction dans l’artefact.
- **Octave avec rappel.** Envoi à 61,750 s. Avis d’arrivée à 74,637 s, rappel à 88,845 s, avis de remise à 113,980 s. La boîte a été consultée à 115,769 s, environ 1,8 s après le dernier avis. Le reader a remis son résultat corrigé à 133,156 s. La campagne compare la politique complète, avec avis d’arrivée, rappel périodique et vérification de fin.
- **Codex.** Le lecteur a inscrit la correction et le reçu exact avant sa remise. Les traces montrent une commande de lecture de `ledger.csv` chez le sender et aucune chez le reader ou le principal. Le principal a indiqué que le sender avait envoyé directement au reader. Le moment auquel le modèle a pris connaissance du message n’est pas observable avec la même granularité que l’appel de lecture Octave.

On compte les tokens des trois agents. Pour Codex, la ligne `turn.completed.usage` ne représente que le principal (263 765 tokens). Les deux workers ajoutent 755 812 tokens. Le collecteur déduplique les réponses par ID dans chaque session, puis compare le résultat aux compteurs cumulatifs. Le modèle et l’effort ont été confirmés pour les trois sessions Codex. L’effort effectif et le modèle ont aussi été contrôlés par le runner Octave.

```sh
python3 tools/team-cooperation-codex-usage.py \
  .harness-state/team-cooperation-2026-12-11/codex
```

Le total entrée et sortie est environ 13,2 fois plus élevé côté Codex sur cet essai. Après retrait des lectures de cache, l’entrée et la sortie représentent 67 513 tokens côté Codex et 47 302 côté Octave avec rappel. Le temps global des deux essais réussis est proche. Un seul essai par configuration ne permet pas de mesurer un taux de réussite, une latence habituelle ou le coût causal du rappel.

## Contexte effectivement chargé

Codex a été lancé avec `--ignore-user-config` et le sandbox `workspace-write`. L’option écarte le fichier de configuration utilisateur. Les rollouts montrent cependant le contexte Codex Desktop dans le principal et les deux workers. Chacun a reçu un catalogue de 105 skills (40 194 caractères dans le bloc) et la description de 20 espaces de noms MCP différés. On ne voit aucun appel à un outil MCP dans ces trois traces. Le texte du catalogue fait partie du contexte, même sans lecture des fichiers de skills ni appel à un connecteur.

Octave utilisait `resourceDiscovery: "none"` et un seul outil exposé au modèle, `python_repl`. Les trois essais avaient la même fixture et le même modèle, avec des contextes et des surfaces d’outils différents. Le premier appel de chaque agent Codex contenait entre 26 304 et 27 164 tokens d’entrée. Sur l’ensemble des appels, Codex a compté environ 28 931 tokens d’entrée par appel (35 appels), contre 4 332 pour Octave avec rappel (16 appels). Les traces ne permettent pas d’attribuer l’écart exactement à chaque composant du contexte. Le facteur 13,2 caractérise ce lancement Codex Desktop et cette tâche.

## Relance Codex CLI isolée

Seul Codex a été relancé. Le runner reprend les fichiers et le prompt de l’essai Codex précédent à l’identique, hors du dépôt. Il utilise un `HOME` et un `CODEX_HOME` temporaires, sans variables Desktop héritées. Il garde l’authentification ChatGPT existante et le mode de collaboration natif `multi_agent_v2` pour permettre la même tâche.

Avant le lancement, `skills/list` et `mcpServerStatus/list` ont confirmé zéro skill actif et zéro serveur MCP. Les six skills système installés automatiquement dans ce profil ont été désactivés explicitement. Les flags désactivent également les apps et les plugins.

```sh
python3 tools/team-cooperation-codex-vanilla.py \
  --archive .harness-state/team-cooperation-2026-12-11/codex \
  --out .harness-state/team-cooperation-2026-12-11/codex-vanilla-rejeu

python3 tools/team-cooperation-codex-usage.py \
  .harness-state/team-cooperation-2026-12-11/codex-vanilla-rejeu \
  --sessions .harness-state/team-cooperation-2026-12-11/codex-vanilla-rejeu/sessions
```

Après le run, les trois rollouts indiquent l’origine `codex_exec`, GPT‑6.2 Sol et l’effort `max`. Aucun des trois ne contient de bloc de contexte Desktop, de catalogue de skills, de namespace MCP différé ni d’appel MCP. Le premier appel du principal contient 15 683 tokens d’entrée, contre 27 164 pour le run Desktop. La fixture et le prompt correspondent octet pour octet à l’essai Codex d’origine.

| Mode | Correction utilisée avant remise | Temps mur | Appels | Tokens totaux | Dont lus en cache | Entrée et sortie hors lectures de cache |
|---|---|---:|---:|---:|---:|---:|
| Codex CLI isolé | Oui, total exact | 180,732 s | 38 | 640 386 | 533 248 | 107 138 |
| Codex Desktop, premier essai | Oui, total exact | 144,483 s | 35 | 1 019 577 | 952 064 | 67 513 |
| Octave avec rappel, premier essai | Oui, total exact | 144,768 s | 16 | 76 998 | 29 696 | 47 302 |

Dans le run isolé, le sender a envoyé directement au reader. Le reader a inclus la correction et le reçu exacts dans son résultat. La barrière du contrôle 1 a expiré avant l’envoi. Le reader a alors calculé le premier sous-total en lisant directement `reader-1.csv`, tandis que les contrôles 2 à 7 ont bien suivi la procédure. Le résultat métier est entièrement juste, avec un écart de protocole.

Par rapport au premier run Codex, la relance isolée comporte 37,2 % de tokens totaux en moins avec le cache inclus. Elle a pris 36,249 secondes de plus et compté davantage de tokens hors lectures de cache. Le délai de coordination et les états de cache diffèrent entre les deux essais. La baisse du premier contexte est mesurée directement. Le temps et le volume total d’une seule relance ne permettent pas d’isoler l’effet de cette baisse sur la performance.

## Benchmarks complémentaires

Pour un essai coopératif de code, [CooperBench](https://arxiv.org/abs/2601.13295) fournit des paires de fonctionnalités avec des tests exécutables dans de vrais dépôts. [InformativeBench](https://arxiv.org/abs/2406.14928) isole la coopération quand chaque agent possède des informations différentes. [MultiAgentBench / MARBLE](https://aclanthology.org/2025.acl-long.421/) permet de comparer des architectures de coordination et de mesurer les jalons atteints.

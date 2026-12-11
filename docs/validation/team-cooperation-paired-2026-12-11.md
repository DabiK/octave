# Rapprochement en équipe : cinq paires Octave et Codex

Cinq nouveaux essais par mode, le 11 décembre 2026. Les [essais exploratoires](team-cooperation-2026-12-11.md) ne font pas partie de cette série.

## Résultats

| Mesure | Octave, rappel à 5 | Codex vanilla |
|---|---:|---:|
| Processus terminé | 5/5 | 4/5 |
| Reçu et correction dans la remise | 5/5 | 5/5 |
| Total exact | 5/5 | 5/5 |
| Sept contrôles par le script, dans l’ordre | 5/5 | 4/5 |
| Temps médian des processus terminés | 156,727 s | 120,590 s |
| Plage des temps des processus terminés | 138,671–205,258 s | 111,310–181,879 s |
| Tokens totaux médians | 88 509 | 570 961 |
| Plage des tokens totaux | 81 547–114 270 | 421 733–728 501 |
| Tokens médians hors lectures de cache | 40 331 | 57 075 |
| Plage des tokens hors lectures de cache | 34 473–49 246 | 38 837–86 049 |
| Appels modèle médians | 18 | 35 |

Dans les quatre paires où les deux processus ont terminé, Codex a fini plus vite à chaque fois. L’avance médiane par paire est de 28,464 s. En médiane par mode, Codex a compté 6,45 fois le volume total de tokens d’Octave, tandis qu’Octave a utilisé 29,3 % de tokens de moins hors lectures de cache. Octave a compté moins de tokens totaux dans les cinq paires, et moins de tokens hors lectures de cache dans trois des quatre paires complètes.

| Paire | Temps Octave | Temps Codex | Tokens Octave | Tokens Codex | Hors cache Octave | Hors cache Codex |
|---:|---:|---:|---:|---:|---:|---:|
| 1 | 205,258 s | 114,019 s | 114 270 | 567 937 | 49 246 | 51 969 |
| 2 | 150,855 s | limite à 255 s | 91 089 | 825 587 | 38 097 | 110 579 |
| 3 | 156,727 s | 111,310 s | 81 547 | 421 733 | 40 331 | 62 181 |
| 4 | 184,214 s | 181,879 s | 88 509 | 728 501 | 42 173 | 38 837 |
| 5 | 138,671 s | 127,161 s | 85 929 | 573 985 | 34 473 | 86 049 |

Le principal Codex de la paire 2 a atteint la limite de durée. Le lecteur avait déjà reçu le message directement du sender et écrit la correction, le reçu et le total exacts. La trace d’exécution du script contient les contrôles 2 à 7. Les compteurs de cet essai correspondent au volume observé jusqu’à l’arrêt. Ses résultats métier figurent dans les taux, et ses compteurs dans la ligne de la paire 2.

Dans les cinq essais Codex, la trace du lecteur contient un message natif provenant directement du sender avant la commande qui écrit le reçu dans le résultat. Les cinq lecteurs Octave ont appelé `team.messages` après l’avis de dernier recours et avant leur remise. Ils ont reçu auparavant l’avis d’arrivée et le rappel périodique. Cette comparaison mesure la politique complète d’Octave sur une seule tâche répétée.

## Protocole

La tâche est le même rapprochement de facturation, avec la même correction secrète, le même script de contrôle, le même GPT‑6.2 Sol et l’effort `max`. Les prompts de chaque harnais sont ceux de leurs essais de référence. Aucune modification du scénario ou des critères de validation pendant la campagne.

- Les paires 1, 3 et 5 lancent **Octave avec rappel à 5**, puis **Codex vanilla**. Les paires 2 et 4 inversent l’ordre. Les processus ne se chevauchent pas.
- Octave conserve la connexion OAuth existante. Codex garde sa connexion ChatGPT dans un profil temporaire mais démarre avec zéro skill actif et zéro serveur MCP. La trace confirme l’origine CLI sans contexte Desktop pour les agents.
- La correction et le reçu exacts dans la remise du lecteur établissent qu’il a utilisé l’information. La trace Octave horodate l’appel de lecture de la boîte. Le rollout Codex horodate l’arrivée du message natif dans la session du lecteur. Le contrôle de procédure vérifie séparément les sept appels du script, dans l’ordre.
- Le temps couvre le processus d’exécution de la tâche. Le prévol et le bootstrap du profil Codex sont effectués avant le chronomètre. Les tokens agrègent le principal et les deux workers et incluent les tokens de raisonnement dans la sortie. « Hors lectures de cache » désigne le volume d’entrée et de sortie après soustraction des tokens lus en cache.
- Les médianes et plages portent sur les essais avec un processus terminé et des compteurs vérifiés. Les résultats de réception et de procédure portent sur l’ensemble des tentatives. Chaque paire réutilise la même fixture et le même compte. L’alternance laisse trois paires dans un ordre et deux dans l’autre. Le cache éventuel du fournisseur persiste entre les essais.

## Reproduction

```sh
python3 tools/team-cooperation-campaign.py \
  --history .harness-state/team-cooperation-2026-12-11 \
  --auth-root '/Users/Dabi/Documents/ChatGPT/Harness' \
  --out .harness-state/team-cooperation-paired-rejeu
```

# Rappels de messages d’équipe

## Rejeu Octave

```sh
node tools/team-reminders-bench.ts
node --test --test-name-pattern='rappel espacé' tests/shared-session.test.ts
```

Le rejeu exécute la boîte réelle avec 12 appels simulés du destinataire. Deux indices arrivent avant les appels 2 et 4. Le lecteur scripté reste occupé jusqu’à sa remise, puis lit si l’hôte lui donne un dernier rappel. La consultation est une décision du scénario, pas une mesure de la réaction d’un modèle.

| Intervalle | Appels avec un avis | Indices récupérés avant la remise dans ce scénario |
|---:|---|---:|
| 0 | Aucun | 0/2 |
| 1 | 2 à 12, puis 13 à la remise | 2/2 |
| 2 | 2, 4, 6, 8, 10, 12, puis 13 à la remise | 2/2 |
| 5 | 2, 7, 12, puis 13 à la remise | 2/2 |

Les tests d’intégration font passer le signal dans la boucle Pi et le pont Python réels, avec un fournisseur simulé. Ils vérifient l’absence du corps dans l’entrée envoyée au modèle avant la lecture, les heures d’arrivée UTC, la remise différée au plus une fois et l’absence de rappel après lecture. La lecture prend effet pour les messages entrants effectivement retournés. Le compteur ne dépend que des appels ordinaires du destinataire.

## Point de référence Codex CLI

Un essai réel a été exécuté avec Codex CLI 0.173.0 et GPT‑6.2 Sol (effort low), dans un répertoire temporaire contenant uniquement une tâche synthétique. Le parent devait déléguer trois contrôles distincts et transmettre un token de contrôle pendant que le worker attendait la sortie du premier contrôle. Le worker devait terminer ses trois contrôles avant d’utiliser l’indice dans son résultat.

1. Le premier contrôle a créé un fichier `ready` et attendu `delivered`. Le parent a constaté `ready`, signalé avoir utilisé `collaboration.send_message`, puis créé `delivered`.
2. L’artefact produit contenait les trois sommes de carrés attendues, `[14, 30, 55]`, et le token exact `CINNABAR-7395`. La trace JSON de la CLI contient l’attente et la lecture finale de l’artefact, avec le compte rendu du parent sur l’envoi.

Le résultat démontre que l’information a été reprise par le worker dans cet essai. La trace publique ne montre pas le contenu exact de ses entrées modèle et ne permet pas de dater sa lecture. Le [code de livraison de la version examinée](https://github.com/openai/codex/blob/fcff6f6317b59220fa4a928b10c8f75cc706960d/codex-rs/core/src/agent/control/delivery.rs) décrit la mise en boîte. Les chiffres Octave sont des observations de cadence sur un rejeu scripté. Le résultat Codex est une observation d’un agent réel sur une autre charge. Ces deux preuves ne permettent pas de classer leur coût, leur latence ou leur taux de lecture.

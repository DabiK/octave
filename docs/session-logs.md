# Journal de session

Chaque session écrit `events.jsonl` dans son dossier privé (0700). Le journal ne fait que s’allonger, et chaque
client qui se connecte le relit en entier. Son contenu et ses champs sont décrits dans
[le protocole du moteur](protocole-moteur.md). Cette page explique ce qui borne son volume.

## Activité Python

`python_activity` compte les fragments reçus sur `stdout`, `stderr` et `result`, par agent, cellule et canal.
Le texte n’y figure jamais. Le premier fragment est écrit aussitôt. Ensuite, le journal cumule `receivedChars` et
`fragments` pendant une fenêtre, puis écrit un seul événement.

La fenêtre vaut un quart du temps écoulé depuis le premier fragment du flux, entre 100 ms et 10 s :

| Âge du flux | Fenêtre |
| --- | --- |
| jusqu’à 0,4 s | 100 ms |
| 4 s | 1 s |
| 20 s | 5 s |
| 40 s et plus | 10 s |

- Un silence ne remet pas l’âge à zéro. Une ligne qui suit une fenêtre vide est écrite aussitôt.
- Le cumul en attente est écrit avant `cell_finished`, `cell_error`, `python_error`, `agent_settled` et la fermeture
  du journal. La somme des événements donne donc les totaux exacts.
- Une sortie détachée, émise après la fin de sa cellule, ouvre un nouveau flux et garde l’attribution d’origine.
- Quand un nouveau flux arrive et que 1 024 sont déjà suivis, le journal oublie les plus anciens flux silencieux.
  Un flux oublié repart d’une fenêtre courte.
- Si le moteur est tué, les compteurs des dix dernières secondes au plus manquent.

Un lecteur additionne les événements sans supposer leur rythme.

## Origine d’un tour

`turn_started` porte `origin` quand l’hôte a ouvert le tour sans message de la personne. Aucun `user_message` ne suit.

| `origin` | Événement suivant | Contenu |
| --- | --- | --- |
| `btw` | aucun | une réponse demandée par un aparté |
| `widget` | `widget_wake` | `widgets` : `widgetId` et nombre d’événements |
| `event` | `event_wake` | `events` : `eventId` et `source`, 64 au plus ; `count` : nombre exact |

`event` désigne un horaire ou une source externe. L’identifiant et le nom de la source sont masqués puis coupés à
64 caractères. Le texte de l’événement n’entre jamais au journal. Un lecteur ignore une origine qu’il ne connaît pas.

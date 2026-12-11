# Protocole WebSocket du moteur · v1

Le moteur écoute sur `127.0.0.1`. Connectez-vous à l’adresse `url` d’`engine.json` en ajoutant `?token=…`. Le fichier est privé (`0600`) et contient aussi `pid`, `sessionId` et `startedAt`. Ajoutez `&since=N` pour reprendre après le dernier `seq` reçu. Omettre `since` revient à donner `0`.

L’upgrade exige un jeton valide (HTTP 401 en cas de refus) et un en-tête `Host` égal à `127.0.0.1:<port>` ou `localhost:<port>` (403 sinon). Un client peut omettre `Origin`. S’il l’envoie, il doit correspondre à `http://127.0.0.1:<port>`, `http://localhost:<port>` ou à une origine ajoutée par `--allow-origin` (403 sinon). `since` doit être un entier décimal compris entre 0 et `Number.MAX_SAFE_INTEGER` (400 sinon). Les requêtes HTTP ordinaires reçoivent 404.

## Messages

Chaque trame texte contient un objet JSON. Les commandes du client portent un `id` sous forme de chaîne.

| Client → moteur | Effet |
| --- | --- |
| `{"type":"send","id":"a","text":"Bonjour"}` | Lance un tour du principal. Un second envoi pendant le tour reçoit « Une demande est déjà en cours. ». |
| `{"type":"interrupt","id":"b"}` | Interrompt le tour en cours et conserve l’historique et Python tant que la session reste utilisable. Au repos, l’interruption est sans effet. |

| Moteur → client | Champs et ordre |
| --- | --- |
| `hello` | `protocol: 1`, `schemaVersion: 1`, `sessionId`, `model`, `activity` (`idle`, `turn` ou `closed`). Premier message de la connexion. |
| `event` | `event` reprend l’objet d’`events.jsonl`. La relecture envoie les événements de `seq > since` dans l’ordre. Le direct suit la relecture. |
| `live` | `seq` vaut le dernier numéro d’événement relu ; si rien n’est relu, il reprend `since`, borné au dernier `seq` du journal (`0` pour un journal vide). Le client garde son dernier `seq` reçu dans une trame `event`. |
| `ack` | `id`, `ok` et, si `ok: false`, `reason`. Une commande invalide qui fournit un `id` est refusée de cette manière. |
| `error` | `reason` si le JSON ou l’identifiant est illisible ou absent. La connexion reste ouverte. |
| `result` | `turnId`, `ok` et `text` (réponse complète masquée) ou `reason` (échec). Tous les clients le reçoivent. En cas d’échec, le journal contient d’abord un événement `turn_failed` avec un extrait masqué de la raison. |
| `closing` | `reason`, puis fermeture du WebSocket à l’arrêt normal du moteur. |

Le journal borne ses extraits à 4 096 caractères. Les trames `result` restent en mémoire pendant la vie du moteur. À la relecture, chaque résultat suit immédiatement l’événement qui était le dernier au moment où il a été produit. Il est rejoué si cet événement a un `seq` supérieur ou égal à `since` : un client qui reprend avec le `seq` de cet événement reçoit donc de nouveau le résultat, au cas où la liaison aurait coupé entre les deux. Le client dédoublonne les `result` par `turnId`. Pendant le direct, un client dont la file dépasse 1 Mio peut être fermé avec le code 1008 (« Client trop lent. »).

La v1 transmet le texte de la réponse à la fin du tour et des métadonnées sur l’activité Python. Les deltas de génération et les sorties de cellules Python relèvent d’une extension additive au lot T1. Pour arrêter le moteur, envoyez SIGINT (Ctrl+C dans son terminal) ou SIGTERM (`kill` du `pid` d’`engine.json`). Le moteur termine le journal, ferme la session et supprime le fichier de connexion. Il quitte avec le code 130 ou 143 respectivement.

## Exemple abrégé

```text
moteur → client  {"type":"hello","protocol":1,"schemaVersion":1,"sessionId":"abc","model":"openai/gpt-4.1-mini","activity":"idle"}
moteur → client  … événements relus …
moteur → client  {"type":"live","seq":5}
client → moteur  {"type":"send","id":"a","text":"Bonjour"}
moteur → client  {"type":"ack","id":"a","ok":true}
moteur → client  … événements du tour abc:1 jusqu’à turn_settled …
moteur → client  {"type":"result","turnId":"abc:1","ok":true,"text":"Bonjour !"}
```

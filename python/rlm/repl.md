# REPL runtime protocol

`python -m rlm.repl` starts a CPython REPL runtime that executes code cells in one persistent `__main__` namespace on a single asyncio event loop. The wire format is newline-delimited JSON: one object per line, UTF-8, no other framing. The current protocol version is `3`; the runtime announces it in the `ready` event.

## Channels

- Requests arrive on fd 0 (stdin).
- Events leave on a private dup of the original fd 1, made before anything else runs. Every frame is one locked write sequence, so frames never interleave.
- Python-level writes through `sys.stdout`/`sys.stderr` are intercepted at write time, tagged with the writing context's cell id, and shipped straight to the protocol.
- fds 1 and 2 are redirected into pipes at startup; pump threads read them and ship the bytes as `stdout`/`stderr` events with `id: null` — raw fd bytes (`os.write`, `sys.stdout.buffer.write`, C extensions, subprocesses) are never attributed to a cell. Neither channel can corrupt protocol framing. Ordering is preserved within each channel, not across them.
- fd 0 is rebound to `/dev/null` after the reader thread takes it, so user `input()` sees EOF instead of consuming protocol frames.

## Requests

| Request | Fields |
|---|---|
| `execute` | `{"type":"execute","id":str,"code":str}` |
| `interrupt` | `{"type":"interrupt","id"?:str}` — no reply |
| `host_reply` | `{"type":"host_reply","id":str,"data":{"status":"ok","result":{...}}}` or an error envelope — no reply |
| `bash_activity` | `{"type":"bash_activity","id":str,"action":"list"|"tail"|"kill","activityId"?:str,"lines"?:int}` — out-of-band even during a running cell; tail lines 1–200, response capped at 16 KiB; opaque IDs resolve only against this kernel’s handles |
| `shutdown` | `{"type":"shutdown","id"?:str}` |

Requests other than `interrupt`, `host_reply`, and `bash_activity` run strictly in order, one at a time. A malformed line produces `{"event":"error","id":null,"ename":"ProtocolError",...}` and the runtime keeps serving. Closing stdin is equivalent to `shutdown`.

## Events

- `{"event":"ready","protocol":3,"python":"3.13.11"}` — sent once at startup; the handshake. No banner precedes it.
- `{"event":"stdout"|"stderr","id":str|null,"text":str}` — captured output. `id` is the cell whose Python execution context performed the write; asyncio tasks inherit the spawning cell's id (even after that cell finished). `null` for user threads, raw fd writes (`os.write`, C extensions, subprocesses), and anything else without provable ownership — bytes read from the fd pipes are never attributed to a cell. A Python-level write ships at most 64 Ki characters per frame; a larger write arrives as multiple events in order.
- `{"event":"result","id":str,"text":str}` — `repr` of the cell's trailing expression when the body ends in an expression whose value is not `None`. The value is also bound to `_` in the namespace. The `repr` content is capped at 1,048,576 characters; a longer `repr` is truncated to the cap and a trailing truncation marker is appended after it, so the total `text` can exceed the cap by the marker's length.
- `{"event":"display","id":str|null,"data":{mime:payload,...}}` — one dict of MIME type to JSON payload, shipped verbatim from `emit()`. A payload whose JSON encoding exceeds 16 Mi characters is refused: `emit()` raises `ValueError` in the calling cell. `id` rides task context: an asyncio task spawned by a cell keeps that cell's id even after the cell finishes; user threads emit `null`.
- `{"event":"host_request","id":str,"data":{...}}` — one typed request from runtime code to the host; the host answers with a `host_reply` request carrying the same id. `data` is subject to the same encoding cap as a `display` payload: `host_request()` raises `ValueError` in the calling cell instead of sending an oversized request.
- `{"event":"error","id":str|null,"ename":str,"evalue":str,"traceback":[str,...]}` — `evalue` and each `traceback` entry are capped like `result` text (same cap, same trailing marker).
- `{"event":"done","id":str,"status":"ok"|"error"|"wait_interrupted"}` — exactly one per id'd request, always after all of that request's other events. A new user message can end a cell suspended in `repl.wait` with `wait_interrupted` and no error event. The target cell is unaffected. Bash activity `done` carries `activities` (list), `tail` (tail), or `killed` (kill); `status:"error"` with `reason` on unknown IDs. The daemon advertises `kernel_bash_activity`; clients poll `list_kernel_bash` for updates (no push events). Each row contains opaque `id`, `command`, `pid`, `durationMs`, and `status` (`running` or `finished`). Finished rows are retained for the latest 64 completions within a live kernel only; restart invalidates all IDs. `tail_kernel_bash` returns `{id,tail}`, and `kill_kernel_bash` returns `{id,killed}`. Neither action accepts a PID.

While another cell is in flight, a standalone `await repl.wait("cell-N")` with literal arguments can use the synchronous host bridge on a helper thread. The reader still delivers replies and interrupts. Only the built-in wait, a simple binding and display of its record or fields are supported there. All other Python code goes through normal event-loop admission. The host owns timeouts, steering, output cursors and image delivery on both paths.

Before a cell's `done`, the runtime drains both channels: tagged Python-level writes ship synchronously from the writing thread, and the fd pipes are fenced with a marker byte sequence awaited in the pumps, so every byte the cell wrote synchronously — including direct fd writes — precedes its `done`. Ordering between a cell's Python-level writes and its raw fd writes is not guaranteed (two channels).

## Execution

Cells compile with `PyCF_ALLOW_TOP_LEVEL_AWAIT` and run as tasks on the persistent event loop, so `await` works at top level and background tasks created by a cell keep running between cells. Each cell's source is registered in `linecache` under `<cell-N>`, so tracebacks show the offending source line. Tracebacks are plain `traceback` formatting with the runtime's own frames stripped, keeping cell and library frames; no colors, no decoration.

## Interrupt

`{"type":"interrupt"}` raises `KeyboardInterrupt` in the running cell. Without an `id` the interrupt applies to the running request, or — when none is running yet — to the next queued one; with an `id` it applies to that request only. An interrupt that arrives before its request starts executing is parked and delivered the moment the request becomes active, so `execute` + `interrupt` written back-to-back still interrupts the cell. A request stays interrupt-targetable until its `done` event is emitted: this covers the post-run trailing-expression `repr` and output drain. Interrupts for finished or unknown requests are dropped.

Delivery: the reader thread sends SIGINT to the main thread (also the loop
thread); the handler asks asyncio which task's step the signal interrupted.
On Windows (no `signal.pthread_kill`) the reader calls `_thread.interrupt_main()`
and wakes the loop, routing through the same main-thread SIGINT handler so
pure-Python synchronous cells, Windows `time.sleep`, finishing `repr` work,
and await-suspended cells all interrupt consistently (only uninterruptible
native C calls remain outside SIGINT reach):

- The active cell's own task is mid-step (sync bytecode such as a `time.sleep` loop, or a blocking syscall such as `selectors.select()` woken by EINTR): the handler raises `KeyboardInterrupt` directly and it propagates out of the cell task.
- The loop is idle in `select()` (the cell is suspended at an `await`) or a different task — a background task or the runtime itself — is mid-step: raising there would land in the wrong context, so the handler cancels the active cell task and the runtime reports the cancellation as a `KeyboardInterrupt`. When the mid-step task is a background task, the handler also raises `KeyboardInterrupt` into it: a background task blocked in synchronous code occupies the only thread, so it receives the `KeyboardInterrupt` (and dies with it) to unblock the loop and let the cancel take effect. Limitation: the interrupt lands at the await point as a cancellation, so user code catching `KeyboardInterrupt` around an `await` does not intercept it.

Both paths end with an `error` event (`ename` `KeyboardInterrupt`) and `done` with `status:"error"`; the runtime keeps serving. When nothing is running or queued, SIGINT and interrupt requests are ignored.

## Display bridge

`from rlm.repl import emit` inside a cell (or any user thread) ships a `display` event. `emit(data)` takes one non-empty dict keyed by MIME type strings; the dict is forwarded verbatim as the event's `data`.

## Host bridge

`await rlm.repl.host_request(data)` ships a `host_request` event with a runtime-minted id and awaits the matching `host_reply`, returning its `data` dict verbatim. Replies are routed on the reader thread like `interrupt` — never through the request queue, since the awaiting cell is itself the in-flight execute. Replies for unknown ids, or for a request whose awaiting cell was cancelled, are dropped. `rlm.repl.is_active()` reports whether the process is serving the protocol (importing the module does not count). A task created with `context=rlm.repl.detached_context()` belongs to the kernel, not to a cell: it has no cell id, and its requests carry `"detached": true`, so the host binds them to the kernel's lifetime instead of the cell running when they arrive.

## Copie du namespace

Pas de requête de protocole : `harness_fork` appelle `_snapshot_state` et `_restore_state` depuis une cellule.

`_snapshot_state` sérialise avec `dill` les noms publics du namespace, sauf `_ALWAYS_SKIP` et les noms exclus par l'appelant. Chaque nom a son propre pickle, dans l'ordre du namespace. Un nom fait seulement de données simples passe par le pickler C, plusieurs fois plus rapide, qui écrit la même chose ; au premier autre objet, `dill` reprend ce nom depuis le début.

- **Liens :** un objet déjà sérialisé par un nom précédent n'est pas recopié. Le pickle porte une référence persistante vers lui (`persistent_id`), si bien qu'une instance reste instance de sa classe, que deux noms gardent leur alias et qu'une fonction rangée dans une liste reste la même.
- **Objets enregistrés pour le partage :** un nom suivant ne peut désigner que trois sortes d'objets :
  - la valeur du nom ;
  - un objet tenu par plus d'une référence ;
  - la cible d'une référence faible.

  Un objet tenu par son seul parent n'est atteint par aucun autre nom. La table d'identité reste ainsi petite, même pour de grandes listes de dicts. Le compte de `sys.getrefcount` d'un objet à parent unique est étalonné au début de chaque sauvegarde, par le même code, sur une liste témoin. Ce compte dépend en effet de la façon dont l'interpréteur charge la variable de boucle : une référence empruntée compte un de moins.
- **Objets jamais partagés :** les atomes, les tuples d'atomes, les modules, et les classes et fonctions que `dill` retrouve par leur nom sont écrits dans chaque pickle. Une fonction imbriquée d'un module, que `dill` recopie, est partagée comme un objet ordinaire.
- **Copies de secours :** un nom « à risque » peut échouer à la relecture. Un nom est sûr s'il ne contient que :
  - des données simples (dict, list, set, tuple, atomes) ;
  - des valeurs d'une liste fermée de classes de la bibliothèque standard (`_VALUE_CLASSES` : dates, `Decimal`, `Fraction`, `UUID`, chemins, motifs `re`, `deque`, `OrderedDict`, `Counter`) ;
  - des classes, fonctions et modules de la bibliothèque standard, écrits par leur nom.

  Tout autre objet rend son nom à risque : une instance d'une autre classe, même de la bibliothèque standard, peut échouer à la relecture, comme une `HTTPError` dont le `__init__` attend d'autres arguments que ceux qu'elle garde. Un nom qui renvoie à un nom à risque l'est aussi. Classer sûr un objet à risque ferait perdre des noms voisins pour une raison invisible ; l'inverse coûte seulement une copie. Le classement juge une valeur sur sa classe et le nom de son module, pas sur la façon dont elle se sérialise. Un réducteur posé par l'utilisateur sur une classe de la liste, ou un module du projet qui masque un module standard, peut donc le tromper : voir les limites connues de la [note de recherche](../../docs/research/2026-12-17-reprise-python-fidele.md). Pour chaque nom suivant qui désigne l'intérieur d'un nom à risque, un enregistrement de secours copie les seuls objets que ce nom utilise.
- **Globales vivantes :** `dill` tourne en `recurse=False`, donc une fonction ou une méthode de `__main__` garde le namespace vivant comme globales.
- **Échec :** un nom qui ne se sérialise pas est écarté seul.
- **`subprocess.Popen` :** comme `BashHandle`, il refuse la copie tant que son code de sortie n'est pas connu (`returncode` à `None`). Relu dans un autre kernel, il n'est plus son enfant, et `poll()` y répondrait `0`, même s'il tourne encore ou a échoué. Une sous-classe en hérite, sauf si elle définit sa propre copie (`__reduce__`, `__getstate__`), et un réducteur `copyreg` de l'utilisateur reste prioritaire.
- **Plafonds :** chaque nom peut peser 16 Mio, un objet partagé comptant pour le premier nom qui le tient. Le fichier entier est plafonné à 256 Mio. Les noms passent d'abord : ceux qui ne tiennent plus dans ce budget sont écartés, et les enregistrements annexes ne prennent que ce qui reste.

`state.bin` commence par l'en-tête `OCTAVE-KERNEL-SNAPSHOT-V3`, puis contient des enregistrements « clé JSON, puis contenu » :

- une chaîne : un nom et son pickle ;
- `null` : l'index, en JSON, des objets de chaque nom que des noms suivants désignent ;
- `[propriétaire, utilisateur]` : la copie de secours des objets du propriétaire que l'utilisateur désigne. Ses références ne visent que des noms antérieurs au propriétaire.

`manifest.json` liste `version`, `savedNames`, `skipped`, `bytes`, `pythonVersion` et `timestamp`. Pour une reprise, `harness_fork` y ajoute `running`, les commandes encore en marche. Les deux fichiers sont créés en `0600` dans un dossier neuf.

`_restore_state` charge les noms dans l'ordre et lie chacun dès qu'il est chargé. Le code qui s'exécute pendant le chargement d'un nom suivant, comme une fonction de `__reduce__` ou un `__setstate__`, trouve donc les précédents. De chaque nom chargé, il ne garde que les objets que l'index désigne ; sans index, il les garde tous.

- **Échec :** un nom qui ne se charge pas est listé dans `failed`. Les noms en échec sont relus une fois de plus à la fin, dans l'ordre, au cas où il leur manquait un nom placé plus loin dans le fichier. Cette seconde passe est la dernière. Quand un nom y arrive, ceux dont il désigne les objets ont déjà été relus : chargés, ils lui donnent leurs objets ; encore en échec, ils sont perdus, et il prend sa copie de secours. Il n'échoue donc que si un objet qu'il atteint lui-même ne se relit pas, ou si sa copie manque.
- **Autre format :** un fichier d'un autre format renvoie une erreur, que `harness_fork.restore` traduit en noms non restaurés.
- **Dossier de lancement :** `harness_fork.restore` l'ajoute en fin de `sys.path` le temps de la restauration, comme le fera le bootstrap qui suit. Les modules du projet s'importent donc déjà.
- **Fichiers ouverts :** un fichier n'est jamais rouvert. Sauvegardé par son chemin, il revient en souche fermée qui garde `name` et `mode`. Sauvegardé par numéro de descripteur, il échoue.
- **Hooks de création de classe :** une classe de `__main__` est recréée au chargement, donc les `__init_subclass__` et `__set_name__` s'exécutent de nouveau. S'ils écrivent dans un objet restauré, leur effet y figure deux fois.

## Shutdown

`shutdown` (or stdin EOF) kills live `rlm.bash` child process groups, replies `done` (when the request carried an id), stops the loop, and exits 0.

---
name: shared-repl
description: Coordinate Octave agents using shared data spaces, Python lists and dictionaries, and per-space permissions. Use this skill to share tasks, information or results across Python sessions.
---

# Shared REPL spaces

Each agent has its own Python session. `shared` exposes common session data according to the permissions the host grants. Check `shared.me` for your identity and `shared.permissions` for your access.

```python
async with shared('tasks', 'info') as env:
    env.tasks.append({'title': 'Check the indexes', 'state': 'todo'})
    env.info['tables'] = ['users', 'courses']
```

The principal creates missing spaces by assigning values (`env.tasks = []`, `env.info = {}`). Names must start with a letter and contain up to 64 ASCII letters, digits, underscores or hyphens. You can also use `env['name']`.

On entry, a block receives a snapshot of just the requested spaces. On successful exit, the host checks permissions and versions, then publishes all changes together. An exception discards the changes to the board. Any value you keep after the block is a local copy.

Use normal Python operations such as assignment, indexing, `append`, `extend`, `+=`, `del`, loops and filters. A simple `x = ...` stays local. The `+` operator computes a value. Assign or mutate a value on the board to publish it.

## Permissions and delegation

```python
h = await task.spawn('Contribute to the shared tasks',
    access={'brief': 'read', 'tasks': 'write', 'info': 'append'})
# task.fork also accepts access=...
```

- `read` allows inspection only.
- `append` allows adding items to the end of a list and new keys to a dictionary while preserving all existing entries.
- `write` allows adding, replacing and deleting items, including nested entries.

Without `access`, a child has no access to the board. A child can pass on only permissions it holds. Forks cannot delegate, even with access to shared spaces. When a fork starts from an older checkpoint, its private variables come from that checkpoint and the board stays current.

## Concurrency and cooperation

Keep blocks short. Read or publish the data you need, then do expensive work and call tools outside the block. If a selected space changes, publication can raise `SharedConflict` and discard all changes. Open a new block, reread the data and reconsider the action. The host never replays the block automatically. A conflict cannot undo an external effect.

```python
try:
    async with shared('tasks') as env:
        for row in env.tasks:
            if row.get('owner') is None:
                row['owner'] = shared.me
                row['state'] = 'doing'
                break
except SharedConflict:
    # The list changed. Read it again before making another choice.
    pass
```

Choose your own task structure and fields. If a field identifies an owner, honor that convention. The runtime enforces space permissions and leaves the meaning of fields to you. Publish sources for observations and the exact hash or version of tested artifacts. Preserve useful conflicting evidence when reporting conclusions.

In a regular space, one version covers the entire space. Two independent additions to the same list can therefore conflict. To distribute tasks across agents, use versioned lots as described below.

## Versioned lots

The principal creates a board of lots with a stable, unique ID for each lot. Each value is a dictionary of data. Give the board a different name from any regular space. The principal can call `create` again with new IDs to add more lots.

```python
await shared.lots.create('jobs', {
    'T1': {'title': 'Check the indexes'},
    'T2': {'title': 'Rerun the tests'},
})
h = await task.spawn('Claim a lot and publish its result',
    access={'jobs': 'write'}, team_brief='Analyze the queries')
```

The worker can list the states, choose an available lot and reserve it. Wait for confirmation of the reservation before doing expensive work.

```python
available = [lot for lot in await shared.lots.list('jobs') if lot['state'] == 'available']
if available:
    lot_id = available[0]['id']
    try:
        async with shared.lots('jobs', lot_id) as lots:
            lots.reserve(lot_id)
    except SharedConflict as error:
        print(error.details)  # Read the list again and use the reason to guide your choice.
```

- `lots[lot_id]` contains a copy of the lot data. `lots.metadata(lot_id)` returns the ID, version, state and owner seen on entry.
- The host tracks versions and the caller's identity. Before publishing, it checks the versions of all selected lots, including those read to make a decision. Two blocks on separate lots can both succeed if their conditions remain valid.
- A lot conflict reports `space`, `id`, `reason`, `expectedVersion`, `currentVersion` and the `current` metadata at rejection. If the block has expired or is unknown, read the data again.
- With `write`, you can edit an available lot or reserve it. Only the owner and the principal can edit a reserved lot or release it with `lots.release(lot_id)`. The principal can also release it after the worker finishes. Reservations last until release or the end of the session.
- To publish a lot's result, edit its data in a short block. Changes to multiple lots in the same block take effect together. If a quota or another value affects the operation, also select the lot that holds that value.

## Team messages

Set `team_brief` on `task.spawn` or `task.fork` to publish a short mission summary. A registered agent can exchange messages with its parent and teammates registered by that same parent. A parent can exchange messages with the children it registered. The owner in `shared.lots.list` has the same ID as in `team.roster()`.

```python
await team.report('T1 in progress. I am checking the query plan.')
# From another agent, find the lot owner and offer help.
lot = next((row for row in await shared.lots.list('jobs') if row['id'] == 'T1'), None)
if lot:
    peer = next((row for row in await team.roster()
                 if row['id'] == lot['owner'] and row['status'] == 'running'), None)
    if peer:
        await team.send(peer['id'], 'I have a useful test case for T1.')
messages = await team.messages()
```

Choose the relevant recipient and mention the lot and the information they need. The recipient's next model call may show the number of unread messages and their arrival times in UTC. Read `await team.messages(unread=True)` when useful. Each message includes `receivedAt` and its sequence number `seq`. Reading marks only the incoming messages returned as received, even when filtering. Use `await team.messages()` for the history of sent and received messages and `after=last_seq` to page through it.

By default, reminders repeat every five model calls by the recipient while unread messages remain. New messages in an inbox with unread messages join the next reminder. Octave may defer submission once for a final read. If you already have what you need, submit again. The CLI setting `HARNESS_TEAM_REMINDER_EVERY` controls the interval. Set it to `0` to check manually. Team missions, progress and messages last for the turn. The team view shows what agents publish to coordinate.

## Values and limits

Share lists, dictionaries with string keys, strings, booleans, finite numbers and `None`. Integers must fit exactly in 53 bits. Functions, generators, connections and asyncio tasks stay local. Reference large files and logs by location. Reads and publications are limited to 1 MiB and 16 spaces per block. A block expires after five minutes.

`SharedPermissionError` means you lack permission. `SharedValueError` indicates an invalid name, type or size. Permissions apply to the board. They do not isolate Python or system commands or revoke previously read data.

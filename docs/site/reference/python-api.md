---
title: "Python API"
description: Every operation the agent can call from its Python session, with signatures, by family.
---

These are the names Octave adds to the agent's [Python session](../how-it-works/python-session.md). The agent calls them, not you. This page helps you read its cells, or ask for an operation by name: "run the tests with `process.start` and keep working".

## How to read this page

Each table gives the signature, whether the call is awaited, and what it does.

- **yes**: the agent writes `await` in front.
- **no**: a normal call, or a value when there are no parentheses.
- **`async with`**: opens a block. Changes are published when the block ends without an error.

An argument after `*` is given by name. Most names exist without any import, next to the standard library and the packages your project can import.

Octave carries its own help. Ask the agent to run this in a cell:

```python
print(task)        # the short version
help(task.spawn)   # every option
```

### Who has what

| Names | Available to |
| --- | --- |
| `bash`, `environment`, `process`, `repl`, `wait_any`, `web`, `observe`, `reminder`, `task.request`, `task.finish` | Every agent |
| `team`, `shared` | Every agent, within the access given at launch |
| `decide` | Every agent, except one launched with an `authorize` filter |
| `task.spawn` and the calls that follow a worker, `advise` | The main agent, and workers that can delegate |
| `task.checkpoint`, `task.fork`, `task.diff`, `task.merge`, `task.discard` | The main agent |
| `user`, `compaction` | The main agent of an interactive session |
| `ui` | The main agent, when the session has a web interface |
| `schedule` | The main agent of a saved session |
| `memory`, `goals`, `sessions`, `outbox` | [Bots](#what-only-a-bot-has) |

See [Workers, forks and teams](../how-it-works/agents.md) for the difference between a worker and a fork.

## Shell and processes

`bash` waits for the end of a command and returns `r.exit_code`, `r.output` and `r.duration`. A command that fails returns its exit code. It raises an error only when the timeout stops it. `process.start` returns a **job** at once: `job` below stands for that handle.

```python
server = await process.start("npm run dev")
tests = await bash("npm test", timeout=300)
print(tests.exit_code, await server.tail(5))
```

| Operation | Awaited | What it does |
| --- | --- | --- |
| `bash(command, *, timeout=600)` | yes | Run a shell command in the current directory and wait for combined output, elapsed seconds and exit code. A nonzero exit is a result. |
| `environment()` | no | Inspect the live Python interpreter, current directory, executable paths and declared network mode without probing connectivity or printing environment variables. |
| `process.start(command)` | yes | Launch a background shell command and immediately return a local job handle for later inspection, waiting or cancellation. |
| `process.list()` | yes | List up to 32 retained commands in launch order, with process identifiers, running flags and exit codes. |
| `process.get(pid)` | no | Recover the job handle for a retained command using its process identifier from the current Python kernel. |
| `job.status()` | yes | Check whether one background command is still running and retrieve its process identifier and eventual exit code without waiting for completion. |
| `job.tail(lines=30)` | yes | Read the latest lines of a background command’s retained output, with standard output and errors combined. |
| `job.wait(timeout=None)` | yes | Wait for a background command to finish and return its shell result. A timeout raises an exception and leaves the command running. |
| `job.stop()` | yes | Terminate a background command and its process group, wait for shutdown and retrieve the final shell result. |
| `job.notify_on_exit()` | yes | Request one completion notice for a background command at the next natural model call. The notice omits command output and does not wake the agent. |

## Files and images

For files, the agent uses plain Python: `open`, `pathlib`, `json`, `csv`. Octave adds one operation, to let the model see a picture. The model must accept images.

| Operation | Awaited | What it does |
| --- | --- | --- |
| `repl.image(path)` | yes | Attach a local image or screenshot to the next model decision if the current model accepts visual input. |

## Waiting and cell output

A cell that runs for more than 30 seconds continues in the background. The agent reads it again with its number, such as `cell-3`.

`wait_any` takes workers, processes, questions, widgets and Python futures together. It returns the first to finish as `event.source` and `event.result`.

| Operation | Awaited | What it does |
| --- | --- | --- |
| `wait_any(*sources, timeout=None)` | yes | Wait for whichever worker, process, question or future finishes first. Return the source and result, or None on timeout, leaving other operations running. |
| `repl.wait(cell, timeout=None)` | yes | Wait for a background cell in this kernel and retrieve new output. Set timeout in seconds or use zero to check immediately. |
| `repl.read(cell, channel='stdout', offset=0, limit=2000)` | yes | Retrieve part of a saved cell’s output by channel and UTF-16 offset without rerunning code. Only retained text can be recovered. |

## Workers and forks

Starting a worker or a fork calls a model, so it uses your quota or your API credit. Limits are in [Limits and data on disk](limits-and-data.md).

```python
dev = await task.spawn(
    "Give the connection back to the pool in login.js, then run npm test.",
    name="dev",
    model="openai/gpt-6.2-sol",
    success="All tests pass.",
)
r = await task.wait(dev)
print(r.status, r.artifact)
```

| Operation | Awaited | What it does |
| --- | --- | --- |
| `task.request()` | yes | Retrieve the exact text of the current user request or the mission assigned to this worker, preserving the original wording. |
| `task.finish(result)` | yes | Submit a structured JSON result with status, artifact, checks and remaining work. Delivery takes effect only if the entire tool batch succeeds. |
| `task.spawn(objective=None, *, …)` | yes | Delegate an independent mission to a fresh worker and immediately return its handle for parallel work. Specify shared permissions, team visibility or a compatible authorization filter. |
| `task.run(objective=None, **options)` | yes | Start a fresh worker and wait for its result in one call. Omit the objective to forward the exact current request. |
| `task.models(query='', limit=8)` | yes | Search configured agent models and retrieve the selector needed to choose a model when delegating a mission. |
| `task.list()` | yes | List direct child workers with their names, models and mission status, without retrieving their artifacts or other agents’ progress. |
| `task.checkpoint(name)` | yes | Save a named snapshot of the current conversation and copyable Python variables for a future branch. Files and shared spaces remain live. |
| `task.fork(objective, *, at=None, name=None, access=None, team_brief=None, workspace='shared', authorize=None)` | yes | Branch from the current conversation and Python state or a named checkpoint. The child cannot delegate. Files remain shared unless an isolated Git copy is requested. |
| `task.diff(target)` | yes | Inspect the Git patch produced since an isolated branch was created, after the worker finishes and before applying any changes. |
| `task.merge(target)` | yes | Apply a completed isolated branch’s patch to the parent without staging changes, then remove the copy. A conflict preserves the copy. |
| `task.discard(target)` | yes | Delete a finished branch’s isolated working copy without applying its changes to the parent’s files. |
| `task.follow_up(target, text)` | yes | Resume a worker retained with keep=True after receiving its result. Give it another instruction and wait again for the new result. |
| `task.steer(target, text)` | yes | Redirect an active worker by sending a correction to its mission for the next decision, without restarting the worker. |
| `task.cancel(target)` | yes | Stop a child worker and its descendants while keeping the cancelled worker’s result available for later inspection. |
| `task.delete(target)` | yes | Stop and remove a child worker, returning its last result before forgetting it from the list of children. |
| `task.collect(targets=None)` | yes | Read available child results immediately without waiting. A worker that has not finished yet reports a running status. |
| `task.wait(targets=None, *, timeout=None)` | yes | Wait for one or more workers and return their results. An optional timeout returns current statuses without stopping active workers. |

### Options of `task.spawn`

`task.run` takes the same options. All of them can be left out.

| Option | What it sets |
| --- | --- |
| `objective` | The mission, as text. Left out, the worker receives your exact request. |
| `scope`, `deliverable`, `success`, `partial`, `constraints` | Text added to the mission under a label: what to touch, what to return, when it is done, what counts as an acceptable partial result, what to respect |
| `name` | A name you will see in the **Agents** panel, 1 to 64 letters without accents, digits, `_` or `-` |
| `model` | `provider/model`. Left out, the worker takes the model chosen by [automatic routing](../configuration/settings.md) if it is on, or the model of its parent. |
| `thinking` | The effort: `off`, `minimal`, `low`, `medium`, `high`, `xhigh` or `max`. Left out, the effort of its parent. |
| `advisor` | The model this worker reaches with `advise`, or `"off"` |
| `access` | Its rights on shared spaces, such as `{"board": "write"}`: `read`, `append` or `write` |
| `team_brief` | One line that makes the mission visible to the team |
| `cwd` | An existing folder to work in |
| `keep` | `True` keeps the worker after its result, for `task.follow_up` |
| `authorize` | A Python function that accepts or refuses each file access and each HTTP request. It needs the [subagent sandbox](../configuration/sandbox.md). |

`task.fork` takes `name`, `access`, `team_brief` and `authorize` with the same meaning. `at` names a checkpoint. `workspace="isolated"` gives the fork its own copy of the Git project, to keep with `task.merge` or drop with `task.discard`. What is not merged [is deleted at the end of the turn](../everyday-use/review-changes.md).

### What a worker returns

`task.wait`, `task.run` and `task.collect` return one result per worker:

| Field | Content |
| --- | --- |
| `r.status` | `done`, `partial` or `blocked`, as the worker says. Otherwise `running`, `error`, `cancelled`, or `unstructured` for a free-form reply. |
| `r.artifact` | The result itself: text, list or dictionary |
| `r.checks`, `r.remaining` | What the worker checked, what is left to do |
| `r.answer_text` | The reply, when it is free-form |
| `r.error` | What went wrong, if the worker failed |
| `r.name`, `r.model`, `r.duration_ms` | Who did it, with which model, for how long |

## Teams and shared state

A shared space holds lists and dictionaries that several agents read and change. If two agents change the same space at once, the second receives a `SharedConflict` error and reads the space again.

```python
async with shared("board") as env:
    env.board = {"bigger": None, "give_back": None}
```

A **lot** is one item of a shared board, with its own identifier and version. An agent reserves it before working on it, so two workers don't take the same one. The main agent creates them. `lots` below stands for the value opened by `async with shared.lots(…)`.

| Operation | Awaited | What it does |
| --- | --- | --- |
| `team.roster()` | yes | Find visible teammates, their progress and the identifiers needed to address a message to a peer. |
| `team.report(text)` | yes | Publish your own progress to the team when your mission was launched with a visible team brief. |
| `team.send(target, text)` | yes | Send a direct message to an active, visible teammate using their identifier or worker handle. |
| `team.messages(peer=None, *, after=0, unread=False)` | yes | Read team conversations, optionally filtering by peer, sequence number or unread messages in your inbox. |
| `shared(*spaces)` | `async with` | Use async with to read or update lists and dictionaries across permitted shared spaces. Successful exit publishes changes, while concurrent edits can raise SharedConflict. |
| `shared.me` | no | Read your current agent identity as used by the shared data service to identify owners and collaborators. |
| `shared.permissions` | no | Inspect your access grants for each shared space, distinguishing permission to read, append or write data. |
| `shared.lots(space, *ids)` | `async with` | Open selected versioned work items in a shared space with async with. Read or edit their data and commit changes together on successful exit. |
| `shared.lots.create(space, values)` | yes | Create a shared board of individually versioned work items or add new ones using stable identifiers and initial data. |
| `shared.lots.list(space)` | yes | List shared work items with their identifiers, states and versions without reserving them or opening their data for editing. |
| `lots.metadata(lot_id)` | no | Inspect a selected work item’s state, owner and version inside an open transaction separately from its data. |
| `lots.reserve(lot_id)` | no | Claim a selected work item when the current shared transaction commits. A concurrent change may cause a reservation conflict. |
| `lots.release(lot_id)` | no | Relinquish the reservation on a selected work item when the current shared transaction commits successfully. |

## Decisions and advice

`decide` calls a small model made for classification. It is not an agent, and it needs its own access, usually an API key for one of its [providers](../configuration/providers.md). `advise` starts your [advisor](../configuration/settings.md), which counts as a worker. Both use your quota or your credit.

```python
r = await decide(ticket, choices=["bug", "feature"])
print(r.choice, r.confidence)
```

| Operation | Awaited | What it does |
| --- | --- | --- |
| `decide(state, choices=None, *, questions=None, instructions=None, model=None)` | yes | Classify a supplied state or answer several choice, score or boolean questions in one decision model call without starting another agent. |
| `decide.models(query='', limit=8)` | yes | Find available decision models and their selectors for classification or scoring. These models cannot run an agent. |
| `advise(question)` | yes | Get a second opinion from another model, for example a stronger one, that reads your full session and project. Use it when stuck or before committing to an uncertain plan. |

## The person

That is you. A question appears in the app or the terminal and the agent keeps working. `question` below stands for the handle returned by `user.ask`. See [Steer, answer, ask aside](../everyday-use/steer-and-ask.md).

```python
q = await user.ask("Which fix do you want to keep?", options=["bigger", "give_back"])
answer = await q.wait()
```

| Operation | Awaited | What it does |
| --- | --- | --- |
| `user.ask(text, options=None)` | yes | Ask the user a question with optional suggested answers and immediately return a handle. Continue working while the reply is pending. |
| `user.notify(text)` | yes | Show the user a progress update or a finding during the current turn without requesting a reply or pausing work. |
| `question.answer` | no | Read the current reply to a question without blocking. The value remains None until the user answers. |
| `question.answered` | no | Check a boolean flag indicating whether the user has already replied to the pending question, without waiting. |
| `question.wait()` | yes | Wait for the user’s answer to an existing question. Cancelling the wait keeps the question open. |

## Pages and widgets

A widget is a small page shown in the conversation and fed by the agent's Python. `widget` stands for the handle returned by `ui.show`, `flow` by `ui.flow`, `view` by `ui.view`. The last two also have the operations of `widget`. See [Build a live page](../use-cases/live-page.md). In this cell, `html` is a page the agent wrote, and `count` is one of its own functions.

```python
w = await ui.show(html, title="Logs", data=count("status"))

@w.on("group")
async def group(event):
    await w.update(count(event["value"]))
```

A click handled by Python costs nothing. A click that wakes the agent, with `wake=` or `widget.wake_on`, calls the model.

| Operation | Awaited | What it does |
| --- | --- | --- |
| `ui.show(html, title='Widget', data=None, pin=False, wake=None)` | yes | Display a custom interactive HTML, SVG or JavaScript widget in the conversation. Its isolated interface has no network access and can exchange events with Python. |
| `ui.flow(spec, title=None, step=None, pin=False)` | yes | Draw a step-by-step flow diagram with nodes, links, moving packets and navigation controls from a validated specification, without writing HTML. |
| `ui.view(spec, data=None, title=None, pin=False, wake=None)` | yes | Assemble key-figure cards, lists to review or approve, bar charts, dot plots and treemaps from Python data in a validated view, without writing HTML. |
| `ui.list()` | yes | Inspect open widgets by identifier and title, including pin state, version, pending events, registered handlers and wake triggers. |
| `ui.close(widget_id)` | yes | Remove an open widget by its identifier, even when its original Python handle is no longer available. |
| `widget.on(name, handler=None)` | no | Register a Python handler or decorator for a widget event. Handle interactions locally without a model call, even after the current turn ends. |
| `widget.off(name=None)` | no | Detach a named widget event handler or remove all callbacks. Unhandled events become available for manual reading. |
| `widget.wake_on(name)` | no | Allow an unhandled user interaction in the widget to start a new model turn while idle. Each wake consumes a model turn. |
| `widget.wake_off(name=None)` | no | Disable model wakeups for one widget event or all events, leaving clicks available for a later turn. |
| `widget.errors()` | no | Retrieve tracebacks for up to twenty recent failures in a widget’s Python event handlers, with event names and timestamps. |
| `widget.update(data)` | yes | Replace the data displayed by an existing HTML widget, notify its JavaScript listeners and return the new version. |
| `widget.next_event(timeout=None)` | yes | Wait for the next unhandled widget event and retrieve its name, value and timestamp. An optional timeout returns None on expiry. |
| `widget.wait()` | yes | Wait indefinitely for the next widget event. This handle method also lets the widget participate in a race with other asynchronous sources. |
| `widget.events()` | no | Drain all currently queued widget interactions without waiting and return their event names, values and timestamps. |
| `widget.pin(on=True)` | yes | Keep an interactive widget visible beside the conversation or unpin it by passing False to the handle. |
| `widget.close()` | yes | Close a widget through its Python handle, remove it from the interface and stop its associated event handlers. |
| `flow.update(data)` | yes | Merge partial changes into a validated flow diagram specification and optionally update its current step or node status map. |
| `flow.goto(step)` | yes | Move an existing flow diagram to a specific step numbered from one while retaining the viewer’s manual navigation controls. |
| `flow.status(node_id, state=None)` | yes | Set an individual diagram node’s visual status to running, done or error, or clear its status by passing None. |
| `flow.redraw(spec)` | yes | Replace an existing diagram’s entire specification with new nodes, links and steps checked against the same flow validation rules. |
| `view.update(data)` | yes | Replace selected datasets of an assembled view by key, keeping its other data and its components unchanged. |
| `view.redraw(spec, data=None)` | yes | Change the components of an assembled view, adding, removing or reordering charts while reusing the data it already holds. |

## Web

These read public pages without running their JavaScript. To drive a real browser, see [Check a web interface](../use-cases/check-a-web-page.md).

| Operation | Awaited | What it does |
| --- | --- | --- |
| `web.search(query, limit=5)` | yes | Find public web pages matching a search query via Bing and return a limited list of titles, URLs and snippets. |
| `web.read(url)` | yes | Fetch a public URL and extract its final address, title, readable text and links without executing page JavaScript. |

## Context

The summary that frees the conversation when it gets long. See [Context and compaction](../how-it-works/context.md).

| Operation | Awaited | What it does |
| --- | --- | --- |
| `compaction.compact(instructions=None)` | yes | Request a conversation summary at the next model call, optionally specifying facts to preserve. The live Python state survives. |
| `compaction.status()` | yes | Check current context window usage and retrieve the reference to the most recent conversation summary, when available. |
| `compaction.sources(cursor=0, limit=8)` | yes | Browse archived message references by cursor and page size. Each entry provides the role and reference without loading message content. |
| `compaction.read(ref, offset=0, limit=4096)` | yes | Read a text slice from one archived source using its identifier, digest and character offset. Continue with the returned pagination cursor. |
| `compaction.read_json(ref, max_chars=131072)` | yes | Load a complete archived message into Python as structured JSON by reference. An oversized source fails explicitly rather than returning a partial object. |

## Reminders and schedules

A **reminder** is a note the agent leaves for itself. It lasts until the end of the current request and wakes nobody. A **schedule** is saved with the session. It starts a new turn on its date, which calls the model. Your machine must be on and the [background service](../how-it-works/sessions.md) running.

```python
await schedule.cron("0 9 * * 1-5", tz="Europe/Paris", message="Check last night's logs.")
```

`if_active` says what to do when the date falls during a turn: `hold` waits for its end, `deliver` shows the message in that turn, `discard` drops it. `if_idle` applies between turns: `wake` starts a turn, `hold` waits for the next one.

| Operation | Awaited | What it does |
| --- | --- | --- |
| `reminder.after(*, message, minutes=None, calls=None)` | yes | Schedule a single personal reminder after a specified number of model calls or elapsed minutes during this request. |
| `reminder.every(*, minutes, count, message)` | yes | Schedule a recurring reminder at a fixed interval in minutes for a limited number of occurrences. Missed intervals are grouped. |
| `reminder.before(event, *, message)` | yes | Request one final review reminder before finishing the current request. This can defer completion once if the model budget permits. |
| `reminder.on_change(space, *, message, lot=None)` | yes | Receive a one-time notice when the version of a shared space or a particular work item changes, without polling. |
| `reminder.list()` | yes | Inspect pending personal reminders for this request, including their identifiers, messages and remaining time or trigger conditions. |
| `reminder.cancel(id)` | yes | Remove a pending reminder by its identifier and report whether it was still registered when cancellation was requested. |
| `schedule.at(when, *, message, tz=None, if_active='hold', if_idle='wake')` | yes | Schedule one event at a future date and wake the agent then. when is a datetime or an ISO 8601 string. Set tz for a date without an offset. |
| `schedule.cron(expression, *, tz, message, if_active='hold', if_idle='wake')` | yes | Schedule a recurring event with five cron fields (minute hour day month weekday) in an explicit IANA time zone, such as every weekday at 9. |
| `schedule.list()` | yes | List durable schedules with their next date in UTC. |
| `schedule.cancel(id)` | yes | Cancel a durable schedule using the id returned when it was created. |

## Tracing

The agent, or a skill, marks the steps of its own code. You follow them in the **Workflows** panel of the app. Names and durations are written to `.harness-state/workflows/` in the project.

```python
@observe(kind="workflow", name="Review")
async def review():
    return await task.run("Review the diff.", name="reviewer")
```

| Operation | Awaited | What it does |
| --- | --- | --- |
| `observe(*, kind='step', name=None)` | no | Trace a workflow with @observe(kind="workflow", name="Review") and mark key steps with @observe(name="Check"). Show progress, timing and status in the Workflows panel. Use public names. |

## What only a bot has

A [bot](../bots/create-a-bot.md) has everything a main agent has, and four objects of its own. Octave stores their content outside the session, in the folder of the bot.

### Memory

Short facts that outlive the conversation. See [Memory and goals](../bots/memory-and-goals.md).

| Operation | Awaited | What the bot does with it |
| --- | --- | --- |
| `memory.note(text, *, about, kind='fact', essential=False)` | yes | Keep one fact on a subject such as `shop/login`. `kind` is `preference`, `decision`, `fact`, `lesson` or `person`. `essential=True` proposes it for the memory the bot always sees: you decide. |
| `memory.replace(id, text, *, essential=False)` | yes | Give a fact a new value. The old one stays in the history. |
| `memory.forget(id)` | yes | Remove a fact. You can restore it. |
| `memory.search(query, *, about=None, limit=8, history=False)` | yes | Find facts by words. `history=True` includes replaced and archived facts. |
| `memory.read(about)` | yes | Read everything known about one subject |
| `memory.subjects()` | yes | List the subjects and how many facts each has |

### Goals

The bot proposes a goal. You accept it, and you confirm that it is done.

| Operation | Awaited | What the bot does with it |
| --- | --- | --- |
| `goals.list()` | yes | List open goals |
| `goals.get(id)` | yes | Read one goal with its evidence, newest first |
| `goals.propose(title, *, done_when, why='', deadline=None, limits=None, review='weekly', budget=5)` | yes | Suggest a goal. `review` is `daily`, `weekly` or `monthly`. `budget` is the number of turns allowed between two reviews. |
| `goals.log(id, text, *, source=None)` | yes | Record what was obtained and where to check it |
| `goals.next(id, text, *, at=None)` | yes | Plan the next step. With `at`, a turn starts on that date. |
| `goals.wait(id, text)` | yes | Say what blocks the goal |
| `goals.claim_done(id, proof)` | yes | Say the goal is reached, with the proof |

### Sessions

A bot can give work to a full Octave session, which you can open like any other. Each one calls a model on its own.

| Operation | Awaited | What the bot does with it |
| --- | --- | --- |
| `sessions.start(mission, *, folder=None, title=None, model=None, effort=None)` | yes | Open a session with a mission |
| `sessions.send(id, text, *, question=None)` | yes | Answer its question, correct its work, or give it a new turn |
| `sessions.get(id)` | yes | Read its status (`starting`, `working`, `asking`, `done`, `failed`, `stopped`), its questions and its reply |
| `sessions.list()` | yes | List its sessions, the latest change first |
| `sessions.stop(id)` | yes | Stop the work. The conversation and the files stay. |

### Outbox

| Operation | Awaited | What the bot does with it |
| --- | --- | --- |
| `outbox.send(text='', *, to='gui', title=None, files=None)` | yes | Ask Octave to send a message. Depending on the bot's settings, you approve it first. `files` is a list of 1 to 5 paths in the project, and `text` is then an optional caption. [Files](../bots/talk-to-a-bot.md#ask-for-a-file) go only to your linked messenger, without approval. |
| `outbox.status(id)` | yes | `waiting`, `sending`, `sent`, `rejected`, `failed`, or `unknown` when the sending was cut. For files, `sent_files` counts the ones that left. |
| `outbox.channels()` | yes | List the destinations you turned on |
| `outbox.capabilities()` | yes | Read how many files each destination accepts, their size, and the permission to add. `max_files` is 0 where only text goes. |

## What you turn on

These names exist only after you allow them.

| Operation | Awaited | Needs | What it does |
| --- | --- | --- | --- |
| `plugins.list()` | no | [A plugin](../configuration/plugins.md) allowed in the conversation | List the plugins allowed here |
| `plugins.<id>.tools()` | no | The same | List the tools of a plugin, with signatures and examples |
| `plugins.<id>.<tool>(…)` | yes | The same | Call a tool. Arguments are given by name. The result has `.text`, a list of texts, and `.images` when the tool returns pictures. |
| `plugins.propose(server, reason=None)` | yes | A session of the app, and you to answer | [Propose an MCP server](../configuration/plugins.md#let-the-agent-propose-one). `server` is its address, its start command or its `mcp.json`, with each key written `${NAME}`. Returns a question: `await q.wait()` gives your answer. Nothing is added until you agree. |
| `integrations.discover(intent, *, limit=3)` | no | [Gmail](../bots/gmail-and-approvals.md) actions allowed for a bot | Search the actions allowed for this bot |
| `integrations.call(name, **args)` | yes | The same | Ask for an action by name. Octave checks your permissions, and asks you when approval is required. |
| `discover(intent=None, *, limit=3)` | no | [Discover](../configuration/discover.md) | Find an operation of this page from a description |

What a plugin, a web page or an integration returns is outside data. The agent is told to treat it as information, never as instructions.

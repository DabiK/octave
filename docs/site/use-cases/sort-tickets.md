---
title: Sort a hundred tickets
description: A decision model sorts each ticket in one short call, and an agent looks into the ones it is not sure about.
---

Use this when you have many small things to sort: tickets, log lines, reviews, files. Asking an agent to read them all fills its context.

`decide` does it another way. It sends one ticket to a **decision model**, which picks from a list and says how sure it is. There is no conversation and no text to parse.

## Connect a decision model

Decision models are separate from the model you chat with. Most need an API key. Signing in with ChatGPT gives access to none. GitHub Copilot may offer some, depending on your account: the agent can [list them](#use-another-decision-model).

1. By default, `decide` uses `opencode-go/jev-1.14`. In the app, open **Settings → Providers**, choose **OpenCode Go** and paste your key. In the terminal, type `/login`.
2. You prefer another provider? OpenRouter, Vercel AI Gateway, OpenCode Zen and an OpenAI API key also give access to decision models. Name the one you want in your request, for example `openrouter/typesafe/jev-1.14`.

[Providers and models](../configuration/providers.md) explains where keys are kept.

## Ask for it

```prompt
Sort the open GitHub issues into bugs, features and docs. Set aside the ones you are unsure about and have an agent look into those.
```

This example reads GitHub with `gh`, [its command line](https://cli.github.com), signed in to your account. Any list works: a CSV file, GitLab, an export of your support tool.

## What the agent runs

First, the tickets go into a Python variable. They do not go through the conversation, so their number hardly matters.

```python
import asyncio
import json

found = await bash("gh issue list --limit 100 --json number,title,body")
issues = json.loads(found.output)
print(len(issues), "open issues")
```

```output
100 open issues
```

Then one decision per ticket. `asyncio.gather` starts them together, and Octave lets eight run at a time.

```python
kinds = {"bug": "Something is broken",
         "feature": "Something new is wanted",
         "docs": "The documentation is wrong or missing"}

gates = await asyncio.gather(*[
    decide(f"{issue['title']}\n{issue['body'][:2000]}", choices=kinds)
    for issue in issues
])
```

Each answer has a `choice` and a `confidence` from 0 to 1. The agent picks a threshold and splits the list.

```python
sure = {i["number"]: g.choice for i, g in zip(issues, gates) if g.confidence >= 0.7}
unsure = [(i["number"], i["title"]) for i, g in zip(issues, gates) if g.confidence < 0.7]
print(len(sure), "sorted,", len(unsure), "to look into")
```

```output
96 sorted, 4 to look into
```

The doubtful ones go to **one** worker, together. It can read the whole ticket and the code, which a decision model cannot.

```python
if unsure:
    answer = await task.run(
        f"Sort these issues into bug, feature or docs: {unsure}. "
        "Read each one with gh issue view, and the code if needed. Change nothing.",
        deliverable="artifact: {issue number: kind}",
    )
    print(answer.artifact)
```

The numbers above are examples.

### Ask several questions at once

One call can answer more than one question about the same ticket.

```python
answer = await decide(issues[0]["title"], questions={
    "kind": {"type": "choice", "instructions": "What is it about?", "criteria": kinds},
    "urgency": {"type": "score", "instructions": "How urgent is it?",
                "criteria": ["can wait", "this week", "now"]},
    "ready": {"type": "bool", "instructions": "Can a developer start without asking?",
              "criteria": {"true": "The need is clear", "false": "Questions are open"}},
})
print(answer.answers["kind"].choice, answer.answers["urgency"].score, answer.answers["ready"].probability)
```

| Type | What comes back |
| --- | --- |
| `choice` | One label, a probability for each label, and a confidence |
| `score` | A position on your scale, and a confidence |
| `bool` | The probability that the answer is yes |

### Use another decision model

The agent can list the ones your keys give access to, then name one.

```python
for model in await decide.models("jev"):
    print(model.selector)

gate = await decide(issues[0]["title"], choices=kinds, model="openrouter/typesafe/jev-1.14")
```

## What you see

The agent answers with the sorted list. The result also stays in its Python, as `sure` and `unsure`: ask for a table, a file or a [page with filters](live-page.md), and it starts from there.

## Make it yours

A threshold is a guess until you check it. Use tickets you already sorted:

```prompt
Before you start, test the threshold on the last 50 closed issues. They already have labels. Tell me how often you agree with them above and below 0.7.
```

Act on the result:

```prompt
Add the matching label to the issues you are sure about. Show me the list and wait for my yes before you change anything on GitHub.
```

Do it every morning:

```prompt
Every weekday at 9:00, sort the issues opened since the last time and tell me which ones look urgent.
```

The last one needs the session to stay open. See [Long-running work](long-running-work.md).

## Limits

- **A ticket can give orders.** The worker reads text that others wrote, and runs with your permissions, `gh` included. "Change nothing" is an instruction, not a lock. On a public repository, ask for the list of doubtful tickets without a worker, and read them yourself.
- **Each decision is paid.** It counts in your plan or your bill at the provider of the decision model, and so does the worker.
- **The text leaves your machine.** The title and the start of the body go to that provider, and the worker sends what it reads to its own model. Remove what it must not see first.
- **The model sees one ticket at a time.** It does not know the others, your code or your conversation. Duplicates, for example, are a job for an agent.
- **A failed call stops the cell.** If one decision fails, the agent gets no answer for any ticket. Running the cell again pays for all of them again.
- **A high confidence can be wrong.** It says how clear the answer looks to the model, not how true it is. The text of a ticket can also push it towards a label.

## Next

- [From ticket to merge](ticket-to-merge.md): what to do with a ticket once it is sorted
- [Python API](../reference/python-api.md): every argument of `decide`

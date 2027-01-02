---
title: Compare two fixes
description: Try two ideas at the same time, each in its own copy of the project, then merge the one that passes your tests.
---

Use this when you hesitate between two ways to solve a problem and your tests can tell them apart. Your own files do not change until one of the two is merged.

## Ask for it

```prompt
Login has been failing since 17:00: no database connection left. Try two fixes at the same time, a bigger pool and always giving the connection back. Run the tests on each, merge the one that passes, and tell me why.
```

Your project must be a Git repository. Nothing else to prepare.

## What the agent runs

The agent writes this code. You only read it if you want to.

It starts two **forks**. A fork is a copy of the agent: it has the whole conversation and a copy of the variables, so you do not have to explain the bug twice. With `workspace="isolated"`, it also works in its own copy of the project.

```python
fixes = {"bigger": "Make the pool bigger.",
         "give_back": "Always give the connection back."}
forks = [await task.fork(fix, name=name, workspace="isolated")
         for name, fix in fixes.items()]
for report in await task.wait(forks):
    print(report.name, "·", report.artifact)
```

Both work at the same time. Each one edits `login.js`, runs the tests in its copy and reports.

```output
bigger · 3 of 12 tests still fail.
give_back · All 12 tests pass.
```

A report is what the fork says about its own work. So the agent reads the change itself before it touches your project.

```python
print(await task.diff(forks[1]))
```

```diff
-  if (!await check(user, password)) return 401;
-  pool.give();
-  return 200;
+  try {
+    return await check(user, password) ? 200 : 401;
+  } finally {
+    pool.give();
+  }
```

Then it merges one copy, drops the other, and runs the tests again, this time in your project.

```python
await task.merge(forks[1])
await task.discard(forks[0])

run = await bash("npm test")
print("All tests pass." if run.exit_code == 0 else run.output[-2000:])
```

## What you see

![The Octave app. Two forks, bigger and give_back, finished with their reports. The agent merged give_back, asked for a review, and explains why login failed.](../images/app-dark.webp "The same bug in the app. Here the agent also asked another model for a review.")

Each fork has its line in the conversation, with its report. **Open chat** shows everything it did.

The **Branches** panel lists the copies and their changes. You can decide there yourself, with **Merge into project** or **Discard**, as long as the agent's turn is not over. In the terminal, type `/branches`.

## Make it yours

Keep the last word:

```prompt
Show me both diffs and ask me which one to merge. Wait for my answer.
```

Compare on something other than tests:

```prompt
Try a cache and a single-pass rewrite of the parser. Time both on fixtures/large.json, then show me the two results before you merge anything.
```

Ask for a second opinion before the merge:

```prompt
Before you merge, have the winning diff reviewed by openai/gpt-6.3-astra.
```

## Limits

- **Each fork calls the model.** It starts with your whole conversation, and its calls count toward your quota or your bill. One message can start eight forks and workers in total.
- **Ignored files stay behind.** The copy has your uncommitted changes, but not what Git ignores, such as `node_modules` or `.env`. The fork may have to install the dependencies first. Submodules are not supported.
- **Copies do not outlive the turn.** What is not merged when the agent finishes is gone. Ask for the merge, or for a patch file, in the same message.
- **A merge can be refused.** If you changed one of the same files in the meantime, Octave leaves your version alone and says so.
- **Nothing is committed.** A merge changes your files, and you commit when you are happy.
- **A copy is not a sandbox.** Forks run with your permissions, like the agent. To restrict them, see [Subagent sandbox](../configuration/sandbox.md).

## Next

- [Workers, forks and teams](../how-it-works/agents.md): when to use a fork and when to use a fresh worker
- [Review changes](../everyday-use/review-changes.md): read a diff in the app and in the terminal
- [From ticket to merge](ticket-to-merge.md): put the same steps in a workflow you keep

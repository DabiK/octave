---
title: Discover
description: A local search that helps the agent find its own tools from a description. Off by default, it needs Ollama.
---

Octave's agent has many functions in its Python session: run a command, start a worker, schedule a wake-up, and more. **Discover** lets it find the right one by describing what it wants to do.

The search runs on your machine, with a small model in [Ollama](https://ollama.com). It costs nothing and sends nothing out. It is optional and off by default: without it, the agent reads the built-in help.

## Turn it on in the app

1. Install and start Ollama.
2. Open **Settings → Discover** and click **Install and enable**. Octave downloads a model named EmbeddingGemma, about 622 MB, unless you already have it.
3. Wait for the status to change to **On**.
4. Open a new session, or resume one. A session that is already open does not get it.

![The Discover section. The local tool search is off, and the Install and enable button applies to new and resumed sessions.](../images/settings-discover-dark.webp)

**Disable** turns it off. The model stays on your disk. To free the space, remove it yourself:

```sh
ollama rm embeddinggemma:300m
```

## Turn it on in the terminal

This needs a [clone of Octave](../start-here/install.md#install-from-the-source). With a downloaded version, use the app. Start Ollama, then run this in Octave's folder:

```sh
npm run setup:discovery
```

To turn it off, run `npm run disable:discovery`. `octave doctor` shows the current state.

> [!NOTE]
> Discover always looks for Ollama at `127.0.0.1:11434`. It does not follow `OLLAMA_HOST`.

## What the agent gets

You have nothing to do: the agent calls it when it needs to. It describes an intent, in English or French, and gets a short list of functions.

```python
for tool in discover("read the end of a background command", limit=2):
    print(tool["name"] + tool["signature"])
    print("  " + tool["usage"])
```

This is the real answer, with the local model running:

```output
job.tail(lines=30)
  Read the latest lines of a background command’s retained output, with standard output and errors combined.
job.status()
  Check whether one background command is still running and retrieve its process identifier and eventual exit code without waiting for completion.
```

- `discover()` lists the families of functions.
- `discover("job.tail")` gives the entry with that exact name.
- `limit` goes from 1 to 8. The default is 3.

The answers are suggestions. They give the agent no new permission.

## When Ollama is not running

The search still works, by comparing words instead of meaning. It may find less. This is also what happens for workers in the [sandbox](sandbox.md).

If the session can use a [plugin](plugins.md), its tools can appear in the results too.

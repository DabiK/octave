---
title: Connect a model
description: Choose between a subscription, an API key and a model on your machine, connect it, and check that it answers.
---

Octave has no model of its own. You connect one, once, and every session, worker and bot can use it. You can connect several and switch between them.

## Which one to choose

| You have | Connect with | Who counts the usage |
| --- | --- | --- |
| A **ChatGPT** subscription | [Sign in](#with-a-subscription) | Your plan's limits |
| A **GitHub Copilot** subscription | [Sign in](#with-a-subscription) | Your plan's limits |
| An API account with Claude, Gemini, Grok, Mistral, OpenRouter or another provider | [An API key](#with-an-api-key) | The provider, usually billed by usage |
| A computer that can run a model | [Ollama](#with-ollama-on-your-machine) | Nobody: it runs on your machine |

> [!IMPORTANT]
> A Claude, Gemini or Grok subscription does not give access. Those providers need an API key, which is billed separately.

Every provider is listed in [Providers and models](../configuration/providers.md).

## Where to connect

**In the app**, the welcome screen asks for a provider the first time: choose **Get started**. Later, open **Settings → Providers**.

![The welcome screen of the app, where you choose a provider: a subscription, an API key or models on your computer.](../images/first-launch-dark.webp "The first time you open the app.")

**In the terminal**, start `octave`, then type `/login` and pick a provider. `/login` followed by its name goes straight there. What you connect in one place works in the other.

## With a subscription

In the app:

1. On **ChatGPT** or **GitHub Copilot**, choose **Sign in**.
2. Open the sign-in page in your browser and accept. For GitHub Copilot, type the code shown in Octave.
3. Come back to Octave. The welcome screen closes by itself. In the settings, the provider shows **Connected**.

In the terminal, type one of these in Octave:

```text title="In Octave's terminal"
/login openai
/login github-copilot
```

**Ctrl+O** opens the sign-in page and **Ctrl+Y** copies its address. Octave then says `Connected to ChatGPT (openai).` or the same for Copilot.

If the page in your browser ends on an error after you accepted ChatGPT, copy its address and paste it in the box Octave shows. This happens when the browser is not on the same machine as Octave.

GitHub Copilot works with accounts on github.com, not with a company's own GitHub domain.

## With an API key

In the app:

1. Find the provider. In the settings, part of the list is behind **Show 12 more providers** (the number varies).
2. Choose **Add a key**. **Create a key** opens the provider's page if you need one.
3. Paste the key and choose **Verify**. Octave checks it with the provider before saving it.

In the terminal, type `/login` with the provider's name, such as `/login anthropic`. Paste the key in the box that opens. The box shows only its length.

Never put a key in a message to the agent: it would go to the model with the rest of the conversation. A key typed after `/login` is refused.

### In a file

You can also write keys in a file called `.env.local`, in Octave's own folder. Copy `.env.example`, which lists every name. It also sets `PI_MODEL`, which wins over the default model of the settings: write your own model there, or delete the line. Octave never reads the `.env.local` of your project.

```dotenv title=".env.local"
ANTHROPIC_API_KEY=your-key
PI_MODEL=anthropic/claude-opus-5-6
```

Octave has no box for an OpenAI API key: write it here, as `OPENAI_API_KEY`. In the app, **ChatGPT** is the subscription.

A login or key saved in Octave wins over the file. After you change the file, open a new session.

A key exported in your shell works only for the sessions you open from that shell. Bots do not see it, nor do sessions that Octave reopens later.

## With Ollama, on your machine

1. Install [Ollama](https://ollama.com/) and start it.
2. Download a model that can call tools. Octave needs that ability.

   ```sh
   ollama pull qwen3.8:27b
   ```

3. In the app, choose **Connect** on **Ollama**. In the terminal, type `/login ollama`.

Your messages then stay on your machine, unless the model's name says `(runs on …)`: Ollama sends those elsewhere.

## Choose a model

When you connect from the welcome screen, Octave picks a model of that provider for you. Start with it. With ChatGPT it is `openai/gpt-6.2-sol`, or `openai/gpt-6.3-astra` if your account has it. In the terminal, `/login` opens the list of models if the current one is not available: choose one.

![The model picker, with its search field and the models of the connected providers.](../images/model-picker-dark.webp)

| To change | In the app | In the terminal |
| --- | --- | --- |
| The model of this session | The model name by the message box | `/model` |
| How long it thinks | The effort next to it | `/effort` |
| The model of future sessions | **Settings → Model, effort and context → Default model** | The same setting in the app or, without the app, `PI_MODEL` in [`.env.local`](#in-a-file) |

You cannot change the model while the agent is working. Workers use the same model by default, except with OpenCode Go, where Octave can pick another Go model for each one. You, the agent or [worker routing](../configuration/providers.md) can give them another one.

Octave never moves to another provider by itself, even when a login fails.

## Check that it works

- In the app, open **Settings → Setup**. The line **Run the agent and its workers** names your model.
- In the terminal, the status line says `Ready`.

Then send a short message: only an answer proves that the model accepts your login. `Access denied` and `Access not configured` mean that the model cannot answer: see [Troubleshooting](../help/troubleshooting.md).

Setup also lists `decide` and the advisor. They use models of their own, and both can wait: see [Providers and models](../configuration/providers.md).

## Disconnect

In **Settings → Providers**, choose **Disconnect** for a login or **Remove** for a key. In the terminal, type `/logout`. Octave forgets it on this machine. To cancel the key itself, use the provider's site.

## Next

[Your first session](first-session.md).

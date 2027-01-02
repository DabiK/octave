---
title: Providers and models
description: The providers Octave can connect to, how to choose a model for a session, a worker or the advisor, and what happens when a provider fails.
---

A provider gives Octave access to models. You need at least one. Two connect with a subscription, **ChatGPT** and **GitHub Copilot**. **Ollama** runs models on your machine. All the others need an API key.

Connect them in **Settings → Providers**. [Connect a model](../start-here/connect-a-model.md) walks through the first one.

![The Providers section of the settings. ChatGPT is connected. Below it, a search field and cards to add GitHub Copilot, Claude, OpenCode Go, OpenRouter, Gemini, Grok, Mistral or Ollama.](../images/providers-dark.webp "Less common providers are behind the last button.")

> [!IMPORTANT]
> A Claude, Gemini or Grok subscription gives no access here. Those providers need an API key, billed separately by the provider.

## All providers

A model name is always `provider/model`. The prefix below is the part before the first slash.

| Provider | Prefix | Connects with | Variable | Example model |
| --- | --- | --- | --- | --- |
| ChatGPT | `openai` | Subscription, or an OpenAI key in the variable | `OPENAI_API_KEY` | `openai/gpt-6.2-sol` |
| Claude | `anthropic` | API key | `ANTHROPIC_API_KEY` | `anthropic/claude-opus-5-6` |
| OpenCode Go | `opencode-go` | API key | `OPENCODE_GO_API_KEY` | `opencode-go/deepseek-v4.1-flash` |
| OpenRouter | `openrouter` | API key | `OPENROUTER_API_KEY` | `openrouter/deepseek/deepseek-v4.1-flash` |
| Gemini | `google` | API key | `GEMINI_API_KEY` | `google/gemini-4-argon` |
| Grok | `xai` | API key | `XAI_API_KEY` | `xai/grok-4.7` |
| Mistral | `mistral` | API key | `MISTRAL_API_KEY` | `mistral/mistral-large-4` |
| GitHub Copilot | `github-copilot` | Subscription | None | `github-copilot/gpt-6.2-sol` |
| Ollama | `ollama` | Local, no key | `OLLAMA_HOST` | `ollama/qwen3.8:27b` |
| DeepSeek | `deepseek` | API key | `DEEPSEEK_API_KEY` | `deepseek/deepseek-v4-pro` |
| Groq | `groq` | API key | `GROQ_API_KEY` | `groq/openai/gpt-oss-120b` |
| Cerebras | `cerebras` | API key | `CEREBRAS_API_KEY` | `cerebras/gpt-oss-120b` |
| Fireworks | `fireworks` | API key | `FIREWORKS_API_KEY` | `fireworks/accounts/fireworks/models/kimi-k3` |
| Hugging Face | `huggingface` | API key | `HF_TOKEN` | `huggingface/moonshotai/Kimi-K2.7-Code` |
| Vercel AI Gateway | `vercel-ai-gateway` | API key | `AI_GATEWAY_API_KEY` | `vercel-ai-gateway/zai/glm-5.3` |
| Moonshot AI | `moonshotai` | API key | `MOONSHOT_API_KEY` | `moonshotai/kimi-k2.7-code` |
| Kimi For Coding | `kimi-coding` | API key | `KIMI_API_KEY` | `kimi-coding/kimi-for-coding` |
| MiniMax | `minimax` | API key | `MINIMAX_API_KEY` | `minimax/MiniMax-M3` |
| Z.AI | `zai` | API key | `ZAI_API_KEY` | `zai/glm-5.3` |
| Xiaomi MiMo | `xiaomi` | API key | `XIAOMI_API_KEY` | `xiaomi/mimo-v2.6-pro` |
| OpenCode Zen | `opencode` | API key | `OPENCODE_ZEN_API_KEY` | `opencode/kimi-k3.1-pro` |

A few need a detail:

- **Claude.** Create the key in the Claude Console and limit it to one workspace.
- **GitHub Copilot.** Requests use your Copilot quotas. Signing in also enables the Copilot models your account has not set yet.
- **OpenCode Go.** If its variable is empty, Octave reads `OPENCODE_API_KEY` instead. A Go key does not open OpenCode Zen.
- **Hugging Face.** The token must be allowed to call Inference Providers.

To see every model name Octave knows, except those you installed in Ollama, run `octave --models`.

## Where keys are kept

Octave checks a key before it saves it. A key the provider rejects is not saved. Without a network, the key is saved unchecked.

Saved keys and sign-ins go in `~/.harness`, in files only your account can read. They serve all your projects. You can also put a key in a variable: see [Settings](settings.md#the-envlocal-file). A saved key or sign-in comes before the variable.

Octave does not pass your keys to the agent's Python. The main agent still runs with your permissions, so it could open those files: see [What Octave can access](../start-here/what-octave-can-access.md).

## Choose the model of a session

- **In the app**, use the model button under the message field. The effort menu is next to it.
- **In the terminal**, type `/model` and `/effort`.
- **For future sessions**, set **Default model** and **Default effort** in **Settings → Model, effort and context**.

You can change the model in the middle of a session, once the current work is finished. The conversation and the Python variables stay.

Click the star next to a model to add it to **Favorites**, at the top of the list.

**Effort** is how much the model reasons before it answers: None, Minimal, Low, Medium, High, Extra high or Max. If a model does not support the level you chose, Octave uses the nearest one it has. More effort usually uses more tokens.

## Choose the model of a worker

Ask for it in your message:

```prompt
Have a worker on Sol fix login.js, then ask a reviewer on Astra to check the diff.
```

The agent passes the name when it starts the worker:

```python
dev = await task.run("Fix the connection leak in login.js", name="dev",
                     model="openai/gpt-6.2-sol")
review = await task.run("Review the uncommitted diff", name="reviewer",
                        model="openai/gpt-6.3-astra", thinking="high")
```

A model named this way always wins. A [fork](../how-it-works/agents.md) keeps the model of the agent it comes from.

## Let Octave choose worker models

> [!WARNING]
> This is experimental.

When the agent names no model, Octave can pick one. A small decision model, `opencode-go/jev-1.14`, reads the mission and names the skill it needs, such as coding or review. Octave then compares the allowed models on price and on public rankings for that skill. Each pick is a small call to the decision model, which needs OpenCode Go.

If nothing fits, the worker uses the same model as the agent that started it. This is also what happens by default when that agent does not run on OpenCode Go, because Octave stays with one provider unless you say otherwise.

![The Worker models section. Allow other providers is ticked, and four models out of six are selected across ChatGPT and OpenCode Go.](../images/settings-workers-dark.webp)

1. Open **Settings → Worker models**.
2. Tick the models Octave may pick. **Clear all** turns the choice off: workers then use their parent's model.
3. Tick **Allow other providers** only if you accept that a mission, and the context given to the worker, go to another provider you connected.
4. Click **Save globally**. It applies to the next workers, in every session.

Octave also avoids a model when its known remaining quota is 5% or less. If only the parent's model is left and it is that low too, the worker does not start, unless the agent names a model.

For finer control, write `~/.octave/routing.json` for yourself, or `.octave/routing.json` in a project. This one turns the automatic choice off:

```json title=".octave/routing.json"
{ "enabled": false }
```

## The advisor

The advisor is a second model the agent can consult when it is stuck or unsure. It reads the session, then gives an opinion. Your conversation therefore goes to that model's provider, even if your own model is elsewhere. Each consultation uses that model, and counts on your quota or your bill.

It is `openai/gpt-6.3-astra` unless you change it, so it needs ChatGPT or an OpenAI key. Without access to its model, the agent works without an advisor.

- **For this session**, type `/advisor provider/model`, or `/advisor off`.
- **For future sessions**, set **Default advisor** in **Settings → Model, effort and context**.

## Use local models with Ollama

1. Install and start [Ollama](https://ollama.com).
2. Download a model that can call tools. [Ollama lists them](https://ollama.com/search?c=tools).

   ```sh
   ollama pull qwen3.8:27b
   ```

3. In **Settings → Providers**, click **Connect** on the Ollama card. In the terminal, type `/login ollama`.
4. Choose the model. A model you install later appears without restarting Octave.

Octave needs models that can call tools. It refuses the others and says so.

Ollama loads the model with a context of 65,536 tokens, or less if the model stops earlier. Set `OCTAVE_OLLAMA_CONTEXT` to change it. The minimum is 8,192. A larger context takes more memory.

If Ollama listens somewhere else than `127.0.0.1:11434`, set `OLLAMA_HOST`.

> [!NOTE]
> Ollama also offers cloud models. They do not run on your machine, and Octave shows where they run next to their name.

## When a provider fails

Octave tries again when the problem may pass: a rate limit, a server error, a timeout, a cut connection. It makes up to three new attempts and waits up to 60 seconds between two.

It does so only before the model starts to answer. After that, the turn stops and the message says `Output started. No automatic retry.` Check what the agent already did, then ask it to continue.

It does not try again either when waiting would not help: a refused key, an exhausted quota, a rejected request. The turn stops with a message such as `Provider error: quota or subscription exhausted (402).`

**Octave never replaces your model with another one on its own.** Choose another model, then send a message to continue. The conversation is still there.

You can change both limits with `OCTAVE_MODEL_RETRIES` and `OCTAVE_MODEL_RETRY_MAX_WAIT`: see [Settings](settings.md#environment-variables). For other errors, see [Troubleshooting](../help/troubleshooting.md).

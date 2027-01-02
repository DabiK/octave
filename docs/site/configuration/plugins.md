---
title: Plugins and MCP
description: Connect outside services and local tools, then choose what the agent may do with them and in which sessions.
status: experimental
---

A plugin gives the agent functions from outside your project: search a documentation site, read an issue tracker, drive a browser. Octave connects to it with the Model Context Protocol (MCP).

Nothing is installed or contacted before you agree. Once you do:

- The functions that only read are on. Those that can change something stay off until you choose them.
- Every session on this computer can use the plugin, unless you keep it to one.

> [!WARNING]
> Octave does not ask before each call. Once you turn on a function that can change something, the agent can use it without another question. "Only read" is the publisher's word: Octave cannot check it.

## Add a plugin

Open **Plugins**, above **Settings** in the sidebar. The **Discover** tab is the catalogue. It is not the [Discover](discover.md) setting, which searches Octave's own functions.

![The Discover tab of the Plugins page: a field to search or paste, the categories, and cards such as Linear, Chrome DevTools and Cloudflare Docs, each with what it needs.](../images/plugins-dark.webp)

1. Choose a card, or paste in the search field what a publisher gives you: a web address, a command such as `npx some-server`, or an `mcp.json`.
2. Click **Connect** or **Add**. A window shows the address Octave will contact, or the program it will run.
3. If you came from an open session, choose under **Use it in**: **Every session on this computer**, or that session only.
4. Click **Connect**, **Install** or **Start**. Some plugins then ask for a key, or send you to their site to sign in.
5. The window says that the plugin is ready. Under **Can change something**, tick only what you need and click **Turn on**. To change nothing, click **Done** or **Later**.

![The window Add Chrome DevTools: the command it will run, a reminder that the program can read your files, the choice between every session and the open one, then Cancel and Install.](../images/plugin-install-dark.webp "Nothing has run yet.")

Each card says what it needs:

| On the card | Plugins |
| --- | --- |
| **No account** | Context7, Microsoft Learn, OpenAI Docs, Cloudflare Docs, AWS Knowledge, Exa, Hugging Face |
| **Your account** | Linear, Notion, Sentry |
| **Needs an API key** | Brave Search, which also runs on this computer |
| **Runs on this computer** | Chrome DevTools, Playwright, PubMed, arXiv |
| **Atlassian account** | [Jira Cloud](#connect-jira-cloud) |

With an online plugin, requests go to its publisher, who may set limits or charge for them. A plugin that runs on this computer contacts the services it needs.

To protect your keys, Octave needs macOS, or Linux with a Secret Service keyring and `/usr/bin/secret-tool`. On Windows, only the cards Context7, Microsoft Learn and OpenAI Docs can be added.

> [!CAUTION]
> A plugin that runs on this computer is a program with your permissions. It is not in the [sandbox](sandbox.md). Add only programs you trust. When you sign in, approve Octave only on the site named in the window.

## Choose what it can do, and for whom

The **Installed** tab shows each plugin, with what is wrong and the button that fixes it.

![The card of Context7, with its two functions that only read, then the switches under Who can use this: on for the open session, off for every session and for the bot Nova.](../images/plugin-access-dark.webp)

- **Functions** turns each function on or off. Click **Save choices**.
- **Who can use this?** has a switch for every session. Turn it off to choose among the open ones.
- **Explore tools** lets you try a function yourself. It is a real call.
- **Turn off** stops the plugin for everyone. **Remove** also deletes its settings and keys from this computer.

Only the main agent of a session can use a plugin, during a turn you started. Workers and forks cannot.

A [bot](../bots/create-a-bot.md) has its own switch. It never gets the functions that can change something. It can use the others only when you write to it in Octave, not from a messaging app, a schedule or a hook. To give a bot a server of its own, choose it in **Manage plugins for**: the same rules apply.

After a restart, the plugins you left on come back, with their access for every session. Jira does not, nor do programs whose version Octave cannot check, such as those started with `bunx`, `pipx` or `uv`: turn them on again. Access given to one session or one bot ends when it closes, when Octave's service restarts or when you turn the plugin off.

A function that its publisher changed stays off until you choose it again. An `npx` or `uvx` program keeps the version you accepted: to update it, click **Turn off**, then **Turn on**.

## Use it in a session

Ask in plain words:

```prompt
Check in the node-postgres documentation how to give a connection back to the pool.
```

The agent knows the names of the plugins that are on, and can choose one even if you do not name it. Turn off those your requests should not reach. It looks up the functions of a plugin when it needs them, then calls one:

```python
for f in plugins.context7.tools():
    print(f.name, f.signature, f.description)
```

```python
found = await plugins.context7.resolve_library_id(
    libraryName="node-postgres", query="release a pool client")
print(found.text)
```

Octave marks each result as outside data, because a page or a ticket can contain text that looks like an instruction. What the agent prints goes to your model provider.

## Connect Jira Cloud

Octave can read your Jira issues. It cannot create, edit or comment.

You need macOS, or Linux with the keyring above. Your organization must allow Atlassian's MCP server.

1. In **Plugins → Discover**, click **Add** on **Jira Cloud**.
2. Tick the approval and click **Connect**, then **Open Atlassian ↗**.
3. In the browser of the same computer, choose **one** site and accept. You have three minutes.
4. Back in Octave, the card shows **Connected as**, with your name and your site. Turn the plugin on.
5. Under **Who can use this?**, allow your session. Until then, no session has access. Bots cannot use Jira.

The agent then has two functions:

```python
mine = await plugins.jira.my_open_issues()
ticket = await plugins.jira.get_issue(key="SHOP-42")
```

The first returns your 10 most recently updated open issues. The second gives the title, status and description of an issue you can see on that site, without the comments.

After a restart, turn Jira back on. **Disconnect**, then **Confirm disconnect**, removes the connection. Check [your connected apps](https://id.atlassian.com/manage-profile/apps) on the Atlassian side too.

## Write your own mcp.json

Paste the file in the search field, or click **choose an mcp.json file**:

```json title="mcp.json"
{
  "mcpServers": {
    "shop-tickets": {
      "url": "https://mcp.example.com/mcp",
      "headers": { "Authorization": "Bearer ${TICKETS_TOKEN}" },
      "allowedTools": ["search_tickets"]
    }
  }
}
```

Octave asks you for `TICKETS_TOKEN` when you connect, and never reads it from your system. The agent calls this plugin as `plugins.shop_tickets`: dashes and dots become underscores. You can also add a plugin [from a terminal](../reference/cli.md#plugins).

What Octave accepts:

- **Servers.** Under `mcpServers` or `servers`, in a file of 64 KiB at most.
- **Connections.** Streamable HTTP, over HTTPS or on this computer, or a local program on macOS and Linux. Not SSE.
- **Programs.** `command` is a name such as `npx`, `uvx` or `docker`, or a full path. Variables that change what starts, such as `PATH`, are refused.
- **Secrets.** Write `${NAME}` in `headers`, `env`, `args` or after the `?` of an address. `${input:name}` works too, if the file declares it under `inputs`.
- **Functions.** `allowedTools` names the only ones you want. Octave leaves out those it cannot use and says which.

An unknown option of a server blocks it instead of being ignored. The numbers are in [Limits and data on disk](../reference/limits-and-data.md).

## Where secrets are kept

Your keys and sign-ins are encrypted in `~/.harness/plugins`, with the key in your system's keychain. Octave makes the calls itself: it does not pass them to the agent, and hides those it recognizes in results.

If the keychain does not answer, **Installed** says **Saved plugins are locked**. Unlock it and click **Try again**. If the key is lost, **The key is gone, start over** deletes the saved plugins, and you add them again.

A recovery phrase avoids that. Octave offers it only for the first plugin it encrypts, under **Installed → Advanced → Import mcp.json**. Jira has its own encrypted file, without a phrase. The plugins you give to one bot are in that bot's folder, encrypted too.

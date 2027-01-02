---
title: Plugins and MCP
description: Give the agent read access to outside tools such as documentation or Jira, choose which sessions can use them, and import your own MCP servers.
status: experimental
---

A plugin lets the agent query a service outside your project: search a documentation site, read a Jira ticket. Octave connects to it with the Model Context Protocol (MCP).

Adding a plugin gives nobody access to it. You add it, you try it, then you choose which session or bot can use it. Octave refuses tools that do not declare themselves read-only. For a server you import, this is only the server's word: Octave cannot check it.

## Add a documentation search

Open **Plugins**, above **Settings** in the sidebar. The **Discover** tab is the catalogue. It is not the [Discover](discover.md) setting, which searches Octave's own functions.

![The Discover tab of the Plugins page, with the plugins you can add and a search field.](../images/plugins-dark.webp)

| Plugin | What it searches | Account |
| --- | --- | --- |
| **Context7** | Documentation of many libraries | None |
| **Microsoft Learn** | Microsoft documentation | None |
| **OpenAI Docs** | OpenAI developer documentation | None |
| **Jira Cloud** | Your Jira issues | Atlassian |

1. Click **Add** on a card. The plugin opens in the **Installed** tab. Nothing has been sent yet.
2. Under **1 · Connect to review tools**, tick the approval and click **Connect**. Octave asks the service which tools it offers.
3. Under **2 · Choose tools for Local profile**, tick the tools you want and click **Enable selected tools**.
4. Click **Explore tools**, type a query and click **Search**. You see the result the agent would get.

Your queries go to the publisher of the plugin. Use public information only.

## Choose who can use it

Once a plugin is on, its card shows **Who can use this?**, with a switch for each open session on this machine and for each [bot](../bots/create-a-bot.md).

![The list under Who can use this, with one switch for each session or bot.](../images/plugin-access-dark.webp)

Only the main agent of that session can use the plugin, during a turn you started. Its workers cannot.

Access ends when the session closes, when Octave's service restarts, or when the tools change. After a restart, connect the documentation plugins again, turn Jira back on, and give access again.

To cut access, turn the switch off. **Turn off and stop** closes the connection for everyone. **Remove** deletes the plugin and its saved secrets.

## Use it in a session

Ask in plain words:

```prompt
Check in the node-postgres documentation how to give a connection back to the pool.
```

The agent finds the tool in its Python and calls it:

```python
print(plugins.list())
found = await plugins.context7.resolve_library_id(
    libraryName="node-postgres", query="release a pool client")
print(found.text)
```

Octave marks each result with its source and a warning that the content is not trusted. A page or a ticket can contain text that looks like an instruction. Results go to your model provider, like the rest of the conversation.

## Connect Jira Cloud

Octave can read your Jira issues. It cannot create, edit or comment.

You need macOS, or Linux with a Secret Service keyring and `/usr/bin/secret-tool`. Windows is not supported. Your organization must allow Atlassian's MCP server.

1. In **Plugins → Discover**, click **Add** on **Jira Cloud**.
2. Tick the approval and click **Connect**, then **Open Atlassian ↗**.
3. In the browser of the same computer, choose **one** site and accept. You have three minutes.
4. Back in Octave, the card shows **Connected as**, with your name and your site. Turn the plugin on.
5. Under **Who can use this?**, allow your session. Bots cannot use Jira.

The agent then has two functions:

```python
mine = await plugins.jira.my_open_issues()
ticket = await plugins.jira.get_issue(key="SHOP-42")
```

The first returns your 10 most recently updated open issues. The second gives the title, status and description of any issue your account can see on that site, without the comments.

**Disconnect**, then **Confirm disconnect**, removes the connection. Check [your connected apps](https://id.atlassian.com/manage-profile/apps) on the Atlassian side too.

## Import your own MCP servers

In the **Installed** tab, open **Advanced** and click **Import mcp.json**. Choose a file or paste its content. This needs macOS, or Linux with a Secret Service keyring and `/usr/bin/secret-tool`, to protect the secrets.

Here is a valid file:

```json title="mcp.json"
{
  "inputs": [
    {
      "id": "tickets_token",
      "type": "promptString",
      "description": "Read-only token",
      "password": true
    }
  ],
  "mcpServers": {
    "shop-tickets": {
      "type": "http",
      "url": "https://mcp.example.com/mcp",
      "headers": { "Authorization": "Bearer ${input:tickets_token}" },
      "allowedTools": ["search_tickets"]
    }
  }
}
```

1. The first import asks for a **New recovery phrase** of at least 16 characters. Keep it somewhere safe.
2. Each server arrives turned off. Open **1 · Review and inspect**, type the secret values, approve, and click **Connect and inspect**, or **Run and inspect** for a program.
3. Choose the tools, then who can use them, as above.

The agent calls this one as `plugins.shop_tickets`: dashes and dots become underscores.

> [!CAUTION]
> A server with a `command` is a program that runs on your machine with your permissions. It is not in the [sandbox](sandbox.md). Import only programs you trust.

What Octave accepts:

- **Servers.** Up to 12 in total, under `mcpServers` or `servers`.
- **Connections.** Streamable HTTP, or a local program on macOS and Linux. Not SSE, and no sign-in page (OAuth).
- **Addresses.** HTTPS, or plain HTTP on `127.0.0.1`. An address with a `?` is refused: put a key in `headers`.
- **Programs.** `command` must be a full path. Put no secret in `args`.
- **Secrets.** Write `${input:name}` or `${env:NAME}`. You type the value in Octave, which never reads it from your system.
- **Tools.** At most 32 on the server, with simple parameters: text, numbers, yes or no, a choice of words. One tool with a list, a nested parameter, a default value, a minimum or an output schema blocks the whole server, even if `allowedTools` leaves that tool out.
- **Results.** Text only, in blocks of at most 2,000 characters. Anything else fails and turns the server off.

An unknown option in the file blocks the server instead of being ignored.

## Where secrets are kept

Imported settings are encrypted in `~/.harness/plugins`. The key is in your system's keychain: Keychain on macOS, Secret Service on Linux. If the key is lost, **Unlock and resume** opens them with your recovery phrase.

Jira has its own encrypted file and key, without a recovery phrase. Octave does not pass these secrets to the agent: it makes the calls itself and returns the results.

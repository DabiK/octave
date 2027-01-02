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
> Octave does not ask before each call. Once you turn on a function that can change something, the agent can use it without another question. "Only reads" is the publisher's word: Octave cannot check it.

## Add a plugin

Open **Plugins**, above **Settings** in the sidebar. The **Discover** tab is the catalogue. It is not the [Discover](discover.md) setting, which searches Octave's own functions.

![The Discover tab of the Plugins page: a field to search or paste, the button Open mcp.json, then twelve plugins in four groups, Projects, Code, Web and Research, each with what it needs.](../images/plugins-dark.webp)

1. Choose a plugin, or paste in the search field what a publisher gives you: a web address, a command such as `npx some-server`, or an `mcp.json`.
2. Click **Connect** or **Add**. A window shows the address Octave will contact, or the program it will run.
3. If you came from an open session, choose under **Use it in**: **Every session on this computer**, or that session only.
4. Click **Connect**, **Install** or **Start**. Some plugins then ask for a key, or send you to their site to sign in.
5. The window says that the plugin is ready. Under **Can change something**, tick only what you need and click **Turn on**. To leave them off, click **Done** or **Later**.

![The window Add Chrome DevTools: the command it will run, a reminder that the program can read your files, the choice between every session and the open one, then Cancel and Install.](../images/plugin-install-dark.webp "Nothing has run yet.")

Each plugin says what it needs:

| What it says | Plugins |
| --- | --- |
| **Your account** | Linear, Notion, Sentry, Supabase, [Jira Cloud](#connect-jira-cloud), and [Gmail, Google Drive and Google Calendar](#connect-gmail-drive-and-calendar) once Octave has a Google app |
| **Needs a token** | GitHub. The window links to the page where you create one: give it only the access you need. |
| **Runs on this computer** | Playwright, Chrome DevTools, PubMed, arXiv |
| **No account** | Context7, Exa |

The name after **by** is the publisher, which is not always the service itself. With an online plugin, requests go to its publisher, who may set limits or charge for them. A plugin that runs on this computer contacts the services it needs.

To protect your keys, Octave needs macOS, or Linux with a Secret Service keyring and `/usr/bin/secret-tool`. On Windows, only Context7 can be added.

> [!CAUTION]
> A plugin that runs on this computer is a program with your permissions. It is not in the [sandbox](sandbox.md). Add only programs you trust. When you sign in, approve Octave only on the site named in the window.

## Let the agent propose one

You do not have to look for the address yourself. Ask in a session:

```prompt
Connect Linear, then list the tickets assigned to me.
```

The agent looks up what the publisher gives and proposes it. A card appears above the message field:

- The name comes from the address or from what starts, never from the agent. Anything that runs on this computer says what it is, such as "firecrawl-mcp package". When the command leaves a doubt, the card says "this program".
- The address or the command is shown in full, with every setting the agent adds. Read them: a setting can change where your key goes.
- The reason is the agent's own.
- The publisher is named when the service is in Octave's catalogue. Otherwise the card says so: check the address before you go on.

Then choose:

- **Connect**, or **Add** for a program on this computer, opens the same window as in Discover. You sign in or type the key there, never in the conversation. When you close the window, the agent goes on with its answer.
- **Not now** adds nothing. You can also write another answer.

Only you can add the plugin: the agent cannot do it alone, and never sees your key. If its turn ends while you sign in, the window stays open and the plugin is ready for your next message.

A server you already have is turned back on or signed in again, not added twice. If the agent writes its own settings, such as the address of a database, Octave cannot compare them with yours: the window tells you that it adds a second one. If you kept it for other sessions, the window offers to add this one without taking it from them. To add a second account of the same service, paste it in **Discover**.

In the [terminal](../everyday-use/terminal.md), the question gives the `octave plugins add` command to run in another window. [Bots](../bots/create-a-bot.md), workers, forks and sessions started with `octave --chat` cannot propose plugins.

## Choose what it can do, and for whom

The **Installed** tab has one line for each plugin: who can use it, how many functions are on, and a switch. If something is wrong, the line says why, with a button such as **Sign in** or **Try again**. Click a line to open it.

![Context7 open in the Installed tab: on only in one session and off for the bot Nova, its two functions that only read, a form to try one, then Technical details and Remove.](../images/plugin-access-dark.webp)

- **Who can use it**: **Every session**, or **Only some**, with a switch for each open session.
- **What it can do**: click a function to turn it on or off. The change applies at once, even for a function that can change something. At least one stays on.
- **Try it** runs a function yourself. It is a real call.
- **Remove** stops the plugin and deletes its settings and keys from this computer.

The switch of the line stops the plugin for everyone and keeps its settings. When you turn it back on, the window opens again and asks for your agreement, except for Jira and the older Gmail search. The functions you had chosen come back on, including those that can change something.

Only the main agent of a session can use a plugin, during a turn you started. Workers and forks cannot.

A [bot](../bots/create-a-bot.md) has its own switch. It never gets the functions that can change something. It can use the others only when you write to it in Octave, not from a messaging app, a schedule or a hook. To give a bot a server of its own, choose it in **Manage plugins for**: the same rules apply.

After a restart, the plugins you left on come back, with their access for every session. Jira does not, nor do programs whose version Octave cannot check, such as those started with `bunx`, `pipx` or `uv`: turn them on again. Access given to one session or one bot ends when it closes, when Octave's service restarts or when you turn the plugin off.

A function that its publisher changed stays off until you choose it again. An `npx` or `uvx` program keeps the version you accepted: to update it, turn the plugin off, then on.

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

1. In **Plugins → Discover**, click **Connect** on **Jira Cloud**.
2. Under **Account**, tick the approval and click **Connect**, then **Open Atlassian ↗**.
3. In the browser of the same computer, choose **one** site and accept. You have three minutes.
4. Back in Octave, you see **Connected as**, with your name and your site. Turn the plugin on with its switch.
5. Under **Who can use it**, allow your session. Until then, no session has access. Bots cannot use Jira.

The agent then has two functions:

```python
mine = await plugins.jira.my_open_issues()
ticket = await plugins.jira.get_issue(key="SHOP-42")
```

The first returns up to 10 of your open issues, the most recently updated first. Atlassian sometimes sends only five: the answer then says that some are missing. The second gives the title, status and description of an issue you can see on that site, without the comments.

After a restart, turn Jira back on. **Disconnect**, then **Confirm disconnect**, removes the connection. Check [your connected apps](https://id.atlassian.com/manage-profile/apps) on the Atlassian side too.

## Connect Gmail, Drive and Calendar

Octave can search and read your mail, your files in Google Drive and your calendars. It can prepare a draft if you turn that on. It has no function to send mail, and cannot change a file or an event.

Google only lets registered apps in. If **Discover** shows a **Google** group, your copy of Octave comes with one: go to [the sign-in](#sign-in-with-google). A copy installed from the source never does.

### Use your own Google app

You create it once, in [Google Cloud](https://console.cloud.google.com/auth/clients), preferably in a project only for this. Octave uses it instead of the one it came with.

1. Enable the Gmail, Google Drive and Google Calendar APIs, and the MCP API of each.
2. Configure the consent screen. While the app is in testing, add your own address as a test user.
3. Under **Data Access**, add `gmail.readonly`, `gmail.compose`, `drive.readonly`, `calendar.calendarlist.readonly` and `calendar.events.readonly`.
4. Create a client of type **Desktop app** and download its JSON file.
5. Move it to `~/.harness/google-client.json`. Keep it private: do not put it in a repository.

### Sign in with Google

In the **Google** group of **Discover**, each of the three plugins has its own sign-in:

1. Click **Connect**. The window says what Octave will be able to read.
2. Click **Continue**, then open Google and choose your account. An app in testing shows a warning first.
3. If Google shows boxes, tick them all. If one is missing, Octave keeps nothing and asks you to start again.

What the agent reads goes to your model provider. While the Google app is in testing, only its test users can sign in, and Google ends the access after seven days: click **Sign in** in **Installed**.

**Remove** deletes the access from this computer. Octave does not ask Google to cancel it, because that would also cut the other two. To end it there, remove the app from [your Google connections](https://myaccount.google.com/connections).

For a bot that wakes up when mail arrives, see [Gmail and approvals](../bots/gmail-and-approvals.md). Use another Google Cloud project for it: disconnecting the bot cancels the access of everything that shares its project.

## Write your own mcp.json

Paste the file in the search field, or click **Open mcp.json** to choose it:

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

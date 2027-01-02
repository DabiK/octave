---
title: Build a live page
description: Ask for a small page in the conversation, with charts you can click and clicks that run Python, not the model.
---

Use this when a table in a chat answer is not enough: you want to click a bar, filter a list or keep a number in view while you work.

The agent has the data in its Python. It draws a page from those variables, in the conversation, and the page stays connected to them. This works in the app, not in the terminal.

## Ask for it

```prompt
Show me the failed logins in server.log by hour, and the requests by route. When I click an hour, show the routes of that hour only.
```

## What the agent runs

The agent writes this code. First it reads the log. Each line has a time, a route and a status, such as `17:00 /login 500`.

```python
from collections import Counter

logs = open("server.log").read().splitlines()
errors = [line for line in logs if line.endswith(" 500")]

def rows(names):
    return [{"name": name, "requests": n} for name, n in sorted(Counter(names).items())]

def by_hour(lines):
    return rows(line[:2] for line in lines)

def by_route(lines):
    return rows(line.split()[1] for line in lines)
```

Then it describes the page: a title, bars, and blocks sized by value. Each component names the data it draws.

```python
w = await ui.view([
    {"title": "{total} failed logins"},
    {"bars": "hours", "label": "name", "value": "requests", "emit": "hour"},
    {"treemap": "routes", "label": "name", "value": "requests", "color": "name",
     "title": "Requests by route"},
], {"total": f"{len(errors):,}", "hours": by_hour(errors), "routes": by_route(logs)})
```

`"emit": "hour"` makes the bars clickable. This function answers the click:

```python
@w.on("hour")
async def zoom(click):
    hour = click["value"]["label"]
    await w.update({"routes": by_route(line for line in logs if line.startswith(hour))})
```

The click goes to Python, which counts again and updates the page. The model is not called, so a click uses no quota. It still works after the agent has finished its answer.

## What you see

![A page drawn in the conversation. A title says 33,377 failed logins, with one bar per hour from 17 to 23. Below, blocks show the requests by route.](../images/ui-dark.webp "Click a bar, and the blocks below change.")

Two buttons matter on each page:

- **Pin** moves it to a panel on the right of the conversation, where it stays while you scroll. **Return to thread** puts it back.
- **Full screen** gives it the whole screen.

The agent can pin it for you.

```python
await w.pin()
```

## A page of your own design

`ui.view` offers titles, text, code, cards, lists, bars, dots, blocks, buttons and columns. When you need something else, the agent writes the HTML itself.

```python
search = await ui.show("""
<input id="word" placeholder="/login 500">
<p><b id="found"></b> lines</p>
<script>
  const word = document.getElementById("word"), found = document.getElementById("found");
  word.onchange = () => octave.emit("search", word.value);
  octave.on("data", data => { found.textContent = data.lines; });
</script>
""", title="Search the log", data={"lines": len(logs)})

@search.on("search")
async def count(typed):
    await search.update({"lines": sum(typed["value"] in line for line in logs)})
```

Inside the page, `octave.emit` sends an event to Python and `octave.on("data", …)` receives what Python sends back.

## Make it yours

Decide on a list, one item at a time:

```prompt
Show your review findings as a list with two buttons each, Fix and Skip. Keep my choices in Python, and fix only the ones I picked.
```

Follow work in progress:

```prompt
Pin a page with the progress of the import: files done, files left, errors. Update it after each file.
```

Call the agent from the page:

```prompt
Add a button Explain this hour. When I click it, look into the log for that hour and tell me what happened.
```

That last button starts a turn of the agent, so each click calls the model. Octave allows one such start every ten seconds.

## Limits

- **The page is isolated.** It has no network access, no external library and no storage of its own. Ask for everything to be drawn from Python.
- **It needs the session.** Once the session is closed, clicks do nothing. The page comes back when you resume it. Its clicks work again if the agent kept it in a variable, as `w` and `search` are here, and if the data they read was [saved](../how-it-works/python-session.md#what-is-saved).
- **Its code runs as you.** What a click runs in Python has your permissions. If a button deletes or sends something, ask for a confirmation.
- **It is not a website.** Only you see it, in Octave. To share it, ask for an HTML file with the data inside.

## Next

- [The app](../everyday-use/app.md): the panels around the conversation
- [Sort a hundred tickets](sort-tickets.md): a good source for a page with filters
- [Python API](../reference/python-api.md): `ui.view`, `ui.show` and the others

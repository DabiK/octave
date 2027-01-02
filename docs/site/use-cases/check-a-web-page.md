---
title: Check a web interface
description: The agent opens your page in a browser, clicks and types like a visitor, then looks at a screenshot.
---

Use this when a change must be seen to be believed: a form, a menu, a layout on a phone. The agent uses Chromium on your machine, without a window, and checks its own work before it tells you it is done.

## Before you start

The installer downloads Chromium with Octave. To check, run:

```sh
octave doctor
```

The line **Chromium (web tests and agent browser)** tells you if it is there. If it is missing, run:

```sh
octave update
```

If it is skipped, [run the installer again](../start-here/install.md) without `--skip-chromium`.

On Linux, Chromium also needs some system libraries, which Octave does not install.

To look at a screenshot, the model must accept images. `openai/gpt-6.2-sol` and `openai/gpt-6.3-astra` do. With a model that only reads text, the agent can still click, type and read the page.

## Ask for it

```prompt
Start the shop and check the login page in a browser. Try a wrong password, then look at the page on a phone-sized screen. Tell me what is broken, and fix it.
```

Say what to try and what should happen. "Check the page" alone leaves the agent to guess.

## What the agent runs

The agent writes all of this. It starts your server in the background and reads its first lines.

```python
import asyncio

server = await process.start("npm start")
await asyncio.sleep(3)
print(await server.tail(5))
```

It opens the page with `playwright-cli`, a command that comes with Octave, and asks what is on it.

```python
await bash("playwright-cli open http://localhost:3000/login")
page = await bash("playwright-cli snapshot --raw")
print(page.output)
```

```output
- textbox "Name" [ref=e3]
- textbox "Password" [ref=e4]
- button "Log in" [ref=e5]
```

The snapshot is the page as text. Each element has a reference, which the agent uses to type and click.

```python
for step in ["fill e3 ada", "fill e4 babbage", "click e5", "snapshot --raw"]:
    result = await bash(f"playwright-cli {step}")
print(result.output)
```

```output
- textbox "Name" [ref=e3]
- textbox "Password" [ref=e4]
- button "Log in" [ref=e5]
- alert: Wrong name or password
```

The text says the message is there. It does not say if it is readable. So the agent makes the window the size of a phone, takes a picture and looks at it.

```python
import os

picture = os.path.join(os.environ["TMPDIR"], "login.png")
await bash("playwright-cli resize 390 844")
await bash(f"playwright-cli screenshot --filename={picture}")
await repl.image(picture)
```

`repl.image` attaches the picture to the next call to the model. Last, it reads the errors of the page and cleans up.

```python
errors = await bash("playwright-cli console error")
print(errors.output)

await bash("playwright-cli close")
await server.stop()
```

The outputs on this page are examples. Yours show your own page.

## What you see

In the conversation, you see each cell with its output, and the answer at the end. No browser window opens. To see the pages yourself, ask for the pictures:

```prompt
Save the screenshots in a folder named screenshots, and tell me their names.
```

## Make it yours

Reproduce first, then fix:

```prompt
Customers say the basket loses an item after a refresh. Reproduce it in the browser before you change anything. Fix it, then do the same steps again.
```

Compare before and after:

```prompt
Take a screenshot of the home page at 390 and 1440 pixels wide. Make the change, take them again, and tell me every difference you see.
```

Keep the check:

```prompt
Turn what you just did by hand into a Playwright test in our suite.
```

## Limits

- **It clicks for real.** A test order on your production site is an order. Give it a local or a test address.
- **Keep passwords out of the conversation.** What the agent types into a page is in its code, which goes to your model provider and is saved with the session. Use a test account.
- **It does not use your own browser.** It starts without your tabs, your extensions or your open accounts.
- **A picture goes to your model provider**, like the rest of the conversation. Each one uses some of the context.
- **A model can miss things** in a picture. Look at the screenshots yourself when the design matters.
- **The browser belongs to one session.** A fork does not get it, and it is closed with the session.

## Next

- [Long-running work](long-running-work.md): servers and other commands that keep running
- [Build a live page](live-page.md): have the agent draw a page for you
- [Instructions and skills](../everyday-use/instructions-and-skills.md): write down how your project starts, once

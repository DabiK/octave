---
name: playwright-cli
description: When building, fixing or checking a web interface, use Playwright CLI through bash() to reproduce issues, test user flows in the browser and inspect the page, console or network.
---

# Check a web flow

Run the local `playwright-cli` command with `await bash(...)` in the REPL. Octave sets up a browser session for each Python session. Keep the same working directory across calls and let the CLI select the session. You can use it directly without npx, MCP or a project skill installation.

1. Find the application URL in the project. If needed, start the server with `await process.start(...)` and check that it is ready. When fixing a bug, reproduce it first if possible.
2. Open the page and inspect the visible elements. Use the application's URL. Check each command's exit code and output before continuing.

```python
r = await bash("playwright-cli open http://localhost:3000")
print(r.exit_code, r.output[:1200])
```

```python
r = await bash("playwright-cli snapshot --raw")
print(r.exit_code, r.output[:2500])
```

3. Act on references from the latest snapshot, such as `playwright-cli click e12` or `playwright-cli fill e4 "Example"`. Read a fresh snapshot after navigation or page changes. Use `shlex.join` for dynamic arguments. Keep secrets out of code and commands.
4. Check the expected behavior after the change. Reload the page if necessary. If something goes wrong, inspect `playwright-cli console error` and `playwright-cli requests`. To check responsive layouts, try `playwright-cli resize 390 844`. For visual checks, attach a screenshot if the model supports images.

```python
import os, shlex
from pathlib import Path
capture = Path(os.environ["TMPDIR"]) / "screenshot.png"
r = await bash(shlex.join(["playwright-cli", "screenshot", f"--filename={capture}"]))
if r.exit_code == 0 and capture.is_file():
    await repl.image(capture)
else:
    print(r.exit_code, r.output[:1200])
```

5. Finish with `await bash("playwright-cli close")` and stop the server if you started it for this check. Report the flow you observed and any limitations. Octave removes temporary files when the Python session ends.

See `playwright-cli --help` or `playwright-cli --help snapshot` as needed. If Chromium is missing, run `npm run setup:browser` in the Octave directory. Respect the task's network constraints. If the browser remains unavailable, explain what the other checks established.

# Working in this repository

Octave gives a Pi agent one tool, `python_repl`, and lets it delegate to workers. These instructions apply to every agent editing this repository. Octave also loads them when working here.

## Commands

- Run `npm run setup:python` once to create `.venv/` with CPython 3.14.2 and `dill` via `uv`. Run `npm run setup:browser` once to install Chromium for the web scenarios.
- Run `npm run check` before each commit. It checks types, runs the tests, verifies TUI scenario coverage and runs web scenarios in Chromium. Tests use real Python kernels and a real browser, without external network or model calls. Run only one suite at a time on this machine. Parallel suites cause timeout failures. A failure that repeats in isolation is real.
- GitHub Actions runs the same `npm run check` on every PR and on `main` (`.github/workflows/check.yml`, Linux).
- Gherkin covers interfaces only and stays in French. Test the engine, session, launcher, local server and Python harness with `node:test` without feature files.
  - `features/web/*.feature` describes the page from the user's perspective. cucumber-js runs these scenarios in Chromium with `npm run check:web`. To run one file, use `npx cucumber-js -p cible features/web/fil.feature`. Steps in `features/web/steps` must interact and assert through page objects in `features/web/pages` against a simulated engine using the real log, hub and server in `features/web/support`. Missing or ambiguous steps fail the suite.
  - Every `Scénario:` in `features/tui/*.feature` needs an active `node:test` with the exact same literal title. No `skip` or `todo`. The checker is `node scripts/check-features.ts`.
- `npm run chat` (TUI), `npm run gui` (Electron) and `npm start -- "request"` call real models and incur costs. Keep these out of tests.

## Architecture

- `src/cli.ts` → `AgentSession` (`src/session.ts`) → Pi agent and `python_repl` (`src/repl-tool.ts`) → one Python kernel per agent.
- Interfaces observe Pi events via `onAgent` and host events via `onTrace`. They do not drive execution.
- The web interface lives in `gui/`. Data flows from `protocol/` (headless client) through `store/` (frame reducer) to `pages/` and `components/` (Preact, reading only from the store). `gui/server/` serves it locally. See `docs/interface-web.md`.
- `SessionLog` in `src/session-log.ts` writes `events.jsonl` with `schemaVersion` 1. Additions must remain compatible with existing readers.

## Rules

- Expose primitives. Let the agent or repository decide how to use them. Do not enforce policies such as plan validation or work limits in the harness.
- Never log secrets, Python output, shared state values or private reasoning. Log names, versions, sizes, counters and bounded, redacted excerpts (`excerpt`) of messages and cell code.
- Never read global Pi or Codex authentication.
- Every fix or feature needs an offline regression test that failed before the change.
- `docs/site/` is the published user documentation, in English (https://octave.iamdabi.com/docs/). When a change affects a command, an option or a screen, update its pages and pictures in the same PR, as `docs/site/README.md` explains. Retaking pictures needs the private `octave-site` repository. Without access, list the outdated pictures in the PR. The French pages in `docs/` stay separate and are still maintained.
- Use English for application text, model instructions, built-in help and code identifiers. Preserve the user's language in replies. Keep French documentation and commit messages in French.
- Use `type: phrase à l'infinitif` for commits (`feat`, `fix`, `docs`, `test`, `bench`, `chore`). Keep one subject per commit.

## Review

- A distinct reviewer reviews every change before merge. Give them the diff, validation criterion and these instructions. Omit the developer's summary.
- Open one PR per batch with the validation criterion, checks performed and their results.

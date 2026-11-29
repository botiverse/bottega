# bottega

Bottega itself: the desktop app, the command line, and the loop that asks a
model. The world it steps — windows, apps, the screen — is
[`core/`](../core/)'s, and the apps are [`apps/`](../apps/)'s. The idea is in
the root [`README.md`](../README.md); the reasoning behind each decision,
with what was measured, is in [`docs/design.md`](../docs/design.md).

```text
  ┌ w6 editor · solver.py ─────────┐   one file, one window
  ┌ w7 terminal · $ pytest -q ─────┐   one command, one window
  ┌ w8 files · grep "connect" ─────┐   one search, one window
  ┌ w3 notes ─┐ ┌ w4 tasks ─┐ ┌ w5 journal ─┐   locked: the agent's memory
  ─── screen · step 14 · ~9k/219k tok ───
```

Each step renders the windows to text, asks the model once, and applies the
actions. Nothing is kept between steps but what is in a window.

Getting it running, the desktop and the everyday commands are in the root
[`README.md`](../README.md#use-it), and [`desktop/README.md`](desktop/README.md)
is the desktop's tour. This file is the rest. Write `node bottega/src/cli.ts`
where it says `bottega`.

## The command line

`solve` creates a session, posts the task into the chat window and steps
until the agent yields. The rest look at a session, or at what a run left
behind:

```text
list · delete · models       sessions here, and the providers and models on offer
solve                        one task, run until the agent stops
render · windows · budget    the exact prompt this turn; the windows in paint order; what each costs
wm · set · script            drive the window manager by hand; change a session's knobs; queue a faux turn
trace · replay               a run as an animated window manager (HTML); re-run a recording and diff it
notify                       tell a session something happened, from a script: a line on its screen, or a turn
app                          the apps on this machine: add from a path, a repository or a URL; list, update, remove; check to write one
```

`bottega <command> --help` for each. `--context N` asks the request to cost
about N tokens; `--apps a,b` picks which apps a session may open;
`--feature <name>` turns on one of the switches in `core/src/features.ts`.
The `faux` provider runs the apps for real with the model's turns taken from
a queue, which is how the tests and the scripted benchmarks work.

An app is a package — a directory with `agent-app.json`. `bottega app add`
takes one from a path, `owner/repo[/dir][@ref]`, or a git or manifest URL,
shows what it is and what it can reach, and keeps it under `~/.bottega/apps/`,
where every session, the desktop's Settings › Apps and every other host on
the machine find it. `bottega app update` fetches again; `check` is for
writing one. An app over a remote MCP server signs in once — Sign in under
Settings › Apps, or `bottega app auth linear` — and `bottega app signout
linear` forgets the tokens. git and GitHub ship as CLI manifests; Linear,
Notion, Jira, Calendar and Gmail as MCP manifests over the services' own
servers. [`docs/writing-an-app.md`](../docs/writing-an-app.md) has the formats
and how to publish.

## Keys, models, endpoints

Keys are read from the environment or from `~/.bottega/.env`, never from the
working directory; the desktop's Settings writes the file. Providers, models
and wire protocols come from pi's `pi-ai`; the model list is asked of the
services themselves and cached under `~/.bottega/catalog/`, so a model the
service serves is one bottega can choose.

A ChatGPT plan is reached through the login the Codex CLI keeps in
`~/.codex/auth.json` (`$CODEX_HOME` moves it): its models are the
`openai-codex` provider, called ChatGPT, with no key. bottega reads the file on
every request and writes it only to refresh a token near its end, the way Codex
does, so the two stay signed in together; where the file cannot be written —
a container given it read-only — it does not refresh at all.

An endpoint pi has no entry for — a proxy, a gateway, a box on the network —
goes in `~/.bottega/settings.json` under `endpoints`, and is then a provider
like any other. The desktop has a form for it; by hand:

```json
[{ "id": "my-proxy", "name": "My proxy",
   "api": "openai-completions",
   "baseUrl": "https://gateway.internal/v1",
   "models": [{ "id": "gpt-4o", "context": 128000, "reasoning": false }] }]
```

Its key is `BOTTEGA_KEY_<NAME>`. The context window is yours to state, because
the screen is sized from it and nothing on the wire says what it is. A model
that reads images says `"images": true`; one that does not say is sent text
only.

Requests go through the proxy the environment names; the desktop, launched
from the Dock with no shell environment, asks the system for its proxy
instead. `BOTTEGA_IDLE_TIMEOUT_MS` is how long a provider may stay silent
mid-answer before the step is given up.

## Sessions

Sessions live under `~/.bottega/projects/<project>/<id>/`, one directory each,
so nothing is added to the project and nothing leaks into a commit.
`BOTTEGA_HOME` moves the lot. A session holds the whole workspace as one
diffable JSON file, the conversation, one frame per step, the usage, and the
last prompt. The board's file sits one level up, shared by every session of
that directory.

## Tests

```sh
npm test         # in bottega/: the loop, the sessions, the wire format, the desktop's main process
```

Every assertion is about what the model would see or what is on disk, never
about internal state.

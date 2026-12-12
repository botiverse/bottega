# @botiverse/bottega

The bottega agent without its desktop: the command line, and one session
that another program drives. bottega keeps an agent's state in apps — files,
a terminal, chat, notes, a plan — not in its context: the context is a screen
of their windows, rebuilt from them whenever that is best, so it never needs
compressing. [The repository](https://github.com/botiverse/bottega) explains
how, and has the desktop app.

```bash
npm install -g @botiverse/bottega   # the bottega command
npm install @botiverse/bottega      # for a program
```

Node 24 or later. A host that carries bottega inside its own executable runs
`@botiverse/bottega/bottega.cjs`, the command line in one file with its npm
packages inside.

## A session a host drives

`bottega serve` runs one session over JSON lines on stdin and stdout. Each line
in is a command, `{id, method, …}`, answered once by `{type: "response", id,
result}` or `{…, error: {code, message}}`:

- `open {cwd, provider?, model?, thinking?, baseUrl?, apps?, instructions?,
  features?, context?, maxSteps?}` makes a session for that directory; `resume
  {sessionId, cwd, thinking?, instructions?, context?, maxSteps?}` takes one
  up again.
  A `thinking` the model cannot run is refused. A turn takes as many steps
  as it needs unless `maxSteps` bounds it; one that repeats a call with the
  same result a dozen times is stopped, and ends `failed`. Both answer
  `{sessionId, root, provider, model, thinking, apps}`.
- `prompt {text, inputId?, origin?}` starts a turn; `steer {…}` puts the same
  into the turn that is running. An input whose `origin.kind` is not `user` is
  an event: it wakes the session and leaves one line saying where to look.
  Its `origin.source`, when bottega has an app by that name (Raft's `raft`),
  turns that app on in a session without it.
- `cancel` stops the turn; `dispose` ends the session, and under `bottega
  serve` the process.

Every other line out is something that happened: `ready`, then
`turn_started`, `said`, `action`, `note`, `step` (what a model call cost),
`screen` (the windows the agent saw when it took the step, as the model read
them), `input_dropped` and `turn_ended {outcome}`.

`instructions` is appended to bottega's own prompt.

`context` sets a session's context budget in tokens. If the host leaves it
out, bottega reads `defaults.context` from its home's `settings.json`. With
neither set, it uses the model's known context window, or its built-in
default for an unknown window. On `resume`, bottega reads the home setting
again rather than reusing the previous budget. Pass `context` on each call
to keep a host-chosen budget.

## From a program

```ts
import { CLI, serve } from "@botiverse/bottega";

// In a process of its own:
spawn(process.execPath, [CLI, "serve"]);

// Or in this one, over any two streams:
await serve(input, output);
```

`VERSION` and `PROTOCOL` are what `ready` reports.

## Models and keys

Every provider and model pi offers; `bottega models` lists them, and
`baseUrl` points one at another endpoint. `bottega models --json` prints the
ones a session can open on now, those of providers with a key or a login, as
`{models: [{provider, id, contextWindow, thinking, default?, …}]}`; `--stale`
reads the catalog on disk instead of asking each provider first. Keys come from the provider's usual
environment variable, or from `~/.bottega/.env`; `BOTTEGA_HOME` moves that
directory.

## Apps

The standard set (chat, notes, tasks, files, terminal, editor, journal,
board), the Raft, Slack, Discord and browser apps, and the manifests that
ship: git, GitHub, Gmail, calendar, Jira, Linear and Notion. `bottega app add`
installs CLI and MCP apps. A module app, written against `@bottega/core`, does
not load in this package yet: it needs the source tree.

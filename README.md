# Bottega

**An experimental agent harness where the context is a screen of app windows,
not a transcript.**

A *bottega* was a Renaissance master's workshop, where master and apprentices
worked on the same piece. This is that, for you and your agents: a workshop of
apps that both of you can see and both of you can use.

[![ci](https://github.com/botiverse/bottega/actions/workflows/ci.yml/badge.svg)](https://github.com/botiverse/bottega/actions/workflows/ci.yml)
[![license](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

The agent's world is the state of its apps: the files it has open, the
commands it has run, the conversation, its notes, its plan, its journal. A
session starts on one screen — a window onto each of those, rendered against
a token budget. From there the model keeps what was done and said: its
answers, a line for each call's result, the person's messages. What it saw is
not kept: each step adds only the windows that changed. When that history
grows long, would cost more to keep than to replace, or the provider's cache
has gone cold, it gives way to the screen drawn whole: the state, rendered
from the apps, in place of a summary a model would have had to write.

![the bottega desktop: a conversation on the left, the agent's windows on the right, in the order they are painted into the prompt](docs/desktop.png)

> **This is an agent that runs shell commands and edits files on your
> machine, as you, without asking.** Run it in a container or a disposable
> checkout, give it a key with a spending limit, and read
> [`SECURITY.md`](SECURITY.md) before pointing it at anything you care about.

## Why

Every mainstream harness keeps a message list: user, assistant, tool call,
tool result, forever. The prompt grows with time, and the only tools for
shaping it are truncation and summaries. bottega separates what the list
conflates. **State** lives in apps. **Context** is drawn from that state each
turn, sized in tokens. So:

- **Context is a budget, not a consequence.** Step 400 costs what step 4
  costs. A file read ten times is one window, showing the file as it is now.
- **Nothing is summarized.** Under pressure a window shows less of itself,
  then stands down to one line naming what is behind it; the state is intact.
- **Speaking is an action.** Text the model writes outside a tool call goes
  nowhere. It talks by posting into the chat window, and a turn ends when it
  calls nothing, or calls `wait`.
- **The person sees the same screen.** The desktop draws the agent's windows
  as cards, in the order the model reads them, with the cost of each.

## Use it

Node 24 or later and pnpm 11 (`corepack enable` picks the pinned version).
Nothing is built and nothing is put on your `PATH`.

```sh
git clone https://github.com/botiverse/bottega.git && cd bottega
pnpm install                 # links the packages, installs the hooks
```

A key goes in `~/.bottega/.env` or the environment; the desktop's Settings
writes it for you. Any one of `OPENROUTER_API_KEY`, `ANTHROPIC_API_KEY`,
`OPENAI_API_KEY`, `GEMINI_API_KEY` is enough, and an endpoint of your own —
a proxy, a gateway — is added in Settings › Providers. A ChatGPT Plus or Pro
plan needs no key: once the Codex CLI is signed in, its models are the
`openai-codex` provider.

### The desktop

```sh
pnpm --filter bottega start     # run it from this checkout
pnpm --filter bottega run app   # or install ~/Applications/Bottega.app, for the Dock
```

`Open a folder…`, then `＋` starts a chat about it; a sheet asks for the
model and which apps it has. Your screen holds the
conversation and the board you and the agent both work from; the agent's
screen holds its windows, with the cost of each, and a strip of steps that
scrubs back through what it saw. Settings (⌘,) holds the keys, the defaults
for a new chat, and each app's settings and sign-in.
[`bottega/desktop/`](bottega/desktop/) is the tour.

### The command line

`alias bottega="node $PWD/bottega/src/cli.ts"`. `solve` takes one task in one
working directory and steps until the agent stops:

```sh
bottega solve --provider openrouter --model moonshotai/kimi-k3 \
  --workdir ~/some/project -- "make the failing test pass, then tell me what was wrong"
```

```text
solve                        one task, run until the agent stops
list · delete · models       sessions here, and the providers and models on offer
render · windows · budget    the exact prompt this turn; the windows in paint order; what each costs
trace · replay               a run as an animated window manager (HTML); re-run a recording and diff it
app                          add an app from a path, a repository or a URL; list, update, remove, auth
```

`bottega <command> --help` for each; [`bottega/`](bottega/) has the rest:
the knobs, custom endpoints, where sessions live. Apps are installed for the
machine — `bottega app add owner/repo` — and the desktop and every other
host find them.

The same world inside [pi](https://github.com/earendil-works/pi-mono)'s
loop and terminal: `pi -e hosts/pi/bottega.ts`.

## How a turn works

```
     ┌───────────────────────── the screen, one user message ─────────────────────────┐
     │ files  project/  3 entries       editor  SPEC.md  ln 1-7/7     terminal  $ pytest │
     │ notes  (what you learned)        tasks  (the plan)             journal  s1.1 …   │
     │ chat   user: make the tests pass                               turn   user: …    │
     └────────────────────────────────────────────────────────────────────────────────┘
                     │                                                    ▲
                     ▼  one completion                                    │  windows change
              read / write / edit / sh / chat_post / tasks_add  ──────────┘
```

1. **Render.** Every window is painted into one text screen. A step sends it
   whole only when the history gives way; otherwise it sends the windows that
   changed, the lines already shown folded, behind everything sent before, so
   the provider's cache reads all but what is new.
2. **Infer.** The model gets the system prompt, the screen and the tools.
3. **Apply.** Each call is a verb of an app — `read` is the editor's, `sh`
   the terminal's, `chat_post` the chat's — and its result lands in the
   window it belongs in. The screen is redrawn.

The agent's memory (notes, plan, journal) is locked into the screen: it
cannot close them, so it writes down what it learned before it closes the
window it learned it from.

## What is here

| | |
| --- | --- |
| [`bottega/`](bottega/) | Bottega itself: the desktop app, the command line, and the loop that asks a model. Everything below is what it is made of, or what is built on it. |
| [`core/`](core/) | The world: windows, the render, the app contract, the two halves of a step. Knows no model and no app. |
| [`framework/`](framework/) | What turns a declaration into an app and a package into an installed one: a CLI or MCP app from a manifest, `install`, and `host` — the home, the settings and the set of apps every host shares. |
| [`apps/`](apps/) | The apps that ship: files, editor, terminal, chat, notes, tasks, journal, board, Slack as code; git, GitHub, Linear, Notion and more as one `agent-app.json` each. |
| [`ui/`](ui/) | The components a window is drawn with for a person. |
| [`headless/`](headless/) | The command line and `bottega serve` as one npm package, `@botiverse/bottega`, for a program that runs agents. |
| [`hosts/`](hosts/) | The same world under somebody else's loop: [`pi`](hosts/pi/), as an extension. |
| [`examples/`](examples/) | An app somebody else might have written: [`handoff`](examples/handoff). |
| [`spec/`](spec/) | The [Agent App specification](spec/agent-app.md): what a package is, what `agent-app.json` holds, how one is published and installed — and [why](spec/rationale.md). |
| [`bench/`](bench/) | Terminal-Bench next to Claude Code and pi, and the smaller benchmarks the design was tuned on. |
| [`docs/`](docs/) | [Writing an app](docs/writing-an-app.md); [how the code is divided](docs/architecture.md); and the [design](docs/design.md), with the argument and the measurements behind each decision. |

## Status

Experimental. On Terminal-Bench 2.1 with DeepSeek V4.1 Flash, measured in
September 2026 before the history worked as described above, on the 84 tasks
every harness finished cleanly, bottega solves 46, Claude Code 53 and pi 60,
and costs more than either: $13.8 against $9.7 and $3.4, at what OpenRouter
bills for DeepSeek. pi reads 93% of its prompts from cache and runs at a
quarter of bottega's cost. The design holds a long task in a small screen, and
does not yet win.
[`bench/terminal_bench/results/`](bench/terminal_bench/results/) has every
run on file, with its caveats. Interfaces will change before 1.0.

Contributions: [`CONTRIBUTING.md`](CONTRIBUTING.md). Agents changing this
code read [`AGENTS.md`](AGENTS.md). Licensed under
[Apache 2.0](LICENSE).

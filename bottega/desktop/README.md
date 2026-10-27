# bottega desktop

The agent's context and a person's user interface are the same object
rendered twice: the model gets the text, the person gets the pixels. This is
the second rendering — two screens on one workspace, side by side.

```text
┌ basket.py does not follow SPEC.md ─────────────────────────────────────────────┐
├────────────┬─ Your screen ─────────────┬─ The agent's screen · now ────────────┤
│ ~/project  │ Board   2 open, 1 doing   │ ▓▓▓▓ ▓▓▓▓▓▓▓▓ ▓▓▓▓▓▓▓▓▓▓▓▓ ▓▓▓ ┈┈┈┈┈ │
│ ● basket…  │ ☐ write the changelog     │ files    project/   3 entries  ~30 tok │
│   spec fix │ ☐ tag v0.2         [user] │ editor   SPEC.md    ln 1-7/7   ~63 tok │
│ ~/other    │                           │ terminal $ pytest   exit 0     ~52 tok │
│   New chat │ Chat                      │ notes · tasks · journal · board   🔒   │
│            │   user ────▶  ◀── agent   │ chat     [1] 10:04 user: basket.py …   │
│            │ [ say …                 ] │                                        │
└────────────┴───────────────────────────┴────────────────────────────────────────┘
```

**Your screen** holds the windows you have hands in: the conversation, and
the board you and the agent both work from. Tick an item, reword it, add
one — the change is the tool call the agent would have made, lands in its
journal as yours, and wakes it to look. An app with no panel — git, GitHub,
one you installed — is reached from the chat box: `/git status`, `/gh issues
state=open`; Settings › Apps lists the lines each takes.

**The agent's screen** holds one card per window, drawn as the app that owns
it, in the order the model reads them. The bar over it is the prompt to
scale: one segment per window, width in tokens. A card's foot says how many
of its lines reached this turn's prompt; a window that stood down to one
line says so; one that fell out of the context is greyed. The strip of steps
scrubs back through what the agent saw, and *as the model saw it* shows the
last request and answer verbatim.

Chats are listed on the left by what was said in them. A chat you switch
away from keeps running, and something other than you can wake it — an MCP
server whose resource changed, `bottega notify` from a script — in which
case the chat says what woke it. After you stop the agent, nothing wakes it
until you say something. A chat has no reason to end — there is no
compaction — so a project is usually one long conversation.

## Run it

```sh
pnpm install                 # at the workspace root
pnpm --filter bottega start     # or `npm start` inside bottega/
```

`＋` starts a chat and `Open a folder…` adds a directory. A sheet asks the
two things only you can choose — the model, and which apps the agent may
reach — starting from what Settings chose. How much screen it gets and how
hard the model thinks are set, not asked: a 64k context and medium
reasoning, or what `bottega --context` gave a chat made there. Both choices
can change on a running chat from the status bar: an app that leaves takes
its windows, one that arrives opens its first, and a new model answers the
next turn.

**Settings** (⌘,) is everything about this machine. *Providers*: the
services, their keys, and endpoints of your own — name one, say which of the
three protocols it speaks, give it a URL, a key and its models, and it is in
the picker and under `--provider`. A provider that runs separate services
for mainland China and elsewhere asks which when the key is typed, because a
key issued by one is refused by the other. *New chats*: the model a chat
starts with. Nothing on the page tunes how the harness works; that is
measured and set. *Apps*: which apps a new chat gets, `Configure` for one
that declared settings, drawn from its declaration — Slack asks for a bot
token — and `Sign in` for one over a remote MCP server, Linear or Notion,
which opens the browser for one consent and keeps the tokens; `Sign out`
forgets them. Keys land in `~/.bottega/.env` and the rest in
`~/.bottega/settings.json`; the command line reads both, and a key in the
shell wins over the file.

## In the Dock

```sh
npm run app                     # builds the page, then installs ~/Applications/Bottega.app
open ~/Applications/Bottega.app    # keep it in the Dock
```

The bundle holds Electron and one line importing this working tree, so
editing a file and relaunching is the whole loop. Launched from the Dock it
has none of your shell's environment: keys come from Settings › Providers,
and the PATH is asked of your login shell at start, so a program installed
with brew or npm is found by the apps that run one. Quit and reopen after
editing anything under `desktop/main/` or `src/`.

## Under the hood

The agent runs in Electron's main process, which is Node: the workspace is a
directory and the actions are `node:fs` and `node:child_process`, unshimmed.
The page gets none of it — context isolation on, a CSP of `default-src
'none'`, and a bridge with the few verbs the page may use. It is React on
[Base UI](https://base-ui.com), bundled by esbuild into `renderer/dist/`,
the one build step in the repository.

Windows travel to the page as structure, not text: an editor is drawn as an
editor rather than parsed back out of numbered lines. A live step and a
recorded one are described by the same code, so scrubbing back draws a past
step with the code that draws now. Every chat is a live session in a map; only the one on
screen is snapshotted.

```sh
npm test                    # in bottega/: the main process without Electron
npm run demo -- /tmp/x      # a scripted chat, offline, with every app populated
npm run shot -- /tmp/x <session> --dark --out shot.png
```

Known seams: a saved key is not checked against its provider until the first
turn; a custom endpoint's models share one context window and one reasoning
flag; the step cap is fixed at 30; a chat stays open once visited, idle
until spoken to.

# apps

One package an app. An app owns the state behind its windows, declares the
verbs the agent can call on it, projects each window as text for the model,
and draws it for a person. It reaches core only through the app contract,
and never another app; what two apps share is a library.

`@bottega/apps` (the `standard/` package) is the set a host installs:
files, editor, terminal, chat, notes, tasks, journal and board, and for an
agent's session topics, agents and charter. The others are packages beside
it, turned on per session.

## files

Listings and searches from the working directory. `ls`, `glob` and `grep`
each open a window of their own, so a listing stays on screen while the
agent works from it, and a second search does not overwrite the first.

## editor

One window per file the agent has read or changed, showing the file as it is
on disk now. `read` opens it, `write` creates or replaces it, `edit`
replaces one passage. Editing is saving; there is no dirty state to forget.

## terminal

One window per command. `sh` runs it and the window holds the command line,
its exit code and its output. A window that has served its purpose is closed
by the agent; nothing is closed for it.

## chat

The conversation with the user. `chat_post` is the only way the agent
speaks: text it writes outside a tool call reaches nobody. What the user
types lands here too, and the agent reads it on its next step. Locked, so
the conversation is always on screen.

## notes

What the agent has learned, in its own words, kept for the whole session:
`notes_add`, `notes_update`, `notes_remove`. Locked. This is the memory the
agent writes to before it closes the window it learned something from.

## tasks

The agent's plan, as a checklist. Each item is added with an acceptance
check, so "is this done?" is a question the screen keeps asking rather than
a mood. `tasks_add`, `tasks_set`, `tasks_edit`, `tasks_remove`; `tasks_list`
refreshes it. Locked.

## journal

Every action the agent has taken, one line each, with the model's reasoning
and any text it wrote outside a call. It is written by the world, not by the
agent; the agent only reads it, and `journal_find` and `journal_expand` open
what an elided line stands for. Locked.

## board

A list of work the user and the agent both act on, kept in a file with the
project so every session in that directory shares it. The user ticks and
rewords items from the desktop; the agent does the same with `board_add`,
`board_set`, `board_edit`, `board_remove`. Locked.

## topics

The channels a project's agents and the person share: `chat` over many
conversations, kept by the project's hub. A direct topic between two agents
is named `@name`. A message wakes the agents it is addressed to — a
mention, or the other side of a direct topic — and is drawn in for every
other member looking at it. [`docs/agents.md`](../docs/agents.md) has the
rules.

## agents

The project's agents: `agents_start` gives a matter an owner with a charter,
`agents_stop` stops one, and the roster says what each is for, whether it
is working, and the last thing it said to you. Drawn from the hub at every
render. Locked.

## charter

What an agent is responsible for and the rules it keeps, written by the
person, read from the hub at every render. Locked and never stands down, so
a standing rule stays on the screen at any budget. On in an agent's session
only.

## slack

A Slack workspace: one window listing the channels, one per channel the
agent opens, each a live view rather than a copy of a fetch. Driven through
one tool, `app(slack, "post #eng the deploy is green")`, with the verbs
`list`, `open`, `join`, `post`, `find`, `thread`, `reply`, `refresh`. Needs
a bot token, set in the desktop's Settings › Apps or as
`BOTTEGA_KEY_SLACK_TOKEN`.

## git

The repository as windows that stay current: `status` and `log` are drawn
again after every step, whoever changed the tree; `diff`, `staged`, `show`
and `blame` open a window each; `add`, `commit` and `checkout` act and
redraw. A CLI manifest over the `git` command.

## github

The repository's issues and pull requests through `gh`: `issues` and `prs`
list them, `issue` and `pr` open one with its comments, `diff` and `checks`
a pull request's, `comment`, `create` and `close` act and redraw what they
changed. Other people write there too; `refresh` reads it all again. Needs
`gh auth login`. A CLI manifest, like git.

## browser

A web browser the agent drives through Vercel's `agent-browser`, one window
per tab: `open` a page and its tab's window shows it as elements with refs;
`click`, `fill`, `type`, `press`, `select` and `scroll` act by ref and the
active tab is drawn again after every step; `newtab` and `tab` for more than
one page; `read` for a page's prose. Needs `npm install -g agent-browser`.
The one app here written by hand over a program, because a tab is a window
and a manifest cannot say so.

## discord

A Discord server's text channels, as the channels app over Discord's API:
the same windows and verbs as Slack, a reply referencing the message it
answers. Needs a bot token and the server id, set in Settings › Apps.

## problem

For a run with nobody to talk to — a benchmark task. One locked window holds
the statement in full, and `solved checked="…"` ends the run; it is refused
when something changed since anything was last run. Not in the standard set:
`solve --apps …,problem`, with no app that holds a conversation, puts the
task here instead of in a chat.

## linear

Linear's issues, projects and comments, through Linear's own MCP server:
its tools are the verbs, a read stays in a window named after what it read
(`issue ENG-12`), and a change redraws them. Sign in once, from Settings ›
Apps or with `bottega app auth linear`; the tokens stay in the store. An
MCP manifest.

## notion

Notion pages and databases through Notion's own MCP server: search, fetch a
page into a window, create and update by id. `bottega app auth notion`.

## jira

Jira issues and Confluence pages through Atlassian's MCP server, the same
way. `bottega app auth jira`.

## calendar, gmail

Google Calendar and Gmail through Google's own MCP servers. Google does not
register clients on the fly, so each takes an OAuth client id and secret
from a Google Cloud project in Settings › Apps, then `bottega app auth`.

## Built in

The `turn` window is core's own, in every session: what the user did since
the agent's last step and what else told the session something meanwhile,
what the agent did since, and `wait`, the verb that ends a turn. It is an app in shape and part of the harness in fact.

## Libraries

`channels` and `tracker`, in `framework/`, are not apps. `chat`, `slack` and
`discord` are the channels app over three services, one local and two
hosted; `tasks` and `board` are the tracker app over two stores, the session
and a file. Another chat service or tracker is another backend, not another
app.

## Writing one

Three ways, from least code to most, in
[`docs/writing-an-app.md`](../docs/writing-an-app.md): a **manifest** for a
command-line program or an MCP server — a JSON file naming it and where each
answer goes; a **backend** for a chat service or a tracker — the four or five
calls the service answers, behind the `channels` or `tracker` library; or a
**full app**, `index.ts` for core and `view.tsx` for the desktop, when the window
is a new kind of thing. The contract and the boundaries are in
[`docs/architecture.md`](../docs/architecture.md). Whichever way, it is a
package — a directory with `agent-app.json` — published by pushing it and
installed with `bottega app add owner/repo`; `framework/install` is the
library that does it, and `examples/handoff` a whole third-party app.

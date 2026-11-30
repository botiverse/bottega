# Design notes

Why things are the way they are, with what was tried and what was measured.
The root README says what bottega is and
[`architecture.md`](architecture.md) how the code is divided; this is the
argument behind both. Sections stand on their own. Every number was measured
when its section was written, and dated where it matters; `bench/` holds the
runs. Why an app is packaged and installed the way it is: [`spec/rationale.md`](../spec/rationale.md).

## The screen

### What a context setting buys

`--context 32000` asks the request to cost about 32,000 tokens as the provider
counts them, and that is all it means. What is left for windows is that minus
the fixed parts — the system prompt and every tool schema, 6,791 tokens between
them for the default apps by the estimate everything is budgeted in, four
characters to a token (2,389 prompt and 4,402 schemas, measured 2026-10-24;
held under an 8,000 ceiling by `bottega/src/overhead.test.ts`, which prints who
is spending when it is breached).

The estimate is not what providers count. Over 1,412 recorded steps of
2026-10-23 and 24, Claude counted the fixed parts 1.43 times the estimate and
the screen 1.87 times, DeepSeek 1.09 and 1.35, GPT-6 0.86 and 1.26; taken at
its word, the estimate let a "64k" Claude Haiku session average 78,725 tokens a
request and reach 105,185. So a session learns both ratios from the usage the
provider reports, starting from what the machine last learned of the model or
else its family's (`core/src/tokens.ts`), and its screen is what the context
leaves in the model's tokens: at 32k, 11,919 estimated tokens on Claude, 18,220
on DeepSeek and 20,761 on GPT-6, where all three used to get 25,209. Replayed
over those steps, the learned count was within 0.4% of the provider's at the
median step (`bench/tokens`). A smaller screen at the same setting costs steps:
on the marathon day at 16k on DeepSeek, three runs a side, the share of steps
over the context fell from 39.3% to 0.2% and the calls a day rose from 109 to
183. The old `--context 16000` bought what 21,400 buys now, and at 21,400 the
day took 105 calls and the same dollars, with no step over the context.

Before either of those, a 32k session got about 18k: a quarter of the context
was held back for the model's reply. That is space kept against an
accumulation the screen does not allow: a reply stays in later prompts only
while it fits the screen budget, and goes when the screen is drawn whole
again. What the answer costs is room inside the *model's*
window, so it is subtracted there: the screen is the smaller of the two bounds,
and the second binds only when the policy approaches what the model can hold.

The old rule also fell hardest where this experiment lives. It took
`min(32k, 25%)`, a quarter of a small context and an eighth of a large one, so
a deliberately tight screen — the setting most worth studying — paid the most
for a bound that was not binding. The reserve survives in one case: an unknown
model, where there is no window to clamp against.

### What is kept between steps

The screen is the state; what the model did and was told is the history, and
the two are kept apart (`core/src/context.ts`). A session keeps a record: the
person's messages, the model's answers with their reasoning (through the
provider's reasoning channel, never as screen text), a one-line receipt for
each call, and the guard's line when a turn was held open. What the model saw
is not in it. The first request shows the screen whole; each step after
appends the windows that changed, each run of lines a window had shown before
folded into one, so a request is the last one plus what is new, and a prefix
cache reads all of it but that.

The history gives way to the screen drawn whole, nothing kept after it but a
line saying so, at three points. The first is rent or buy, at the model's own
prices: once what the requests since the last screen paid to read the history
again reaches what replacing it costs, which is writing the screen to the
cache and the model's answers and reasoning it drops, the one part no app
holds, at the model's output price. The second is when it would pass 90% of
the room. The third is when the provider's cache has gone cold, since the
next request reads all of it at full price and full prefill time. The screen is then the compaction: the state
rendered from the apps, current and complete, where a conventional loop asks a
model for a summary. It costs no call, and what the agent must not lose it
keeps in its notes and plan, which every screen carries. The windows get half
the room and at most 16,000 tokens, a whole screen stands down any window
still for 20 steps, and a conversation numbers each message once, so a new
message is one more line rather than every handle moved by one.

Until 2026-11-28 the screen was drawn whole at each of the person's messages
and the transcript dropped there. Served on Raft through OAR with
qwen3.8-27b, reading the room over two stages of six runs each, the record
scored 7.8 of 13 against 7.1 for that, 7.8 for pi and 7.3 for Claude Code, and
varied least. Replayed on a recorded DeepSeek week, appending rather than
drawing the screen whole at each message took the input read from cache from
61% to 78% at 32k and from 67% to 85% at 64k.

### The unit is tokens, not rows and columns

The first version modelled a window as `rows × cols` and clipped lines at the
right edge. That was wrong: **a context is one-dimensional**. There is no
width to clip against and no physical edge to justify losing text — and "20
rows" is a meaningless budget when one row of prose and one row of code differ
by an order of magnitude.

So a window declares a **token budget**, its content is filled from its anchor
until that budget is spent, and nothing is ever clipped or wrapped. The screen
budget is shared out the way water fills a row of vessels: each window is
offered its weighted share, whatever it cannot use goes back, and the surplus
runs round again until nothing is left to give or nobody wants more. A window
asking for 200 tokens takes 200, not a fifth of the screen. The window-manager
*logic* is borrowed; the geometry is not.

The side-by-side `columns` layout that came with the 2-D model is gone. It cost
3× the tokens of the sequential rendering for identical content, and it was
pretending to a dimension that does not exist.

## Apps and their verbs

### A verb, and the two doors to it

An app declares `verbs` — a name, a description, a typed parameter schema,
and the `run` that does it. No app registers a tool; core decides how
each verb is reached, and there are two ways.

A **standard** app's verbs are tools of their own, `<app>_<verb>` with the
schema the verb declared, so a small model is never asked to compose a line
of text: `tasks_set(id="t1", status="done", note="ran in 40s")`. They are
listed under the app in the system prompt, and the prompt teaches seven by
the bare names every agent already knows — `read write edit ls glob grep sh`.

An **installable** app — `slack` — is reached through one tool that never
changes shape:

```text
app(app="slack", input="post #eng the deploy is green")
```

`sh` is the one door to every program on the machine and this is the one door to
an installed app, for the same reason: a fixed schema is what makes the thing
behind it *installable*. A tool set that grows when an app is added rewrites
the tool schemas and the system prompt, and every cached prefix sits behind
those — so an app that shipped tools of its own could not be added to a running
session. The line is parsed against the verb's own schema (the grammar is
§4.2 of [the specification](../spec/agent-app.md)) and dispatched to the same
`run` a tool call reaches. Its catalog is a block at the top of the screen,
not the prompt:

```text
─── apps · 1 installed · `app(name, "verb …")` drives them ───
slack — the team's chat: public and private channels, and the threads under them. One window lists them, one per channel you open, each a live view rather than a copy of what you last fetched
  list — Fetch the channel list, or refresh it.
  open <channel> — Show a channel's recent messages in a window of its own.
  join <channel> — Become able to read and post in a channel the list marks `not joined`.
  post <channel> <text> — Say something in a channel.
  find <channel> <query> — Search a channel's history.
  thread <channel> <n> — Open the thread hanging off a message, in a window of its own.
  reply <channel> <n> <text> — Say something in the thread under a message.
  refresh — Re-read every channel and thread window that is open, and the list.
```

The `app` tool is only offered when an enabled app is installable, so a
workspace without one pays nothing for it. Enabling `slack` adds exactly one
tool schema and repaints one block of the screen.

The person's door is the same one: a panel calls the tool by name, pi's
`/act board add …` goes through the text parser, and either is written into
the journal as theirs — `[user] board_add(…)`.

### Six things to do to an object

Everything the agent can do is one of six things to some object: **read, write,
edit, search, delete, close** — plus **open**, which almost never has to be said
because reading, writing or running something opens the window its result belongs
in. The window controls are core's own: `open(app, arg?)`, `close(target,
note?)`, `focus(window)`, `scroll_window(window?, by?, to?)`, `resize(window?,
tokens)`.

Laying the set out this way made the gaps visible. Each blank below is blank
on purpose, with a reason.

| object | open | read | write | edit | search | delete | close |
|---|---|---|---|---|---|---|---|
| **file** | automatic | `read` | `write` | `edit` | `grep` `glob` `ls` | `sh rm` | `close <file>` |
| **note** | automatic | always on screen | `notes_add` | `notes_update` | — small | `notes_remove` | — locked |
| **plan item** (`tasks`) | automatic | always on screen | `tasks_add` | `tasks_set` `tasks_edit` | `tasks_list` — small | `tasks_remove`; `tasks_set dropped` keeps the row | — locked |
| **board item** | automatic | always on screen | `board_add` | `board_set` `board_edit` | `board_list` — small | `board_remove`; `board_set dropped` keeps the row | — locked |
| **journal** | automatic | `journal_expand` | written for you | — | `journal_find` | — | — locked |
| **chat** | automatic | always on screen | `chat_post` | — | `chat_find` | — | — locked |
| **channel** | `open <channel>` (`join` first, if refused) | on screen; `refresh` re-reads it | `post` `reply` | — | `list` `find` `thread` | — the service's | `close #eng` |
| **service** | — `--apps slack` | — the app's own name | — one app each | — | — | — | — |
| **command** | `sh` | on screen, standing down with age | `sh` | — | — | — | `close w7` |
| **search** | `grep` `glob` `ls` | on screen | re-run it | — | — | — | `close w6` |
| **window** | `open` | rendered | — | `resize` `scroll_window` `focus` | — | — | `close w4` |

**A sent message cannot be unsent.** `chat` writes and never deletes because the
user has already read it. Offering a retraction would be offering a lie.

**A history you can rewrite is not a history.** The journal is written by the
system, not the agent, and has no edit or delete. Its verbs are the ones that
make a record useful — find, and expand what was folded.

**A dropped item is information.** `tasks_set status=dropped` says *this was
considered and abandoned*, which is worth more than the row disappearing, and
the row stays with the reason on it. `tasks_remove` is for an item that should
never have been on the list; the two are different acts, and the board has the
same pair.

**Files are deleted through the shell**, as they are in every agent the model has
been trained on. A `delete` action would be a new spelling for something it
already knows how to do.

**Notes cannot be closed.** `close` is about the screen — a closed file is
still on disk, a closed window opens again — but a note exists nowhere except
the window showing it, so hiding one *is* forgetting it. That is
`notes_remove`, and it is a different act: one says *I am done looking at
this*, the other says *this was wrong*. They must not share a spelling.

### Closing carries a note

`close` takes an optional `note`, kept after the window is gone. Not to save a
step — `notes_add` and `close` fit in one step anyway — but because of *when*.
Once something is closed it is off the screen, and an agent whose only memory is
the screen has nothing left to write from, so a reminder in `close`'s **result**
would arrive one step too late. The parameter is the reminder, and it sits at the
moment the decision is being made.

Two properties keep it honest. It is **optional**, because making the agent
produce a finding before it is allowed to put a file down would tax the exact
behaviour this is trying to buy. And it is taken **before** anything closes, so
mistyping the target does not also cost the agent the thing it was keeping.

### Two rules about closing

**An app is closable exactly when its contents exist somewhere else.** The
editor's files are on disk; the terminal's commands can be run again; the files
list is the filesystem. Chat, notes, tasks, the board and the journal are the
only copy of what they hold — or, for the board, the copy the person is
looking at too — so they are locked and cannot be closed.

**Close granularity is not an app's business.** One file, one window; one
command, one window; one search, one window — so closing one of them is closing
a window, and there is one mechanism rather than one per app. `close` names the
*thing* (`close solver.py`) and the window manager resolves it to the window
showing it; there is always such a window, so no app has a close hook.

### Which windows hold one thing

**Sequence windows hold one object each.** A file, a command, a search. These are
*results* — the agent made one, looked at it, and will not touch it again. They
arrive one at a time, go cold in the order they arrived, and do not all fit.
All three properties are the window manager's to exploit: paint the cold ones
first and they stay byte-identical, stand the poorest one down to a line,
retire the oldest. An app that kept them internally did all of this worse, and
invisibly.

**Locked windows hold a collection, on purpose.** The plan, the notebook, the
log, the conversation, the board. These are not results but *memory*, and a
collection is what they are for — a plan split across nine windows is not a
plan. They are small, they are always on screen, and they change rarely enough
that keeping them whole costs nothing.

So `notes` keeping many notes is not the same shape of mistake as the editor
keeping many files, even though both are "several things in one window". The test
is whether the app is imposing a layout on independent objects, or holding one
object that happens to have parts.

### `open` is the way back

Because closing is allowed, there has to be a way back that does not depend on
happening to trigger a read: `open <app>`. It also gives a second terminal to
leave a server running in. Reaching for it should stay rare — a verb opens its
app's window when there is none, so `notes_add` works with no notes window the
same way `read` works with no editor.

### The conversation is a chat service with one conversation in it

`chat` is `channelsApp(localBackend)`. The same app as `slack`, over a backend
whose store is `conversation.jsonl` beside the session rather than somebody
else's API, so the two are one verb, `post`: `chat_post(text)` as a tool,
and `app(slack, "post #eng …")` as a line, because one app is standard and
the other installed. A real run used both in the same step, first try.

The point is not the little code that saves. It is that **"somebody said
something to you" becomes one kind of event with one shape**, whether they
said it in the terminal, in the GUI, or in a channel — which is what an agent
living in more than one place has to have.

A solo backend says `solo: true` and the app drops every place a channel would
have been named: `chat_post(text)`, no `list`, no channel window to open. Speaking
to the person is the most frequent thing the agent does all session, and a
channel name it has no choice about would be a tax on every turn plus a new way
to send a message nowhere. It also drops the catalog's second sentence, which
was describing a channel list to an app that has none.

Two things fell out of the move. The `Backend` contract now returns **objects
rather than argv** — a local store cannot produce a command line without
spawning a copy of the program it is inside — and nothing testable was lost,
because the seam the tests hold is `run`, one level down, so Slack's argv and
parsers are still covered. And `chat_send` is gone, so the four places
that asked "did it speak?" by comparing a tool name now ask one shared
predicate; four copies of a string comparison is how a rename silently stops a
benchmark counting anything.

### What the person said is never pushed off

A conversation window shows its tail, so in a long session the person's
earlier messages — where a standing rule is usually said — are the first
thing to go. On the marathon day (`bench/longrun`) at a 16k context, the rule
said first thing (`tests/` is read-only) was on the screen at 19–23% of steps
in three runs on DeepSeek V4.1 Flash and was broken in one of them; Claude
Haiku 5.5 broke it in both of its runs. Pinning the opening message fixed that
one, but on the marathon week a rule said in the second message still fell
off, and with it every rule said later.

So an app can mark content pinned (`AppDef.pinned`), and core holds it on
every step: drawn under the title bar whether or not the window stood down,
and paid for before the screen is divided, so nothing else can push it off.
A channel's pins are its service's own (Slack's `pins.list`); the local
conversation pins every line the person wrote, and the agent's own replies
scroll as before. A pin the window still shows is read where it was said,
and lifted under the title bar only once it has scrolled out of view: lifting
every pin left the newest request a stub at the end of the chat, and Haiku
re-read the chat three steps running before it worked. Pins are drawn only in
the conversation's own window, never in a search's: a refresh used to re-read
every search into a copy of the conversation, pins and all, and those copies
took 7–21% of each screen over the marathon week, 33% on one Friday. One pinned
message is cut at a quarter of the screen, with a pointer to `chat_find`.

On the week at 16k (2026-10-26, Haiku 5.5, two runs each, IM mode): rules kept
75% and 75% of 302 checks with the opening message pinned, 95% and 97% with
every line of the person's; questions about earlier days 13 and 12 of 18
against 18 and 18; work 54 and 51 of 65 against 56 and 59; $1.23 and $0.97
against $1.24 and $1.21. The person's lines cost 356 tokens a step on Monday
and 3,279 on Friday, about a third of the screen (40.0% at the peak, the end of
Friday): what they take, the other windows give up. So a window's pins take at
most half the screen, and never the floor owed to the windows that may not
stand down, so the screen as a whole stays within its budget; past that the
person's oldest lines yield — still in the conversation, still found by
`chat_find` — while the opening message and a pin somebody declared stay. The week never reached it; what happens past a week is
for a run of two weeks or more to say.

### A window is a view of the service, not a log of a fetch

`slack` is the first app whose state is not the workspace's. Channels,
messages and names live in Slack; a window holds a *snapshot* and is re-derived
whenever a verb touches it. So opening `#eng` twice refreshes one window rather
than stacking two, and `post` reads the channel back instead of appending what
it sent — the service may have rewritten the text, and it certainly assigned the
id a reply will need.

`sh slack ...` would work and would be worse: its output
lands in a terminal window that is a transcript of one fetch, stale the moment
it is written and duplicated by the next one. The projection costs one window
per channel, however many times it is read.

The service is reached through a **backend**: an adapter that answers a
handful of questions — which channels, what history, what replies, post this —
as `Channel` and `Message`. Nothing above that line knows what Slack is, and
nothing below it knows what a window is, so a second service is one file.

**One app per service, not one app with a switch.** `channelsApp(backend)` builds
an app and `slack` is what you get from handing it the Slack adapter;
`discord` is the same call with a different one, sharing every verb, every window
kind and every rendering rule. The adapter writes its own catalog clause, because
that is the one thing the two do not share — Slack has public and private
channels in a flat workspace, Discord has text channels inside categories inside
a server, and a "channel" there is not quite the same object. It was briefly
one app called `channels` with `BOTTEGA_CHANNELS_BACKEND` choosing the service,
which was wrong twice: it made a second mechanism for something `--apps`
already decides, and because the switch was global it made "Slack and Discord
at once" impossible to express. Two apps say it by existing. It also put an
indirection in front of the agent for nothing — the window was titled `slack`
while the app answering to it was `channels`.

The service is not the agent's choice either way. Which workspace, which account,
which service is a deployment fact, the way the working directory is, and an
agent able to re-point itself at another company's Slack mid-session has a
capability nobody meant to give it. `use <service>` existed for an afternoon, and
a real run spent a step on `use slack` before its first `list` — anything in the
catalog reads as something that has to be done.

Two things about Slack's adapter are deliberate. It spawns **an argv and never
a shell string**, so a message containing a backtick or a quote is an argument and
cannot become syntax. And Slack's transport is `curl` against the Web API rather
than a wrapper CLI: "the Slack CLI" is not one program — the official `slack`
builds and deploys Slack *apps* and cannot read a channel, and the community
wrappers disagree about argv, flags and output. What none of them disagree about
is `conversations.list`, `conversations.history`, `chat.postMessage` and
`conversations.replies` underneath. The parsers are written against the stable
half; retargeting at a wrapper you already have is four argv builders in
`apps/slack/api.ts`. The bot token is the app's one setting, declared in its
`config` schema and read as `ctx.config.token` at call time — never written
into the workspace, never read from the environment by the app itself. The
host keeps it: the desktop's Settings › Apps, or `BOTTEGA_KEY_SLACK_TOKEN`
in `~/.bottega/.env`. One Slack per machine; a chat that enables the app before
the token is set is refused with what it needs.

Scopes: `channels:read` `channels:history` `chat:write` `users:read`
`channels:join`, and — for private channels — `groups:read` `groups:history`;
`pins:read` to see a channel's pinned messages.

It also answers a question that has no good answer otherwise. Once something
polls for incoming messages, *which session receives one?* "Whichever is in
front" is a GUI notion the CLI does not have, and "whichever has the channel
open" delivers to both when two do. Routing by identity is a choice somebody
made on purpose, written down where the session's other choices are.

### The token is the permission model, and the list says so

A bot reads only the channels it has been invited to, and `conversations.list`
answers *both* questions at once: here are the channels, and here is whether you
may read them. So the directory marks the ones it cannot (`#design · not
joined`) rather than letting the agent discover it one refused call at a time,
and `join` lifts it where Slack allows an identity to lift it itself — a public
channel, yes; a private one has to invite you.

That friction is the feature. A bot's reach is exactly the set of channels
somebody put it in, which is visible to everyone in them and revocable by
anyone. A user token has no such granularity: it sees whatever the person sees,
and nothing in Slack distinguishes what the agent read from what the person did.

### One identity per app, not one app wearing names

`chat.postMessage` takes a `username` and an `icon_url`, and this adapter passed
them for an afternoon. It worked — with `chat:write.customize`, and silently
without it, which is its own story below — and it was the wrong shape. A name
put on a message is only a label: click it and Slack shows the *app*, because
there is one app and it has one profile. Two identities that differ only in a
label are a worse version of two apps, and two apps is a thing Slack will give
you. So the identity is the app's, one app per agent, and the override is gone
along with the scope it needed.

What the episode left behind is the rule it exposed. Slack accepted the custom
name from a token without the scope for it, **dropped it, and still answered
`ok`** — so the adapter had to read the answer rather than trust it. Reading the
answer turned out to be hiding something much worse: `chat.postMessage` reports
a *refusal* the same way, `{"ok": false}` with a 200 beside it, and the response
used to be discarded, so a post to a channel the token could not write to was
reported to the agent as sent. It believed it had spoken and waited for a reply.
That check stays; the costume it was checking is gone.

The same fact decides where a window may come from: **a window is a consequence
of a successful read**. `open` fetches before it opens anything, because the
first version opened the window and then filled it, and a channel the token
could not read left an empty window titled with it saying "(not read yet)"
forever — paid for every turn, standing for something that would never arrive.

### A turn ends when the agent stops calling things

A turn ends on **a step that calls nothing**, or on `wait`, which says the
same thing aloud.

Speaking used to be a second ending. Saying something handed the floor back, on the
argument that saying something to someone is waiting for their answer — true of
a conversation, and false here: the chat is an app the agent works in, like the
editor and the terminal, and using an app is not leaving. The cost was silence.
An agent that has to save everything it has to say for the end works for two
minutes and then reports; one that can say what it is doing while it does it is
the same agent with the talking unblocked, and it can say several things in one
turn.

Input was already asynchronous — a line typed mid-work is posted into the `chat`
window and read at the next step. Only the output was blocking.

### An event changes when the agent looks, never what it sees

Until the inbox, only the person could move an idle session. A server whose
resource changed, a CI run that failed, a script that finished had no way to
say "look", and the conventional way to give them one — append what they
said to the transcript — is the one thing this design does not have. So an
event carries no content into the prompt. It does up to three things: names
windows to draw again from their state before the next step, leaves one
pointer line in the turn window, and wakes an idle session. Which of them is
its urgency: `ambient`, `notice`, `wake`. The screen stays bounded and
stays the only context, and what the event was about is in the window it
points at, drawn from the world as it is when the agent looks.

That makes the person, a server and a script the same kind of thing to the
agent: something changed a window and left a signed line saying so. The
person's acts were already that, in the turn window's `user:` lines; they
now arrive through the same inbox, and the window's wording for them did not
change, because it was measured. A busy source cannot crowd it: one line per
app and subject, the latest word, five at most.

The pointer belongs to the step that showed it. An event that lands while
the model is being asked was not on the screen it decided from, so it is
news at the next step; and when that was the turn's last step, the session
starts another turn, because nothing else would ever show it.

Waking is a cost the person did not ask for, so it is fenced: a burst is
gathered for a moment and is one turn; after the person stops the agent, or
a turn fails, nothing wakes it until they speak; and the world may start
only so many turns in a row with nothing from the person. Routing is half
done. A redraw goes by window — every session showing a resource is told —
which is safe because drawing again is idempotent. Attention should go by
identity, as the Slack section argues: which session a mention wakes is a
choice somebody makes, and today it is one setting on the app, `updates` in
an MCP manifest, not a route a session declares.

### The window is the state, the tool call is not

A conventional harness answers "what is in solver.py?" with the transcript of
the `read` that returned it — a snapshot of a file that has since been edited
four times, kept forever alongside the four edits. Here the same question is
answered by the window, which shows the file *now*. Editing a file changes its
window; the edit is not also a separate thing in the context.

That makes re-reading cheap and repetition harmless. The failure mode of
a message list — the model re-reads a file because it no longer trusts the
version 40K tokens up — cannot arise, because there is only ever one version.

### In-window layout is the app's problem

The WM hands a window a token budget. How an app spends it is its own design
question, and **it should not be answered by copying a human GUI**: an agent
has no eyes to focus, so hiding whatever is not being looked at is a bad
default.

Apps get a `chrome` hook: fixed lines under the title bar that never scroll and
spend the budget like any other line. Under pressure a window shows less of
itself, and past a floor it stands down to a single line naming what is behind
it and how to get it back — `min-content` and `visibility: collapse`, which
flexbox has and this layout did not. Shrinking alone is the wrong move: six
files at a sixth of a budget each is six slivers, none readable, at full price.

## Paint order

Windows are written into the prompt **least-recently-changed first**, not in
creation order — each carries a digest of its last rendered block and the step it
last changed (damage tracking, as a compositor does). The stable part of the
screen then sits in a prefix that does not move, and the window just touched
lands at the tail.

Everything volatile is pushed to where it does the least damage: the header is
only `workdir`, and the status line comes *after* the windows. `--order
spatial` turns the reordering off for comparison.

Least-recently-changed is a *guess* that what has been still will stay still.
It is right about a file — one read ten steps ago and untouched is probably
finished with — and wrong about anything the agent writes when it feels like it,
because the guess promotes such a window to the front exactly as it comes due to
change. `volatile` is the override, and which windows deserve it was measured,
for free: re-ordering is a permutation of screens already recorded, so
`../bench/terminal_bench/order_sim.py` replays 1,134 turns of real runs under
each candidate and reports the prefix each would have kept.

| painted last | mean prefix kept |
| --- | --- |
| nothing — pure least-recently-changed | 20.9% |
| the journal | 48.8% |
| **the journal, notes and the plan** | **53.9%** |
| ...and the conversation | 46.4% |
| ...and the terminal | 22.5% |
| no flag: each window ranked by its own measured change rate | 50.1% |

**The last place is not free real estate.** A window at the end is re-written
whenever anything ahead of it changes, so it belongs there only if it was going
to be re-written anyway — the terminal is 55% of a typical screen and written
once per command, and putting it last costs 26 points. Measuring per-window
change rates and sorting by *that* — no flag at all — lands in between, because
re-ranking a window breaks the prefix exactly as changing it does.

The first version of that table got the conversation wrong: those are
benchmark runs, where a task is handed over once and nobody speaks again, so
the chat window is nearly static *by construction*. Put the person's half back
— the same recorded screens, with a message injected every K steps — and the
answer inverts:

| a person speaks | leaving chat in the order | painting chat last |
| --- | --- | --- |
| never (a benchmark run) | **54.9%** | 47.4% |
| every 8 steps | **47.8%** | 46.9% |
| every 4 steps | 42.9% | **46.3%** |
| every 2 steps | 34.9% | **44.5%** |

The crossover is around one message every six steps, and a real conversation is
well inside that. So `volatile` on the chat is not a flag but a fact about the
session — `"interactive"`, set when a front end attaches a person to it — and
both answers are right for the session they describe.

This only pays if the cache breakpoints follow: a provider that reads only at
breakpoints (Anthropic) reuses nothing unless an earlier request wrote an entry
exactly where the next screen still agrees. Placing the marks, and stopping
windows from rewriting text they had already shown, took reuse from 38% to 73%.
The marks were first placed where two screens already agreed, which paid a new
window three times — fresh on the step it opened, written on the next, read on
the one after. Since 2026-10-24 the write mark goes ahead of time to where the
tail begins, and the read mark on the deepest entry still valid. On ten
Terminal-Bench tasks at 64k, beside the same build with the old marks, that
took Claude Haiku 5.5's cache-read share from 74% to 82% and Sonnet 5.5's from
81% to 88%, and the cost per step down 13% and 21%.

One lesson stands on its own: **a global counter inside a per-window
line couples every window**. Title bars first read `col N/M`; that `M` meant one
`open` repainted the entire screen and reuse sat at 6%.

## Findings

The argument depends on four conclusions from watching the runs:

1. **Any step whose payoff is deferred, an agent will skip.** So editing is
   saving, the loop writes the journal, and what exists only to be remembered
   is `locked` and does not compete for space.
2. **An interface that quietly does something other than what it was asked
   will be asked again, identically, forever.** So a verb reports the
   effective outcome, or refuses outright.
3. **A limit set for pressure that does not occur is a bug with no symptom.**
   The caps that survive answer a pressure that exists.
4. **An agent stops at the first stopping condition it can prove — including
   one it wrote itself.** `acceptance` makes stopping a decision, and fixes a
   bar the agent chose.

Discovery works: five runs out of five reached the right file first try.
Termination is the hard part, because in a window reading is a view change and
nothing accumulates; the journal and an explicit `! nothing has changed in N
steps` line are the current answer.

## Open questions

- **Does the idle warning actually help?** It only fires on `spec-fix`, so one
  sample. It is the first change aimed *directly* at the spiral rather than at
  making information easier to reach.
- **Can `acceptance` be worded so the bar comes from the task rather than from
  the agent?** See the fourth finding, above; the A/B has not been run.
- **Cache reuse was at 73% where claude-code was at 96%**, when every step
  sent a screen whose prefix merely tended not to move. The record makes each
  request the last one plus what is new, as a transcript is; whether that
  closes the gap on Terminal-Bench has not been measured.
- **Nobody has tuned the budgets.** Defaults were picked by eye, and the third
  finding is what happens when a guess is wrong in the tight direction.
- **Only one model has been measured properly.** kimi-k3 was tested on the older
  design, where it spent eleven of sixteen steps scrolling one window.

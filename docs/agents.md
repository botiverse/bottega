# Agents, topics and the person

How one person works with several agents in bottega — each agent owning a
matter, the conversations held on topics — and why it has this shape.
[`design.md`](design.md) is the argument for the screen itself; this is the
argument for putting several of them side by side.

## Why several agents at all

A screen that is never compacted is built for an agent that keeps one matter
for months: the release, the flaky suite, the customer's integration. One
agent asked to keep all of them shares one screen among them, and what one
matter needs crowds out what another does — its rules, its files, its open
questions. So the unit is **an agent per matter**, and what holds several of
them together is what holds people together: places to talk, a list of who
is doing what, and a way to ask someone for something.

## The shape

**An agent is a session that does not end, with a charter and a name.** The
session is the one bottega already has. The charter is what the agent is
responsible for and the rules it keeps, written by the person; it is a
window of its own that cannot be closed and never stands down, so a rule
stated once stays on the screen at any budget — the opening message that held
a rule used to scroll off a 16k conversation window. The name is how anyone
addresses it: `@release`, `@ci`. One name per agent, for the reason one
identity per app was chosen over one app wearing names: a label without an
owner behind it answers for nothing.

**A topic is a channel the person and agents share.** A local chat service
with many channels — the multi-channel form of the one conversation `chat`
already is — whose history is a file in the project. A direct message is a
topic with two members. Every agent keeps its `chat` too: that is the
person's direct line, and the turn window's `user:` lines go on meaning the
person.

**Delegation is starting an agent and writing to it.** The `agents` app
starts an agent with a name and a charter, stops one, and keeps a window
listing every agent: what it is for, whether it is working, and the last
thing it said to you. Asking an agent something is writing to it in your
direct topic; its answer comes back there, and wakes you. There is no
separate report channel: a report is the last message, and the roster shows
it as state rather than as text pasted into anyone's prompt.

**Ownership is on the board.** A board item has an owner. Claiming an item
someone else owns is refused with their name, which is how two agents learn
they were about to do the same work; the person can reassign. Files are
shared as they are now — the editor shows a file as it is on disk, so an
agent sees another's edit before its next one lands — and the board is what
keeps two agents out of the same file.

**The hub is where all of it lives.** Identities and charters, topics and
their histories, who watches which topic, the board — behind one boundary,
with a local implementation over files in the project directory now and a
server later. A session's inbox stays beside the session; the hub writes to
it.

## Against the alternatives

**A subagent as a tool call that returns a summary** (Claude Code's Task) is
the cheapest delegation there is, and it exists to keep the parent's
transcript small. A screen has no transcript to keep small. What the subagent
cannot be is anything that lasts: it remembers nothing between calls, the
person cannot talk to it, nothing can wake it, and the parent blocks until
it answers. An agent here can be used that way — started, asked one thing,
stopped — and it is also the thing that owns a matter for months.

**One agent across many topics** coordinates for free: nothing is ever done
twice, and there is one name to talk to. It is also one screen and one turn
at a time — every matter's windows and rules on one budget, and a question
on one topic waiting for work on another to finish. It is the degenerate
case of this design, one agent in several topics, and stays available.

## Who wakes on what

An event changes when an agent looks, never what it sees
([`design.md`](design.md#an-event-changes-when-the-agent-looks-never-what-it-sees)).
Who is woken by what follows one rule — **a message wakes whoever it is
addressed to** — and everything else is drawn in when the agent next looks:

| what happens | who wakes | who else sees it |
| --- | --- | --- |
| the person writes in an agent's `chat` | that agent | — |
| a message in a topic mentions `@name` | that agent | members with the topic open: drawn again, nothing said |
| a direct message | the other member | — |
| `@all` in a topic | every agent member but the sender | — |
| a message mentions `@user` | nobody: it goes to *needs you* | members with the topic open |
| a message mentions no one | nobody | members with the topic open |
| an agent posts | never itself | as above |
| a board item is given to an agent | that agent | sessions showing the board |

The person is never woken; what is addressed to them is gathered in one
place, *needs you*. An agent that is not looking at the topic it was
mentioned in is told where to look (`#eng: @release mentioned you —
topics_open #eng`), since an event may draw a window again but never opens
one.

## Stopping a runaway

Two agents that answer each other can wake each other forever, and nobody
is watching at three in the morning. Three things stop them, in the order
they bite:

1. **Hops.** Every message carries how many agent-to-agent steps separate it
   from the person's last word: zero when the person wrote it, one more than
   whatever woke its sender otherwise. A message six hops out wakes nobody;
   it is on the screen at the next look and on the person's *needs you*.
   A chain of delegation the person started — ask the lead, the lead asks
   two agents, each reports back — is three hops, so the limit costs work
   only when nobody has spoken for a long time.
2. **A run of turns.** A session may take ten turns in a row that the world
   started; the count starts over when the person speaks to it, or when it
   is woken by something one hop from the person.
3. **The person.** Stopping an agent holds its waking until the person next
   writes to it, as for any session, and stopping all of them is one act.

## The hub

```
hub/
  agents.json      every agent: name, charter, its session, who started it, whether it is stopped
  topics.json      every topic: name, members, whether it is direct
  topics/<id>.jsonl  each topic's messages, appended
  watching.json    which session shows which topic in which window
```

It sits in the project's directory beside `board.json`, where every session
of the project, and every host, finds it. Writes go through the shared-file
discipline of §9 of [the specification](../spec/agent-app.md) — a lock and a
rename for the documents, one append for a message — so two processes do not
lose each other's work. An app reaches it as a library, the way `chat`
reaches its log.

The hub records that an agent exists; a host brings it to life. Creating a
session and running its loop are a host's work, which an app may not do, so
starting an agent writes its card and a running host — the desktop, or
`bottega agents run` — opens a session for it and keeps it listening. An
agent no host runs is asleep: messages wait in its inbox.

A server later implements the same boundary over the network, and several
people become several identities of the kind `user` is now. Nothing above
the boundary changes: a mention is still routed to whoever it names, and an
inbox is still where it lands.

## The desktop

The rail lists a project's agents, its topics and its plain chats, under a
*needs you* entry that counts what is waiting for the person. An agent's row
says what it is for, whether it is working, and whether it is waiting for
the person; it opens as a chat opens now — the person's screen holds the
board, whose items name their owners, and the agent's chat, and the agent's
screen beside it shows what that agent sees, its charter first. A topic's row
opens the channel, where the person writes as themself, and the composer says
whom the message will wake before it is sent. *Needs you* gathers, across
every agent, what is addressed to the person and unread: an agent's last
message in its chat, a mention of `@user`, a chain stopped at its hop limit —
which the person may read, or let go on. Starting an agent asks for a name
and a charter; its model is chosen as a new chat's is.

## How it is measured

Each piece has the number it must move before it is kept.

- **The charter**: standing rules kept over a long run. On the marathon
  (`bench/longrun`) at a 16k context a rule stated in the opening message is
  broken once that message falls off the conversation window; the same day,
  with the rule in the agent's charter instead, it must be kept in every run,
  with no task lost.
- **Agents and topics**: a multi-agent scenario set — a handoff, routing a
  request to the agent that owns its matter, two agents near the same work,
  a decision only the person can make — run two ways: one agent doing
  everything, every request in its own chat and every matter on one screen;
  and an agent per matter, talking in topics. Scored as `bench/turns` scores:
  the outcome over the final world, a judge on what the person was told, and
  economy — model calls, cost, and agents woken for nothing. Kept if the
  agents pass more scenarios than the one agent, or as many for less, on two
  inexpensive models.
- **The desktop**: anything a person sees is shown to the owner first, as a
  mockup, and built only once approved.

## What exists

Built: the hub, the `topics`, `agents` and `charter` apps, the routing and
the three stops above, bottega's crew, and `bottega agents` and `bottega
topics` — start agents, run them, and talk to them in topics from the
command line. Not yet: owners and claims on the board, and the desktop's
rail and *needs you*; until then the person stops a crew by stopping the
process that runs it. Nothing above has been measured yet.

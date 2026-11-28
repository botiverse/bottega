# core

The agent's world, as a package. Nothing in it knows how a model is reached,
which apps exist, or which host is running it.

A **workspace** is a set of windows and a token budget. Each window is owned
by an **app** — the apps live in [`../apps/`](../apps/); this package defines
what one is and ships none — and holds a view of something the app does not
own: a file on disk, a command's output, a channel on a chat service.

The **render** paints the visible windows into one screen of text. The
budget is shared out among them by need, a window that cannot be shown
usefully stands down to one line, and the windows are painted least recently
changed first. The **context strategy** decides how that screen reaches the
model: a record of what was done and said, the screen whole at its start and
then only what changed, until the history gives way to the screen drawn whole
again; or, for a host whose own loop keeps the history, the screen alone,
whole, every step.

What the model can do is every **verb** of every app, plus the window
controls. An app declares its verbs with typed parameters and one `act`;
core turns them into tools and applies each call to the workspace. The person
acts through the same door.

A **step** is two halves around a model call that is not here: `beginStep`
draws in what arrived since the last step, renders and stamps what changed,
`finishStep` records what the model did.
A host puts its own inference between them — bottega its loop, the pi
extension pi's — and leaves the same record either way: the journal, one
frame per step, the trace a benchmark reads.

A session's **inbox** is how anything but the agent says something
happened — an app, another process, the person's hands. An event names
windows to draw again, may leave a line in the turn window, and may ask to
wake the session; it never carries content into the prompt. Whether an
event starts a turn is the host's to decide.

Imported as `@bottega/core/<file>.ts`; the sources run on Node's type
stripping, with no build. The contract an app meets is `src/app.ts`; how the
packages fit is [`docs/architecture.md`](../docs/architecture.md); the
reasoning behind the design, with numbers, is
[`docs/design.md`](../docs/design.md).

```sh
pnpm test        # this package alone; `pnpm -r test` from the root for all
```

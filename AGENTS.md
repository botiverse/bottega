# Working in this repository

Rules for anyone — person or agent — changing this code. `CONTRIBUTING.md` has
the setup, the pull-request flow and versioning; the rules are here.

## Before you commit

- Run `pnpm -r check`, `pnpm lint` and `pnpm -r test` from the repository root
  and do not commit while any of them is red. For Python under
  `bench/terminal_bench`, run `ruff check` and `ruff format`.
- Never pass `--no-verify`. The hooks run those same checks: biome and ruff on
  what is staged, commitlint on the message, lint + typecheck + tests before a
  push. Without ruff installed the pre-commit hook says so and leaves Python to
  CI.
- Stage named paths. Never `git add -A` in a directory whose `.gitignore` you
  have not read: this repository once staged 32,737 files of benchmark output
  that way.
- Never commit `node_modules/`, `.env*`, a second lockfile, or a binary over
  500 KB without saying why in the commit body.

## Commit messages

Conventional Commits, checked by commitlint:

```
type(scope): what changed, and why, as one lowercase sentence

Body, wrapped at 80 columns (commitlint rejects lines past 100, so a table
or a URL has room), that argues the case: what changed, what it cost, what
was measured, and what was deliberately not done.
```

- `type` is one of `feat fix refactor perf style docs test build ci chore revert`.
- `scope` is one of `core framework apps bottega desktop hosts pi bench docs ci deps`, or omitted for
  a change that spans the repository.
- The description starts lowercase, has no trailing period, and is a sentence
  with the reason in it — `feat(core): give every command its own window, not
  a block inside one` — not a label.
- A body is expected on any change that is not trivially self-describing. Say
  what was measured, with numbers, when there are numbers.
- Agent-authored commits carry a `Co-Authored-By:` trailer naming the agent.

## Code

- The shape of the repository and the rule behind each boundary are in
  `docs/architecture.md`. Read it before moving anything between packages.

- TypeScript runs on Node's type stripping: relative imports carry `.ts`, no
  build step, `erasableSyntaxOnly`. The one exception is the desktop's page,
  React and TSX under `bottega/desktop/renderer/src/`, which esbuild bundles into
  `renderer/dist/` (`pnpm --filter bottega build:renderer`; `start`, `dev` and
  `app` run it first). Its components are `@bottega/ui`, and an app's view
  draws with the same kit rather than its own controls. Packages import each
  other by name (`@bottega/core/workspace.ts`, `bottega/loop.ts`), never by
  relative path across package boundaries.
- Where a change belongs follows from the boundaries in
  `docs/architecture.md`: `core/` knows no model, no host and no app; an
  app is `verbs` and one `act`, reaches core only through
  `@bottega/core/app.ts`, and keeps its core side and its view side apart; the
  desktop's page looks a view up by app id and never names an app. Biome
  enforces the import fence. A change that teaches core a host's name, or
  `bottega/desktop` an app's, is in the wrong place.
- Biome formats and lints TypeScript, JavaScript, JSON, CSS and YAML; ruff
  does the bench's Python. Do not hand-format.
- Tests assert on what the model would see — the rendered screen — and on
  files where those are what changed, and on workspace state where that is;
  they run offline, the `faux` provider standing in for the model.
- Comments say why, in sentences. Delete a comment that only says what the
  code says.

## Documentation

- A doc answers one reader's one question. The root `README.md` is the door,
  and how to use it; `docs/writing-an-app.md` is for someone writing an app,
  and `spec/` is the format they write to; `docs/architecture.md` says where
  a change goes; `docs/design.md` is the argument; a package README says what
  the package is and how to use it, not how the code is laid out. Do not say
  a thing twice: point.
- A doc is either living or a record. A living doc must stay true, and a
  change that makes it false changes it. A record — `spec/rationale.md`'s
  history, `CHANGELOG.md` — is true as of its date and says it. A record that
  has gone stale and that nothing depends on is deleted, not kept: it would
  only mislead.
- A sentence that could be deleted without losing a fact, a reason or an
  instruction is deleted.
- Numbers in the docs are measured. Do not write a number you did not measure
  in this session, and do not leave a stale one standing.

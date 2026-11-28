# Contributing

This is a research harness with an opinion, and the opinion is in
[`docs/design.md`](docs/design.md); read that first. The rules — what to run
before a commit, how a commit message reads, where a change belongs, what a
test asserts, what a number in a doc must be — are in
[`AGENTS.md`](AGENTS.md), for people and agents alike. This file is what is
left: getting set up, how a change gets in, and how versions work.

## Setup

Node 24 or later, pnpm 11 (`corepack enable` picks the pinned version), and,
for the benchmarks, Python 3.12+, Docker and [uv](https://docs.astral.sh/uv/).

```sh
pnpm install          # links the packages, applies patches/, installs the git hooks
pnpm -r check         # typecheck every package
pnpm lint             # biome
pnpm -r test          # offline; the faux provider stands in for a model
```

API keys live in `~/.bottega/.env`, or in the environment; the desktop has a
panel for them. Nothing in the tests needs one.

## Changes

Open a pull request against `main`. Pull requests are squash-merged, so the
title becomes the commit subject and is checked like one. Keep a pull request
to one change; a refactor and the feature that needed it are two.

CI runs the same three commands as the hooks, plus ruff and the unit tests
for the bench's Python, and commitlint over the pull request's title and
every commit in the range. commitlint enforces a message's shape; the
sentence is on you.

## Versions

The packages version together, as one repository, with a git tag `vX.Y.Z` on
the commit and a `CHANGELOG.md` entry that says what changed for a person
using it. Before 1.0 a minor bump may change any interface.

## Releasing

`@botiverse/bottega` (`headless/`) is the one package published to npm. A
release is two steps:

1. `node scripts/release.mts X.Y.Z` moves every package and the changelog's
   Unreleased section to the version. It goes in as a pull request titled
   `chore: release vX.Y.Z`.
2. Once it has merged and CI passed on main,
   `gh workflow run release.yml -f version=X.Y.Z` runs
   [`release.yml`](.github/workflows/release.yml). It checks that the head of
   main is that pull request's merge and that its CI succeeded, publishes
   through npm trusted publishing, tags the commit `vX.Y.Z`, and makes the
   GitHub release from the changelog section.

No npm token is stored here: the package's trusted-publisher entry on
npmjs.com names this repository and `release.yml`. A version npm has already
is not published again, and the run only tags it and makes the release.

## License

By contributing you agree that your contributions are licensed under the
Apache License 2.0, as the rest of the repository is.

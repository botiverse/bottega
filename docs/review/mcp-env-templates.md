# Stdio MCP environment template specification

Status: implemented (`framework/mcp/index.ts`).

## Purpose

Align stdio `mcp.env` template expansion with `spec/agent-app.md` §6.2 so absent
settings never produce empty or half-filled environment variables and values
containing spaces are preserved verbatim.

## Problem

`spec/agent-app.md` §6.2 states:

> A variable or a header whose template names a setting that is absent MUST NOT
> be set.

Remote `mcp.headers` already enforced this via `headersOf`. Stdio `mcp.env` in
`transportFor` instead called `fill()`, a helper built for window titles that
splits templates on whitespace (`/\s+/`):

- An absent optional setting in `"{token}"` still set the environment variable
  to `""`.
- A multi-word template such as `"alt {prefix}"` with `prefix` absent dropped
  only the slot and set the variable to `"alt"`.
- Consecutive whitespace inside a configured value or template was collapsed.

## Required behavior

1. `transportFor` MUST expand `spec.mcp.env` with the same template resolver as
   `mcp.headers` (`headersOf`), after removing every template-declared key from
   the inherited `childEnv()` environment.
2. Any `mcp.env` entry whose template references a setting that is `undefined`,
   `null`, or `""` MUST be omitted from the child process environment, including
   when the parent exported a variable with the same name.
3. Expanded values MUST preserve internal whitespace verbatim.
4. Existing `childEnv()` filtering (secrets, Git locating variables, and
   operator account scoping) MUST remain in force for inherited variables.
5. Non-string settings use the existing `headersOf` `String()` conversion,
   matching remote headers. Object and array JSON rendering is outside this
   contract.

## Verification

Tests in `framework/mcp/mcp.test.ts` verify:

- `headersOf` omits entries whose slot is `undefined`, `null`, or `""`, and
  preserves double spaces inside templates and values.
- A stdio `mcpApp` configured with `env: { PREFIX: "alt {prefix}" }` and an
  absent `prefix` setting omits `PREFIX` end-to-end so the server exposes
  unprefixed tool names (`get_count`).
- The same case passes with `PREFIX=inherited` in the parent environment, proving
  that an omitted template also removes an inherited same-name variable.
- A defined `prefix` setting produces `configured-get_count` even when the parent
  exported `PREFIX=inherited`, proving that defined values override inheritance.

## Non-goals

- Changing `fill()` for window titles, where omitting absent trailing words is
  intentional.
- Passing secrets on command-line arguments (forbidden by `spec/agent-app.md`
  §6.2).

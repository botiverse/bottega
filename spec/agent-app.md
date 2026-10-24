# Agent App Specification

Version 1 — draft, 2026-09-20

An **Agent App** is an app that an AI agent and a person use together. It is
declared once — what can be done to it, and what it shows — and a host
presents that declaration to a model as tools and text, and to a person as a
screen. This document specifies the package format, the manifest, how a
package is published and installed, and what a host must do with one.

The key words MUST, MUST NOT, SHOULD, SHOULD NOT and MAY are to be read as in
RFC 2119.

- Manifest schema: [`agent-app-1.schema.json`](agent-app-1.schema.json). It has
  no published address yet; until it does, a manifest names it by path or
  not at all.
- Implemented by [Bottega](../README.md): [`framework/`](../framework/) is
  the implementation — `install` of §7–§9 — and every `apps/*/agent-app.json`
  in this repository is a package that follows this document.
- Rationale, and what was tried and removed: [`rationale.md`](rationale.md)

## 1. Concepts

**App.** A named thing with verbs and windows. `git`, `linear`, a list of
handoff notes.

**Verb.** One thing that can be done to an app: a name, a description, and
typed parameters. `show <ref>`, `post <channel> <text>`. A verb either
*looks* — its answer is a window — or *acts* — it changes something and
answers in one line.

**Window.** Where an answer stays. A window has a title and a body of text,
belongs to one app, and is drawn again when what it shows has changed. It is
not a log of a call: asking for the same thing twice redraws one window
rather than opening two.

**Actor.** Who did something: the agent, or a person. Both reach an app
through the same verbs, and a host records which it was.

**Host.** What loads apps, presents them to a model and to people, and
keeps sessions. A host owns the screen, the model and the person's settings;
an app owns none of them.

**Session.** One run of a host in one working directory, with a set of
enabled apps.

An MCP server gives an agent calls whose results scroll away; a skill gives
it instructions. An app gives it — and the people working with it — a place
that stays: state both can see, and verbs both can use.

## 2. The package

A package is a directory with a manifest named `agent-app.json` at its root.

```text
my-app/
  agent-app.json     required: the manifest
  index.ts           a module app's code (§5.3); absent for the other kinds
  README.md          optional, for people
  LICENSE            optional
```

A package MUST NOT depend on anything outside its directory except what its
manifest names (a command-line program on the machine, an MCP server) and,
for a module, the host's contract (§5.3). A host MUST treat the package
directory as read-only and replaceable: an update replaces it whole (§8.4),
and an app's state lives elsewhere (§9).

A package that is nothing but its manifest MAY be distributed as that one
file (§7.1).

## 3. The manifest

`agent-app.json` is a JSON object. Exactly one of the keys `cli`, `mcp`,
`module` MUST be present. The key is the kind of app this is (§5) — **CLI**,
**MCP** or **module** — and its value says how the thing is reached. A manifest with none, or more than
one, is invalid and MUST be refused.

### 3.1 Fields every kind shares

| field | required | type | meaning |
| --- | --- | --- | --- |
| `name` | yes | string | The app's id: what the agent types, the directory it installs under, the prefix of its settings. MUST match `^[a-z][a-z0-9-]{0,39}$`. |
| `summary` | yes | string | One line for the *model's* catalog: what the app is and how its windows behave. It is on the screen every step; SHOULD be under 320 characters. |
| `version` | no | string | Semantic version. What an update compares. Absent, the commit a package was fetched at stands in. |
| `label` | no | string | The name for a person: `Linear`. Absent, `name` with its first letter raised. |
| `about` | no | string | What it is, said to a *person* choosing apps. |
| `guidance` | no | string | A paragraph the model is given while the app is enabled: how to use it well. |
| `author` | no | string | `Name <email>`. |
| `license` | no | string | An SPDX identifier. |
| `homepage` | no | string | A URL. |
| `config` | no | object | The settings the app needs from a person (§6). |
| `budget` | no | number | A window's share of the screen, in tokens, as a hint. |
| `$schema` | no | string | The schema this manifest follows, for an editor's benefit: a path to it, or its published address once it has one. A host ignores it. |

A host MUST ignore fields it does not know, so that a later version of this
specification can add them.

`summary` and `about` are written for different readers and SHOULD NOT be
the same sentence. `summary` is an instruction to a model — *"`status` and
`log` are live windows, `diff` and `show` open one each"*; `about` is a
description for a person — *"The repository's status, history and changes."*

### 3.2 Names

A `name` is local to a machine. Two packages from different authors may use
the same one; the second to be installed replaces the first unless it is
installed under another name (§8.3). What identifies a package globally is
its **source** (§7): `owner/repo/dir`.

## 4. What a host does with an app

This is what makes an app portable: a manifest means the same thing in
every host.

### 4.1 The catalog

For each enabled app a host MUST show the model the app's `name` and
`summary`, and each verb with its usage (§4.2) and the first line of its
description. A host SHOULD put this where adding an app does not move what
comes before it in the prompt, so that an app can join a running session.

### 4.2 The text door

A host MUST let every verb be called as one line of text, by the agent and
by a person alike:

```text
<verb> <required…> [key=value…] <last required, when free text>
```

- Required parameters are positional, in the order the manifest declares
  them.
- An optional parameter is written `key=value`, quoted when the value holds
  a space: `title="fix the build"`.
- When the last required parameter is a free-text string (not one of a fixed
  set), it takes the rest of the line verbatim — quotes, `=` and newlines
  included — so `commit fix the build, again` needs no quoting.
- A parameter that is not a word — an object, a list — is given as one JSON
  object in place of the words: `create-pages {"pages": […]}`.
- A number or a boolean is read as one: `n=20`, `draft=false`.

The usage of a verb, as the catalog shows it, is
`verb <required> [optional=…]`. A host MAY additionally offer a verb as a
tool with a typed schema; it MUST NOT require that, and the two MUST reach
the same behaviour.

### 4.3 Windows

- The same title is the same window. A verb whose answer has a title that is
  already open MUST redraw that window.
- A window SHOULD only come to exist as the consequence of a successful
  look: a host SHOULD NOT leave an empty window for a read that failed.
- A host decides how much of a window the model sees, and says when it has
  shown less than all of it. An app never truncates silently.
- A verb's one-line answer MUST say what actually happened. A verb that
  cannot do what was asked MUST refuse with why, rather than do something
  near it.

### 4.4 The person

A host that has a person in front of it MUST give them a way to call every
verb of every enabled app. The minimum is the text door (§4.2) with the
verbs' usage as its hint. What a person does MUST be recorded as theirs, and
the agent MUST be able to see that it happened.

## 5. Kinds

### 5.1 CLI — `cli`

The app is a command-line program, and each verb is one command line.

| field | required | type | meaning |
| --- | --- | --- | --- |
| `cli` | yes | object | How the program is reached (below). |
| `verbs` | yes | array | The verbs (below). |
| `startup` | no | string | A verb to run when a session opens, so its window is there from the first step. |

`cli`, which has the shape an `mcp` entry has for a server run here:

| field | required | type | meaning |
| --- | --- | --- | --- |
| `command` | yes | string | The program every verb runs. |
| `env` | no | object | The program's environment: each value a template over `config` (§6.2). |
| `install` | no | string | How to get the program, said when it is missing. |

A verb:

| field | required | type | meaning |
| --- | --- | --- | --- |
| `name` | yes | string | |
| `description` | yes | string | What it does and where the answer lands. |
| `params` | no | object | Parameters in the order a line gives them. A key `name` is required, `name?` optional. A value is the parameter's description, or `{ "description", "default" }`. Every parameter is a string. |
| `argv` | yes | string[] | The command line after the program (below). |
| `window` | no | string | The title of the window the output belongs in; a template over the parameters. Present, the verb is a look. Absent, the verb answers with its first line of output and changes no window. |
| `refresh` | no | string or string[] | Titles of windows to draw again after this verb; templates. Each reruns the command that drew it, fed what it was fed. |
| `live` | no | boolean | Draw this verb's window again after every step, so it is current when the agent next looks. A host waits for it, for all live windows at once and on a short timeout (10 s), so the command SHOULD be quick. |
| `timeout` | no | number | Seconds the command may take. Default 60; a live redraw, 10. |
| `stdin` | no | string | What the program reads on its standard input; a template over the parameters — `"{body}"`. For what a command line should not carry: a page of text, a patch, a query. |
| `ok` | no | number[] | The exit codes that are an answer and not a failure. Default `[0]`; `grep` says "nothing matched" with 1. |

**Templates.** In `argv`, `stdin`, `window` and `refresh`, `{name}` is a
parameter's value. In `argv`:

- an element containing `{name?}` is dropped whole when the optional
  parameter is absent — `"--state={state?}"` goes only with a state;
- an element that is exactly `{name...}` becomes one element per
  whitespace-separated word of the value.

A host MUST run the program with the arguments as an argument vector, never
through a shell: a parameter's value is one argument, whatever characters it
holds. It MUST run it in the session's working directory, and MUST NOT pass
the host's own secrets in its environment.

Every CLI app also has the verb `refresh`, which draws all of its open
windows again.

### 5.2 MCP — `mcp`

The app is a Model Context Protocol (MCP) server, here or remote. Its tools
are the verbs, learned from the server; the manifest says which window each
answer belongs in — the one thing the protocol does not — in the words a CLI
verb uses.

| field | required | type | meaning |
| --- | --- | --- | --- |
| `mcp` | yes | object | One entry of an `mcpServers` configuration, as it stands there: `{ "url", "headers"? }` for a remote server over streamable HTTP, or `{ "command", "args"?, "env"? }` for one run here on stdio. A `type` is accepted and not needed. `headers` and `env` values are templates over `config` (§6.2). A remote entry MAY also carry `port`, the local port an OAuth redirect comes back to. |
| `tools` | no | object | What the manifest says of a tool, by the server's name for it or by the verb it becomes (below): `{ "get_issue": { "window": "issue {id}" } }`. |
| `offer` | no | `"all"` or `"listed"` | Which tools a session is offered: all the server lists, the default, or only those listed in `tools` — `"search": {}` lists one as it is. A server offers sixty; a session wants fifteen. |
| `updates` | no | `"ambient"`, `"notice"` or `"wake"` | What a resource the server says has changed is to the agent: its window drawn again before the next step, the default; and a line pointing at it where the agent reads what happened since its last step; and an idle session woken to look. |

An entry of `tools`, whose fields mean what they mean on a CLI verb (§5.1):

| field | required | type | meaning |
| --- | --- | --- | --- |
| `window` | no | string | The title of the window the result belongs in; a template over the tool's arguments. Present, the tool is a look. |
| `refresh` | no | string or string[] | Titles of windows to draw again after this tool; templates. Absent, every open window of the app. |
| `live` | no | boolean | Draw this tool's window again after every step. |

- A tool with a `window` is a look. A tool without one is a look when
  the server marks it read-only (`readOnlyHint`), and its window is titled
  after the call. Any other tool is an act.
- A remote server is reached over streamable HTTP. One that answers it with
  400, 404 or 405 is from before it, and a host SHOULD then reach it over the
  older HTTP+SSE transport at the same URL.
- A server started here (`mcp.command`) MUST be started in the session's working
  directory, and a host MUST answer a server's `roots/list` with that
  directory as its one root: a server that asks where it may work is told.
  A host keeps one connection to a server for each working directory.
- A look whose answer holds a picture SHOULD have it shown to a model that
  can look at one, beside the screen, for as long as the window is on it; the
  window's text says a picture is there, so a model that cannot look still
  knows what it is not seeing.
- A resource is a window, titled with its URI; when the server supports
  subscriptions, the window is drawn again when the server says it changed —
  in every session that shows it, before that session's next step — and
  `updates` says whether the agent is also told, or woken.
- A remote server is authorized with OAuth in the person's browser, once.
  Tokens are the host's to keep, with its other secrets; they MUST NOT be
  written into the package. A server that takes a key instead declares it as
  a header — `"headers": { "Authorization": "Bearer {token}" }` — and a host
  MUST NOT start OAuth for a server whose manifest gives it an
  `Authorization` header: a refusal is then the key's to answer for.
- A tool set every tool of which shares a prefix MAY be shown without it.
- Every MCP app also has `describe <verb>`, which opens a tool's full
  description and parameters in a window, and `refresh`.

### 5.3 Module — `module`

The app is code, loaded into the host's process.

| field | required | type | meaning |
| --- | --- | --- | --- |
| `module` | yes | object | `{ "main" }`: a file inside the package whose default export is the app. `main` MUST NOT be absolute or contain `..`. |

The default export MUST be an app of the host's contract whose own `name`
equals the manifest's. **This kind is host-specific.** For Bottega the
contract is `AppDef` in `@bottega/core/app.ts`; a module imports that, and
the libraries beside it, by name, and the host supplies them. The module
runs as TypeScript, unbuilt, on the host's runtime and its standard library;
a host MUST NOT install dependencies for it or run any script of the package
at install.

A module has the person's whole reach on the machine, and nothing confines
it (§10). An app that can be CLI or MCP SHOULD be; one written in another
language, or one that needs a library, is an MCP server.

`summary`, `label` and `about` in the manifest are what a host shows before
the module is loaded; once loaded, the module's own values are used.

### 5.4 Portability

A host conforms at **level 1** when it implements §3, §4, §5.1, §5.2 and
§6–§9: every CLI and MCP package means the same thing in it. A
**level 2** host also loads modules of some contract, and says which. A
package that needs level 2 works only in hosts of its contract; its manifest
is still readable, listable and refusable by any host.

## 6. Settings

### 6.1 Declaring them

`config` is a JSON Schema of `"type": "object"`. Each property SHOULD have a
`title` and a `description`, MAY have a `default`, and MAY be marked:

- `"secret": true` — a credential. A host MUST keep it where it keeps
  secrets, MUST NOT show it again once set, and MUST NOT write it into a
  session, a recording or the package.
- `"advanced": true` — asked for only when a person asks to see it.

A property named in `required` and still missing means the app cannot be
enabled, and a host MUST say which.

An app never asks for a setting itself and never reads the host's
environment or files for one. The host asks, stores and hands over.

### 6.2 Handing them over

A CLI app's `cli.env`, a stdio MCP app's `mcp.env` and a remote MCP app's
`mcp.headers` map a name to a template over the settings:

```json
"config": { "type": "object", "required": ["token"],
  "properties": { "token": { "type": "string", "title": "Token", "secret": true } } },
"cli": { "command": "gh", "env": { "GH_TOKEN": "{token}" } }
```

A variable or a header whose template names a setting that is absent MUST
NOT be set. A setting MUST NOT be placed on a command line. A module reads
its settings from the context its hooks are given.

### 6.3 Configuring a host without a person

A host SHOULD accept a setting from its environment, so that a container or
a CI job can be configured: for Bottega, `BOTTEGA_<APP>_<FIELD>` for a plain
field and `BOTTEGA_KEY_<APP>_<FIELD>` for a secret, upper-cased, with
camelCase split on its humps — `slack`/`baseUrl` → `BOTTEGA_SLACK_BASE_URL`.

## 7. Publishing

**To publish a package, push it.** There is no registry to upload to, no
account and no build step.

### 7.1 Sources

A source says where a package is. A host MUST accept:

| form | meaning |
| --- | --- |
| `./dir`, `/abs/dir` | A package directory on this machine. |
| `./file.json` | A lone manifest on this machine. |
| `owner/repo[/dir][@ref]`, `github:owner/repo[/dir][@ref]` | A GitHub repository; `dir` is the package's directory in it, `ref` a branch, tag or commit. |
| `<git url>[//dir][#ref]` | Any git remote: `https://…`, `ssh://…`, `git@host:…`, `file://…`. |
| `https://github.com/owner/repo/tree/<ref>/<dir>` | The address of the package's folder as a browser shows it; a link to its `agent-app.json` means the same. A host SHOULD accept it. |
| `https://…/<name>.json` | A lone manifest over HTTPS. |

- A repository MAY hold many packages, each in a directory of its own.
- A tag is a release. A source without a `ref` follows the default branch.
- A lone manifest MUST be CLI or MCP; a manifest naming `module` from such a
  source MUST be refused, because code comes with a commit. An app over a
  remote MCP server is nothing but its manifest, so a service can publish
  its own app by serving one file.

### 7.2 Being found

This version defines no index and no search. A publisher SHOULD give the
repository the topic `agent-app`. A service MAY serve its manifest at
`/.well-known/agent-app.json`.

## 8. Installing

### 8.1 Where

Packages are installed for the **machine**, not for one host: a host SHOULD
install to, and load from, a directory other hosts on the machine share. For
Bottega that is `~/.bottega/apps/<name>/` (`BOTTEGA_HOME` moves it).

### 8.2 The steps

To install a source, a host MUST, in this order:

1. **Fetch** it into a scratch directory. Nothing of the package is executed.
2. **Read** the manifest and refuse an invalid one (§3).
3. **Say what it is and what it can reach**, derived from the manifest and
   not from anything the package claims:
   - `cli`: it runs that one program, in the working directory; and
     which environment variables it hands it.
   - `mcp` with a `url`: it talks to that one host and runs nothing here;
     and which headers it sends the person's settings in.
   - `mcp` with a `command`: it runs that command line here, with the
     person's reach.
   - `module`: it runs code in the host, with the person's reach.
4. **Ask**, when installing means trusting code that runs here (the last two
   cases). A host without a person to ask MUST require an explicit flag.
5. **Load** the package, and refuse one that does not load — a module whose
   default export is not an app, or is not the app its manifest names. A
   package that fails MUST NOT replace one that works.
6. **Put it in place**, replacing a package of the same name, with a receipt
   beside it.

### 8.3 Another name

A host MUST be able to install a CLI or MCP package under a name
other than its own (`--as <name>`): two accounts of one service are two
apps, each with its own settings and sign-in. A module names itself in its
code and cannot be renamed from outside.

### 8.4 The receipt, and updating

Beside the manifest a host writes `.install.json`:

| field | meaning |
| --- | --- |
| `source` | The source as given; a path made absolute. |
| `commit` | For a git source, the commit that was installed. |
| `version` | The manifest's `version`, or the commit's first seven characters. |
| `as` | The name it was installed under, when not its own. |

A package MUST NOT contain a file of that name. To **update**, a host
fetches the receipt's source again and replaces the package only when the
commit differs — or, for a source with no commits, the manifest does. A
source pinned to a tag or a commit stays on it. A host MUST NOT update a
package unasked: what runs on a machine changes when its person says so.

## 9. State

Where the truth of an app lives decides who else sees it.

- **A service holds it** — an issue tracker, a chat. A window is a view of
  the service, drawn again after an act, on the service's notification, or
  when asked. Sharing between agents and people is the service's business.
- **It is local.** Then the app chooses how far it is shared, and the host
  gives it a directory that is the app's alone at that reach:

| scope | shared by |
| --- | --- |
| `session` | this session only |
| `project` | every session in this working directory — a second agent, the person's next chat |
| `machine` | every project on this machine |

A host MUST keep these directories apart from the package directory, MUST
NOT touch them on update, and SHOULD place the `project` and `machine`
directories where every host on the machine finds them. For Bottega:
`~/.bottega/projects/<project>/apps/<name>/` and `~/.bottega/data/<name>/`.

State that several sessions write MUST be written so that no reader sees
half of it and no writer loses another's change — in Bottega, `shared()`: a
JSON document updated under a lock and replaced by rename, with a stamp that
moves when it does. **Nobody is notified.** After each step a window asks
whether what it drew is still what is there, and draws itself again if not.

Local state does not reach another machine. An app shared over a network is
an MCP server, which is what the MCP kind is for.

## 10. Security considerations

- **What an app can reach is derived, not declared.** This specification
  has no `permissions` field, because for CLI and remote MCP apps
  the manifest is what runs and cannot understate itself, and for code a
  declaration nothing enforces is worse than none.
- **A module and a local MCP server are trusted code.** A host MUST say so
  before installing one (§8.2) and SHOULD record the commit it trusted.
- **Installing executes nothing**: no scripts, no dependency installation.
- **Secrets** never enter a manifest, a package, a session or a command
  line (§6), and a program is not handed the host's own (§5.1).
- **An agent cannot re-point an app.** Which account, which server and which
  working directory an app works against are the person's settings, not
  parameters of a verb.
- **A lone manifest over HTTPS** is trusted as far as its TLS origin. It can
  name a program to run or a server to talk to, and a host shows which
  before installing it.
- A receipt records *what* was fetched, not *who* wrote it. Signatures are
  not part of this version.

## 11. Examples

A CLI app:

```json
{
  "name": "git",
  "version": "0.1.0",
  "summary": "the repository: `status` is a live window, `show` opens one per commit; `commit` redraws them",
  "about": "The repository's status, history and changes, as windows that stay current.",
  "cli": { "command": "git", "install": "brew install git" },
  "startup": "status",
  "verbs": [
    { "name": "status", "description": "The working tree.",
      "argv": ["status", "--short", "--branch"], "window": "status", "live": true },
    { "name": "show", "description": "One commit.",
      "params": { "ref": "A commit: a hash, HEAD~2, a tag." },
      "argv": ["show", "--stat", "--patch", "{ref}"], "window": "show {ref}" },
    { "name": "commit", "description": "Commit what is staged.",
      "params": { "message": "The message." },
      "argv": ["commit", "-m", "{message}"], "refresh": ["status"] }
  ]
}
```

A remote MCP app — the whole package is this file:

```json
{
  "name": "linear",
  "version": "0.1.0",
  "summary": "Linear: issues, projects and comments — list and get them into windows, save to change them",
  "about": "A Linear workspace, through Linear's own MCP server.",
  "mcp": { "url": "https://mcp.linear.app/mcp" },
  "tools": {
    "list_issues": { "window": "issues" },
    "get_issue": { "window": "issue {id}" },
    "save_issue": { "refresh": ["issue {id}", "issues"] }
  },
  "offer": "listed"
}
```

A module: [`examples/handoff`](../examples/handoff) — notes that agents and
people in one project leave for each other, in a hundred lines, with
`project`-scoped state.

## 12. Versioning

The schema's file name carries the major version. A later minor revision
adds optional fields only, which a version 1 host ignores (§3.1). Anything a
version 1 host would misread needs a new major version and a new file.

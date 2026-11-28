# bench

How the hosts are measured. One comparison against other harnesses, and
the smaller benchmarks the design was tuned on. Every number in the READMEs
under here was measured by the code beside it; the runs themselves are kept
out of the repository.

## terminal_bench

[Terminal-Bench](https://www.tbench.ai) through Harbor — 2.1 is the working
set, 4.0 the leaderboard: bottega and the pi extension beside Claude Code and
stock pi, on identical tasks, containers, grading and model. The only place this design stands next to the mainstream
harnesses on equal terms. Needs Docker and Python.

## tasks

Five hand-written agentic tasks with machine checks — build a module until
its test passes, align a version across files, rename across code and prose,
fix code against a spec, answer a question out loud. Runs headless with one
command and any model; the check decides, never the agent's word.

## dogfood

One session kept up in a container for hours and given small real tasks one
after another from this machine: say, read, review its branch, accept or send
back. One append-only log of its stability, time and cost against the
session's age, a report over it, and a billed cost cap.

## polyglot

Ten exercises from the Aider polyglot benchmark, bottega against a deliberately
plain message-list agent on the same model. The earliest A/B, kept as a
record; Terminal-Bench superseded it.

## turns

Does a model on bottega's screen know what its next step is, and when there is
none? Forty-two short scenarios replayed through the real loop, then a cheap
model steps until it yields; scored by outcome, by an LLM judge, and by
economy. Built for the "agent keeps replying" problem, and how the `turn`
window and `wait` were chosen.

## layout

The paint order and the context strategy, replayed offline over every
recorded session and then run live. Where the renderer's order stands
against alternatives, and what the incremental context, since retired, cost.

## longrun

Whether the screen keeps what matters on it when a session runs long — the
question the budgets, stand-downs and window controls exist for, and the one
short tasks never ask. An offline replay of every recorded session under
other policies and contexts, scored against what each next step used;
checkpoint probes that ask a model for its next step on those screens; and a
scripted working week driven through one session — tasks that lean on
earlier days' facts, rules and decisions, an interruption a day, questions
about earlier days, and a person who hears only what goes through the chat —
through bottega and, beside it, through stock pi on a transcript.

## tokens

Whether a context setting holds in the provider's tokens: the screen's
estimate against what eight models counted, replayed offline through the
ratio a session learns, and the local tokenizers that were the alternative.

## The host contract

A benchmark drives a host through four environment variables and reads
two files, whichever host it is:

```
BOTTEGA_RESULT_FILE   where to leave the run's summary — steps, tokens, cache, cost, outcome
BOTTEGA_TRACE_DIR     where to leave the trajectory — every screen, response and action
BOTTEGA_TRACE_GIT     `1` to also commit the trajectory once per step
BOTTEGA_APPS          which apps the run gets
```

A host that takes its steps through core's two halves leaves the
trajectory without writing it itself. The summary is written when the run
ends, with a `BOTTEGA_RESULT` line on stdout, so a log tells a run that
stopped from one that was stopped. Adding a host to Terminal-Bench is one
adapter class saying what to install beside the workspace and what command
line to type.

# tasks

Five agentic tasks with machine checks. Each has a `task.md` the agent is
given, a `setup/` directory it works in, and a `check.sh` that decides —
by running the program, running the acceptance test, grepping the files, or
checking that the answer reached the user — never by what the agent says it
did. Every check was validated against both a hand-solved and an untouched
copy before use.

| task | what it asks |
| --- | --- |
| `build` | write a new module until a given test passes, without touching the test |
| `consistency` | align a version number across four files |
| `lookup` | read-only; the answer has to be said out loud in the chat |
| `rename` | rename a function across code and prose, and keep the program running |
| `spec-fix` | find and fix every way a file disagrees with its spec, and report |

```sh
bash run.sh openrouter anthropic/claude-opus-5                 # every task, once
bash run.sh openrouter deepseek/deepseek-v4.1-flash 24 arm-a   # a step cap and a tag for the run
bash run.sh openrouter deepseek/deepseek-v4.1-flash 24 arm-b "--feature fresh-screen"
```

The fifth argument is passed to `bottega solve` as is, so an arm of a comparison
is one word on the command line. Each run gets a fresh sandbox and a fresh
session under `.runs/<tag>/`, with this machine's keys and model catalog
shared into it. The table printed at the end says pass or fail per task with
the reason; the sessions' `usage.jsonl` and `frames.jsonl` hold the rest.

Measured on claude-opus-5 with a 24-step cap, on the earlier design where
the agent navigated the apps by hand: five of five passed, four of them in
four to thirteen steps, and `spec-fix` in twenty-four with forty-five looks
for two edits — the one task that needs two documents cross-referenced. The
2026-09-13 runs on deepseek-v4.1-flash, under either context strategy, pass
four of five; `lookup` fails every time by never saying the answer.

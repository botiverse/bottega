# dogfood

A bottega session that stays up in a container, for a person who talks to it
from this machine: say something, read what it posted, look at what it
changed, stop it. The loop is the desktop's own (`bottega/src/session.ts`):
it steps while there is work, idles when the turn ends, and wakes when the
person speaks or its inbox rings.

```sh
bench/dogfood/fetch.sh <node-linux-tarball>                 # once: a Linux Node, the image
node bench/dogfood/df.ts start fix-io --project ~/src/thing  # clone it, start the host
node bench/dogfood/df.ts say fix-io "the CSV export drops the last row; fix it and commit"
node bench/dogfood/df.ts wait fix-io                         # until its turn is over
node bench/dogfood/df.ts read fix-io                         # its new posts, and a status line
node bench/dogfood/df.ts diff fix-io [--full]                # what it changed in its clone
node bench/dogfood/df.ts stop fix-io
```

`say --wait` sends and waits, then prints what came back. `status`, `logs`
and `list` say how a session or all of them stand. A session is a folder,
`.sessions/<name>/`: the project's clone (`project/`, on a branch
`dogfood/<name>`, its remotes removed), the host's state, and the bottega
session under `home/`. `start` on a stopped session's name resumes it, with
its model and cap unless they are given again.

What the agent gets is the desktop's new chat: a 64k context, medium
reasoning, the standard apps and git (no GitHub app, which wants a token, and
no browser, which wants a Chrome the image does not carry; it has curl and the
network). The model is `anthropic/claude-opus-5.5` on OpenRouter unless
`--model` or `--provider faux` says otherwise.

What it can reach: its clone and the host's state, read-write; this
repository, read-only; the network; and the OpenRouter key as the host
process's environment, which core keeps out of the agent's commands. No git
credentials, no GitHub token, no remote to push to: what it produces is a
branch in the clone, for a person to review.

`--cap` (dollars, default 3) stops the host when the session's recorded cost
reaches it, checked as each step begins. The status line gives the recorded
cost and, for an open model, what OpenRouter billed by each answer's
generation id; Claude answers through Anthropic's API, which gives no such id,
and is billed at list price, so there the two are the same.

The host speaks through files in its state folder — `mail/` in, `posts.jsonl`,
`actions.jsonl` and `status.json` out — so anything that can write a file can
talk to it; `host.test.ts` does so on the offline provider.

# The token count

Whether a context setting holds in the tokens the provider counts. Every
window is budgeted in an estimate, four characters to a token; the provider
counts otherwise, and differently for the request's fixed part (system prompt
and tool schemas) than for the screen. A session learns both ratios from the
usage the provider reports (`core/src/tokens.ts`), starting from what the
machine last learned of the model or its family's (`framework/host/tokens.ts`).

## The replay

`error.ts` replays recorded sessions through that learner, offline and for
nothing: each step's request is predicted from the steps before it, then
compared with what the provider counted.

```sh
node bench/tokens/error.ts ~/.bottega/projects bench/tasks/.runs bench/longrun/.runs
```

On the bench runs of 2026-10-23 and 24 — `bench/tasks` on eight models (the
`base-*` runs), the `bench/longrun` marathon on two (`flash-16k`, `flash-64k`,
`haiku-16k`, `haiku-64k`, their repeats and the rehearsal) — the error of the
predicted prompt —
median |e|, p95 |e|, worst undercount — over every step, and over the steps
whose screen was at least four fifths of its budget:

| family | steps | arm | all: med | p95 | under | full: med | p95 | under |
| --- | --: | --- | --: | --: | --: | --: | --: | --: |
| Claude (Haiku, Sonnet, Opus 5.5) | 312 | chars/4, as before | 32.9% | 44.3% | 44.3% | 44.2% | 44.3% | 44.3% |
| | | learned, from the family prior | 0.2% | 0.7% | 1.0% | 0.1% | 0.4% | 0.5% |
| | | learned, from no family | 1.1% | 24.2% | 24.6% | 0.3% | 0.8% | 0.9% |
| DeepSeek V4.1 Flash | 686 | chars/4, as before | 17.6% | 21.8% | 23.6% | 19.4% | 21.7% | 23.6% |
| | | learned, from the family prior | 0.3% | 1.7% | 2.9% | 0.2% | 1.3% | 1.5% |
| | | learned, from no family | 0.3% | 1.7% | 2.6% | 0.2% | 1.4% | 1.4% |
| GPT-6 (Astra, Luna, 6.1 Sol) | 330 | chars/4, as before | 10.0% | 15.0% | 0.0% | – | – | – |
| | | learned, from the family prior | 0.3% | 1.0% | 1.2% | – | – | – |
| | | learned, from no family | 0.5% | 26.0% | 0.5% | – | – | – |
| Kimi K3 | 84 | chars/4, as before | 4.1% | 5.8% | 6.1% | – | – | – |
| | | learned, from the family prior | 0.4% | 1.7% | 1.9% | – | – | – |
| | | learned, from no family | 0.4% | 7.7% | 1.3% | – | – | – |

The family priors were fitted on these same steps, so their first-step error
is in-sample; "from no family" starts every session from the same guess, and
its large p95 is the first step or two. The GPT-6 runs never filled a screen.

## What was not chosen

- **One ratio for the whole request** (the `one ratio` arm). It does as well
  at a full screen, but a ratio learned while the screen is small undercounts
  it as it fills, because the fixed part counts differently from the screen —
  1.43× against 1.87× on Claude. Worst undercount 13.5% on Claude and 9.9% on
  DeepSeek, against the two-part fit's 1.0% and 2.9%.
- **A local tokenizer.** `requests.ts` writes out the exact text of 139
  recorded requests and `local_tokenizers.py` counts them. DeepSeek's own V3
  tokenizer came out 1.088 times short of DeepSeek V4.1 Flash's count at the
  median, anywhere from 1.016 to 1.115; o200k counted GPT-6's requests 10%
  high; Claude has no public tokenizer. What the provider adds — its framing
  of the tools and messages — is in none of them, so each would be megabytes
  of vocabulary for one family with the learned ratio still on top.

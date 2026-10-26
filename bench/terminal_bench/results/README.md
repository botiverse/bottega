# Results

One file per run (arm labels are as the run was named: `blit@r3` is bottega before the rename), written by `bench.py` (or by `ops/csv_of_jobs.py` from a job directory the runner did not get to finish). A row is one trial; `resolved` is the grader's verdict, `outcome` how the agent stopped, tokens as the harness reported them, `cost` as the harness billed itself — price at list with `ops/cost.py` or the board instead.

## Terminal-Bench 2.1 (September 2026)

The working benchmark: 89 tasks, each with its own agent budget, graders at twice theirs, one attempt, containers on a closed network. Compare on the tasks every arm finished without a harness error; the matrix files do that.

| file | arms · trials · passed | what it is |
|---|---|---|
| `tb21-full-flash.csv` | blit@r3 44/88 · pi 61/88 · claude-code 9/24 | Terminal-Bench 2.1, all 88 non-timed tasks, DeepSeek V4.1 Flash via OpenRouter, agent budgets from task.toml, graders ×2. blit and pi arms; the Claude Code arm of this job had web tools and is superseded by the next file. Jobs 0918-080856-{blit-r3,pi}. |
| `tb21-full-flash-cc.csv` | claude-code 53/88 | The Claude Code arm of the same run, rerun with WebFetch/WebSearch disabled after it was seen fetching a task's solution. Job 0918-090250-claude-code. |
| `tb21-makeup-github.csv` | blit@r3 1/4 · pi 1/4 · claude-code 1/4 | Make-up: the four 2.1 graders that clone from GitHub (sam-cell-seg, fix-ocaml-gc, train-fasttext, pytorch-model-cli), run with GitHub allowed, agent logs audited. Jobs 0918-162138-*. |
| `tb21-makeup-hf.csv` | blit@r3 0/1 · pi 0/1 · claude-code 0/1 | Make-up: reshard-c4-data with Hugging Face allowed; still ungradable for every arm (the grader's data sits on CloudFront). Jobs 0918-173118-*. |
| `tb21-makeup-blit.csv` | blit@r3 0/2 | Make-up: blit on build-pov-ray (hung in the main run, fixed) and regex-chess (provider 400 — the maxTokens fix came after; still a harness error). Job 0918-180740-blit-r3. |
| `tb21-makeup-qo.csv` | blit@r3 1/1 · pi 0/1 · claude-code 0/1 | Make-up: query-optimize, the timed task, run alone for all three arms. Jobs 0918-190735-*. |
| `tb21-final-matrix.txt` | — | The 2.1 DeepSeek matrix with the make-ups folded in: blit 46 · pi 60 · Claude Code 53 on the 84 tasks clean for every arm. Its "cost at DeepSeek list price" bills a cached token at the full input rate. At what OpenRouter billed for DeepSeek on average then ($0.127 / $0.011 / $0.486 per million, fitted on 1,370 billed calls), the 84 tasks cost blit $13.8 · pi $3.4 · Claude Code $9.7. |
| `tb21-r1-flash.csv` | blit@r2 10/12 · pi 10/12 · claude-code 9/12 | 2.1 development set (12 tasks), round 1, DeepSeek: the reworked blit at parity with pi. Jobs 0918-033550-*. |
| `tb21-r1-qo.csv` | blit@r2 0/1 · pi 0/1 · claude-code 0/1 | query-optimize for round 1, run by hand. |
| `tb21-r3-flash.csv` | blit@r3 9/12 | 2.1 development set, round 3 (the arm configuration `blit@r3` the full run used). |

### Qwen 3.8 27B on Cerebras (2026-09-19/20)

The first run on a provider reached directly (`providers.toml`), on the Developer tier: 150K tokens a minute, counting cached tokens, which throttles pi and Claude Code (150–320K prompt tokens a minute per trial) and not blit (~46K). The model, at the provider's default reasoning effort, spent the whole 32K output budget thinking on 57 of blit's 1074 steps and produced no action; 51 of 88 trials had such a step. Median step: 703 tokens/s, 11 s, 11K output tokens.

| file | arms · trials · passed | what it is |
|---|---|---|
| `tb21-full-qwen-cerebras-blit.csv` | blit@r3 31/88 | Terminal-Bench 2.1, Qwen 3.8 27B served by Cerebras and reached directly, blit arm complete. Same budgets as the DeepSeek run. Caveats: 9 graders lost their Python before a mount fix (see the matrix), install-windows-3.11 timed out with the agent already done (a VM held its stdout; fixed in the CLI), query-optimize did not run. Built from the job's traces by ops/csv_of_jobs.py after the runner was stopped. Job 0919-165350-blit-r3. |
| `tb21-partial-qwen-cerebras-pi.csv` | pi 7/20 | The pi arm of the Cerebras run, stopped when the account's credits ran out: the 20 trials that finished before the 402s, one at a time, under the tier's rate limit (4 of them timed out on 429 retries). Job 0919-214405-pi. Claude Code never started. |
| `tb21-qwen-cerebras-matrix.txt` | — | The Cerebras run's matrix, blit against the partial pi, from a trace-only copy of the jobs (verifier output not included, so grader faults are not set apart). |

## Terminal-Bench 4.0 and Aider polyglot (overnight 2026-09-16/17)

4.0 at a 30-minute agent cap (the leaderboard budget is eight hours) separates almost nothing at flash tier; the Opus chunks are the reason 2.1 became the working benchmark. Job stamps `0916-*` and `0917-*` on the bench machine.

| file | arms · trials · passed | what it is |
|---|---|---|
| `tb4-tb4-c1-opus.csv` | blit@brief 0/8 · pi 0/8 · claude-code 0/8 | Terminal-Bench 4.0, chunk 1 of the GPU-free tasks (lightest first), Opus 5 via OpenRouter, 30-minute agent cap, overnight 2026-09-16. |
| `tb4-tb4-c2-opus.csv` | blit@brief 1/8 · pi 2/8 · claude-code 5/8 | 4.0 chunk 2, Opus 5. |
| `tb4-tb4-c3-opus.csv` | blit@brief 0/8 · pi 2/8 · claude-code 3/8 | 4.0 chunk 3, Opus 5. |
| `tb4-tb4-c4-opus.csv` | blit@brief 0/8 · pi 1/8 · claude-code 1/8 | 4.0 chunk 4, Opus 5. |
| `tb4-tb4-c1-flash.csv` | blit@brief 0/8 · pi 0/8 · claude-code 1/8 | 4.0 chunk 1, DeepSeek V4.1 Flash. |
| `tb4-tb4-c2-flash.csv` | blit@brief 1/8 · pi 0/8 · claude-code 2/8 | 4.0 chunk 2, DeepSeek V4.1 Flash. |
| `tb4-tb4-c3-flash.csv` | blit@brief 0/8 · pi 1/8 · claude-code 2/8 | 4.0 chunk 3, DeepSeek V4.1 Flash. |
| `tb4-tb4-c4-flash.csv` | blit@brief 1/8 · pi 0/8 · claude-code 0/8 | 4.0 chunk 4, DeepSeek V4.1 Flash. |
| `tb4-aider-haiku.csv` | blit 9/30 · pi 8/30 · claude-code 10/30 | Aider polyglot sample (30 tasks) on Haiku 4.5, the first overnight phase, before Haiku was dropped for DeepSeek. |
| `tb4-aider-flash-leaky.csv` | blit 18/30 · blit@brief 18/30 · pi 24/30 · claude-code 26/30 | Aider polyglot on DeepSeek with the internet open: kept as the record of answer leakage (pi curled and Claude Code fetched the Exercism tests). Not a result. |
| `tb4-aider-flash.csv` | blit 5/30 · blit@brief 10/30 · pi 12/30 · claude-code 12/30 | Aider polyglot on DeepSeek with the containers cut off; the five Python tasks failed to grade for every arm (graders pip-install at scoring time, before the allow-list). |
| `tb4-aider-flash-python.csv` | blit@brief 2/5 · pi 3/5 · claude-code 3/5 | The five Python Aider tasks, rerun after the registries were allowed. |

## August 2026, Terminal-Bench 2.0

From the context-strategy work on Harbor 0.20 and `terminal-bench@2.0` (August 9–12), before the problem app, the closed network and the offline graders: `baseline-0810.csv`, `bench-metrics.csv`, `breakpoint-0811.csv`, `cache-prefix-0811.csv`, `compare.json`, `locked-0812.csv`, `notes-ab.csv`, `pilot-2026-08-09.csv`, `pilot-metrics.csv`, `query-solo-0812.csv`, `sticky-0811.csv`, `suite-locked-0812.csv`. Different tasks, images and graders from 2.1; historical, kept for the record of that study.

## The raw record

Every job directory (`jobs/<stamp>-<arm>/`) holds the trajectories, agent logs and verifier output the CSVs summarise, and the board reads them live. They are on the bench machine's disk (`~/umwelt/bench/terminal_bench/jobs`) and archived as one tarball per job in S3, `s3://bottega-bench/jobs/` — see `ops/archive-jobs.sh`. `board-notes-tb21.json` is the board's annotation file for the 2.1 jobs.
